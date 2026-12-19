"""Run integration cases against the production app in a fresh local workspace."""

import json
import os
import tempfile
import traceback
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from contracts.validate import load, validate

from .rule_grader import GradeResult

ROOT = Path(__file__).resolve().parents[2]
CONTRACTS = ROOT / "contracts"
USAGE = {"prompt_tokens": 80, "completion_tokens": 20, "total_tokens": 100}


def fixture(name):
    return load(CONTRACTS / "fixtures" / f"{name}.json")


def check_schema(name, value):
    validate(name, load(CONTRACTS / "schemas" / f"{name}.schema.json"), value)


def completion(content):
    message = {"role": "assistant", "content": content}
    return {"choices": [{"message": message, "finish_reason": "stop"}], "usage": USAGE}


class Workbench:
    def __init__(self, directory):
        self.root = directory
        self.requests = []
        self.replies = []
        self.traces = []
        self.client = None
        self.registry_provider = None

    def upstream(self, request):
        payload = json.loads(request.content)
        self.requests.append(payload)
        assert request.url.path == "/chat/completions"
        assert request.headers["authorization"] == "Bearer " + os.environ["DEEPSEEK_API_KEY"]
        assert payload["model"] == "deepseek-chat"
        assert self.replies, "意外模型调用"
        reply = self.replies.pop(0)
        if isinstance(reply, httpx.Response):
            return reply
        assert payload["stream"] is False
        return httpx.Response(200, json=completion(json.dumps(reply, ensure_ascii=False)))

    def close(self):
        if self.client:
            self.client.close()
        if self.registry_provider:
            self.registry_provider.cache_clear()

    def restart(self):
        # Import only after configuring temporary databases (module-level defaults).
        from backend.app.agent import DeepSeekClient
        from backend.app.main import create_app
        from backend.app.routers import analysis, memory, repos, sandbox
        from backend.app.services.memory_service import MemoryService

        self.registry_provider = repos.get_repo_registry
        self.close()
        app = create_app()
        service = MemoryService()
        model = DeepSeekClient(transport=httpx.MockTransport(self.upstream))
        app.dependency_overrides[memory.get_memory_service] = lambda: service
        app.dependency_overrides[analysis.get_deepseek_client] = lambda: model
        app.dependency_overrides[sandbox.get_deepseek_client] = lambda: model
        self.client = TestClient(app)

    def mount(self, files, role="reference"):
        root = self.root / role
        for path, source in files.items():
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(source, encoding="utf-8")
        body = {"name": role, "role": role, "root_path": str(root)}
        response = self.client.post("/api/repos/mount", json=body)
        assert response.status_code == 201, "挂载失败"
        return response.json()["repo_id"]

    def trace(self, trace_id, prompt=None, outcome="pass"):
        record = self.client.get(f"/api/traces/{trace_id}").raise_for_status().json()
        assert record["trace_id"] == trace_id and record["outcome"] == outcome
        assert record["prompt_version"] == prompt
        assert record["model"] == ("deepseek-chat" if prompt else None)
        assert os.environ["DEEPSEEK_API_KEY"] not in json.dumps(record)
        if prompt:
            assert record["token_usage"] == USAGE
        self.traces.append(record)
        return record


def evaluate(name, case):
    from . import core, live, regression

    checks = {**core.CHECKS, **regression.CHECKS, **live.CHECKS}
    if name not in checks or not __debug__:
        return GradeResult(False, f"NOT_IMPLEMENTED 或 Python 禁用了断言: {name}")
    with tempfile.TemporaryDirectory(prefix="workbench_") as tmp:
        root = Path(tmp).resolve()
        env = {
            "CODE_ASSISANT_DB_PATH": str(root / "mounts.db"),
            "CODE_ASSISANT_MEMORY_DB": str(root / "memory.db"),
            "CODE_ASSISANT_TRACE_DIR": str(root / "traces"),
            "DEEPSEEK_API_KEY": uuid4().hex,
            "DEEPSEEK_BASE_URL": "http://127.0.0.1:1",
            "DEEPSEEK_MODEL": "deepseek-chat",
            "LLM_ALLOWED_MODELS": "deepseek-chat",
        }
        api = Workbench(root)
        with patch.dict(os.environ, env):
            try:
                api.restart()
                observations = checks[name](api, case["input"], case["expected"])
                assert not api.replies, "未消费预期模型响应"
                result = GradeResult(True, case["description"], observations)
            except Exception as exc:  # noqa: BLE001 - record this failure and continue the suite
                # Never include a raw response, request, key or proposal token in diagnostics.
                frames = traceback.extract_tb(exc.__traceback__)
                frame = next(
                    f for f in reversed(frames) if Path(f.filename).parent == Path(__file__).parent
                )
                location = f"{Path(frame.filename).name}:{frame.lineno}"
                detail = str(exc) if isinstance(exc, AssertionError) else ""
                if isinstance(exc, ImportError):
                    detail = f"缺少 {exc.name}，请按 README 安装测试依赖"
                elif "Executable doesn't exist" in str(exc):
                    detail = "请先执行 python3 -m playwright install chromium --only-shell"
                result = GradeResult(False, f"{location} {type(exc).__name__} {detail}".strip())
            finally:
                api.close()
        result.details["upstream_calls"] = len(api.requests)
        result.details["application_traces"] = api.traces
        return result
