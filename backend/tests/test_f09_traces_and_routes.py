"""F09 exercises the production ASGI app with isolated, real files and SQLite."""

import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend.app.main import app
from backend.app.routers import files, memory, repos
from backend.app.services.memory_service import MemoryService
from backend.app.services.repo_registry import RepoRegistry
from backend.app.services.trace_store import TraceStore

SOURCE = "def run():\n    return 42\n"


@pytest.fixture
def trace_dir(tmp_path, monkeypatch):
    directory = tmp_path / "traces"
    monkeypatch.setenv("CODE_ASSISANT_TRACE_DIR", str(directory))
    return directory


@pytest.fixture
def client(tmp_path, trace_dir, monkeypatch):
    registry = RepoRegistry(tmp_path / "data" / "mounts.db")
    service = MemoryService(tmp_path / "data" / "memory.db")
    for dependency in (repos.get_repo_registry, files.get_repo_registry):
        monkeypatch.setitem(app.dependency_overrides, dependency, lambda: registry)
    monkeypatch.setitem(app.dependency_overrides, memory.get_memory_service, lambda: service)
    monkeypatch.setattr(app.state, "latest_ide_context", None, raising=False)
    with TestClient(app) as session:
        yield session


@pytest.fixture
def workspace(client, tmp_path):
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "main.py").write_text(SOURCE, encoding="utf-8")
    response = client.post(
        "/api/repos/mount",
        json={"name": "example", "root_path": str(root), "role": "workspace"},
    )
    assert response.status_code == 201, response.text
    return response.json()["repo_id"], root


def test_trace_round_trip_redacts_before_write_and_preserves_observability(
    client, trace_dir, monkeypatch
):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "configured-value")
    event = {
        "trace_id": "tr_sample",
        "feature_id": "F13",
        "case_id": "case_1",
        "model": "deepseek-chat",
        "prompt_version": "code_guide_v1",
        "input": {
            "question": "解释入口",
            "DEEPSEEK_API_KEY": "field-value",
            ".env": {"NAME": "env-value"},
            "headers": {"Authorization": "Bearer sk-header-value"},
            "private_key": "key-field-value",
            "confirm_token": "one-use-value",
        },
        "steps": [
            "DEEPSEEK_API_KEY = 'assignment value'",
            "request: bEaReR opaque-token",
            "sk-test-secret",
            "configured-value",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nprivate-data\n-----END OPENSSH PRIVATE KEY-----",
        ],
        "tool_calls": [
            {"name": "read_code_slice", "args": {"path": "main.py"}},
            {"result": {"path": "config/.env.local", "content": "HIDDEN=dot-file-value"}},
        ],
        "token_usage": {"prompt_tokens": 7, "completion_tokens": 2, "total_tokens": 9},
        "latency_ms": 12,
        "outcome": "fail",
        "error": {"message": "Authorization: Bearer error-token"},
    }
    saved = TraceStore(trace_dir).write(event)
    (path,) = trace_dir.glob("*.jsonl")
    (line,) = path.read_text(encoding="utf-8").splitlines()
    row = json.loads(line)
    assert row["run_id"] and datetime.fromisoformat(row["timestamp"]).tzinfo
    assert path.name == row["timestamp"][:10] + ".jsonl"
    assert row["input"]["question"] == "解释入口"
    assert row["tool_calls"][0] == event["tool_calls"][0]
    for key in (
        "trace_id",
        "feature_id",
        "case_id",
        "model",
        "prompt_version",
        "token_usage",
        "latency_ms",
        "outcome",
    ):
        assert row[key] == event[key]
    assert row == saved.model_dump(mode="json")
    response = client.get("/api/traces/tr_sample")
    assert response.status_code == 200
    assert response.json() == row
    for secret in (
        "DEEPSEEK_API_KEY",
        "field-value",
        ".env",
        "env-value",
        "sk-",
        "opaque-token",
        "assignment value",
        "configured-value",
        "key-field-value",
        "one-use-value",
        "PRIVATE KEY",
        "private-data",
        "dot-file-value",
        "error-token",
    ):
        assert secret not in line and secret not in response.text
    assert event["steps"][2] == "sk-test-secret"  # Never mutate the caller's input.


def test_redaction_covers_named_values_and_sensitive_tool_results(client, trace_dir):
    record = TraceStore().write(
        {
            "feature_id": "F13",
            "outcome": "pass",
            "tool_calls": [
                {"name": "read_code_slice", "args": {"path": "config/.env"}, "result": "leak-env"},
                {"arguments": {"file_path": ".ssh/id_rsa"}, "output": ["leak-key"]},
                {"arguments": '{"path": ".env.local"}', "output": "leak-serialized"},
                {"headers": [{"name": "Authorization", "value": "leak-header"}]},
                {"key": "DEEPSEEK_API_KEY", "value": "leak-api"},
                {"nested": [{".env_content": "leak-nested"}]},
                {
                    "message": "-----BEGIN RSA PRIVATE KEY-----\nleak-pem\n-----END RSA PRIVATE KEY-----"
                },
            ],
        }
    )
    assert record.trace_id.startswith("tr_")
    text = next(trace_dir.glob("*.jsonl")).read_text()
    assert "leak-" not in text
    result = client.get(f"/api/traces/{record.trace_id}")
    assert result.status_code == 200 and "leak-" not in result.text


def test_sensitive_identifier_is_neither_logged_nor_echoed(client, trace_dir):
    with pytest.raises(ValueError, match="Invalid trace ID"):
        TraceStore().write({"trace_id": "sk-unsafe-id", "feature_id": "F09", "outcome": "pass"})
    assert not trace_dir.exists()
    response = client.get("/api/traces/sk-unsafe-id")
    assert response.status_code == 404 and "sk-unsafe-id" not in response.text


def test_daily_append_lookup_across_days_and_corrupt_lines(client, trace_dir):
    store = TraceStore()
    for index, day in enumerate(("18", "18", "19")):
        store.write(
            {
                "trace_id": f"tr_{index}",
                "feature_id": "F09",
                "timestamp": f"2026-12-{day}T23:59:59+08:00",
                "outcome": "pass",
            }
        )
    first = trace_dir / "2026-12-18.jsonl"
    assert len(first.read_text().splitlines()) == 2
    with (trace_dir / "2026-12-19.jsonl").open("ab") as stream:
        stream.write(b'null\n\xff\n{"trace_id":')
    for trace_id in ("tr_0", "tr_1", "tr_2"):
        response = client.get(f"/api/traces/{trace_id}")
        assert response.status_code == 200
        assert response.json()["trace_id"] == trace_id


def test_trace_lookup_redacts_legacy_data(client, trace_dir):
    trace_dir.mkdir()
    row = {
        "run_id": "run_legacy",
        "trace_id": "tr_legacy",
        "feature_id": "F07",
        "outcome": "pass",
        "timestamp": "2026-12-18T01:02:03+08:00",
        "input": {"note": "Bearer legacy-value"},
    }
    (trace_dir / "2026-12-18.jsonl").write_text(json.dumps(row) + "\n")
    response = client.get("/api/traces/tr_legacy")
    assert response.status_code == 200
    assert response.json()["run_id"] == "run_legacy"
    assert response.json()["feature_id"] == "F07"
    assert "legacy-value" not in response.text


def test_trace_missing_has_resource_specific_error_envelope(client, trace_dir):
    response = client.get("/api/traces/tr_missing")
    assert response.status_code == 404
    error = response.json()["error"]
    assert error["code"] == "TRACE_NOT_FOUND"
    assert error["message"] and error["hint"] and error["trace_id"]
    assert error["details"] == {}
    assert not trace_dir.exists()


@pytest.mark.parametrize("link", ["directory", "symlink", "hardlink"])
def test_trace_io_refuses_redirected_logs(tmp_path, trace_dir, link):
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    event = {
        "trace_id": "tr_link",
        "feature_id": "F09",
        "outcome": "pass",
        "timestamp": "2026-12-19T12:00:00+08:00",
    }
    TraceStore(outside).write(event)
    (target,) = outside.glob("*.jsonl")
    original = target.read_bytes()
    if link == "directory":
        trace_dir.symlink_to(outside, target_is_directory=True)
    else:
        trace_dir.mkdir()
        path = trace_dir / target.name
        if link == "symlink":
            path.symlink_to(target)
        else:
            path.hardlink_to(target)
    store = TraceStore(trace_dir)
    with pytest.raises(OSError):
        store.write(event)
    assert target.read_bytes() == original
    assert store.get("tr_link") is None


def test_health_repos_and_file_routes(client, workspace):
    repo_id, _ = workspace
    base = f"/api/repos/{repo_id}"
    assert client.get("/api/health").json()["status"] == "ok"
    assert client.get("/api/repos").json()["items"][0]["repo_id"] == repo_id
    assert client.get(f"{base}/tree").json()["nodes"][0]["path"] == "main.py"
    params = {"path": "main.py", "start_line": 2, "end_line": 2}
    data = client.get(f"{base}/file", params=params).json()
    assert data["content"] == "    return 42" and data["total_lines"] == 2
    assert data["sha256"] == hashlib.sha256(SOURCE.encode()).hexdigest()
    matches = client.get(f"{base}/search", params={"q": "return"}).json()["matches"]
    assert matches == [{"path": "main.py", "line": 2, "snippet": "return 42"}]
    assert client.delete(base).json() == {"removed": True, "repo_id": repo_id}
    assert client.get("/api/repos").json() == {"items": []}


def test_architecture_reads_learning_memory_and_notes(client, workspace):
    repo_id, _ = workspace
    url = f"/api/repos/{repo_id}/architecture-map"
    graph = client.post(url)
    assert graph.status_code == 200, graph.text
    node = graph.json()["nodes"][0]
    assert node["file_path"] == "main.py" and node["mastery"] == "unread"
    base = f"/api/memory/{repo_id}"
    location = f"{base}/nodes/{node['id']}"
    payload = {"one_liner": "运行入口", "mastery": "confused"}
    assert client.put(location, json=payload).json()["one_liner"] == "运行入口"
    note = client.post(f"{location}/confusions", json={"question": "返回什么？"}).json()
    result = client.patch(f"{base}/confusions/{note['id']}", json={"resolved": True})
    assert result.json()["resolved"] is True
    [item] = client.get(base, params={"mastery": "confused"}).json()["items"]
    assert item["confusions"][0]["resolved"] is True
    assert client.post(url).json()["nodes"][0]["mastery"] == "confused"


def test_patch_confirmation_and_rejection_are_queryable(client, workspace):
    repo_id, root = workspace
    payload = {
        "repo_id": repo_id,
        "target_path": "main.py",
        "new_content": "print(1)\n",
        "rationale": "demo",
    }
    proposal = client.post("/api/patches/propose", json=payload)
    assert proposal.status_code == 200, proposal.text
    assert (root / "main.py").read_text() == SOURCE
    approval = {key: proposal.json()[key] for key in ("proposal_id", "confirm_token")}
    approval["confirmed_by_user"] = True
    success = client.post("/api/patches/confirm", json=approval)
    assert success.status_code == 200 and success.json()["applied"] is True
    assert (root / "main.py").read_text() == payload["new_content"]
    denied = client.post("/api/patches/confirm", json=approval)
    assert denied.status_code == 403
    for result, outcome in ((success.json(), "pass"), (denied.json()["error"], "fail")):
        trace = client.get(f"/api/traces/{result['trace_id']}")
        assert trace.status_code == 200
        assert trace.json()["feature_id"] == "F07" and trace.json()["outcome"] == outcome
        assert trace.json()["error"] == result.get("code")
        assert approval["confirm_token"] not in trace.text


def test_ide_context_and_jump(client, workspace):
    repo_id, root = workspace
    payload = {"editor": "vscode", "file_path": str(root / "main.py"), "line": 2}
    accepted = client.post("/api/ide/context", json=payload)
    assert accepted.status_code == 200 and accepted.json()["accepted"] is True
    event = client.get("/api/ide/context/latest").json()["event"]
    assert event["repo_id"] == repo_id and event["line"] == 2
    params = {"repo_id": repo_id, "path": "main.py", "line": 2}
    jump = client.get("/api/ide/jump", params=params).json()
    assert jump["uri"].startswith("vscode://file") and jump["uri"].endswith("/main.py:2")
