from __future__ import annotations

import os
import sys
from pathlib import Path

from fastapi.testclient import TestClient

# Ensure backend package is importable when tests run from repo root.
REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


def _load_app(monkeypatch, **env):
    # Clear relevant env then apply overrides.
    for key in ["DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "DEEPSEEK_MODEL"]:
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)

    # Reload config/app modules so env is re-read.
    for mod_name in list(sys.modules):
        if mod_name == "app" or mod_name.startswith("app."):
            del sys.modules[mod_name]

    from app.main import create_app  # noqa: WPS433

    return create_app()


def test_health_reports_config_without_leaking_secret(monkeypatch):
    monkeypatch_env = {
        "DEEPSEEK_API_KEY": "sk-test-secret-should-not-leak",
        "DEEPSEEK_BASE_URL": "https://api.deepseek.com",
        "DEEPSEEK_MODEL": "deepseek-chat",
    }
    app = _load_app(monkeypatch, **monkeypatch_env)
    client = TestClient(app)

    resp = client.get("/api/health")
    assert resp.status_code == 200
    data = resp.json()

    assert data["status"] == "ok"
    assert data["default_model"] == "deepseek-chat"
    assert data["base_url"] == "https://api.deepseek.com"
    assert data["api_key_configured"] is True
    assert "db_ready" in data
    assert isinstance(data["db_ready"], bool)

    # Must never expose the key or its value.
    dumped = str(data)
    assert "sk-test-secret-should-not-leak" not in dumped
    assert "DEEPSEEK_API_KEY" not in dumped
    assert "api_key" not in data


def test_health_defaults_when_key_missing(monkeypatch):
    app = _load_app(monkeypatch, DEEPSEEK_API_KEY=None)
    client = TestClient(app)

    resp = client.get("/api/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["default_model"] == "deepseek-chat"
    assert data["base_url"] == "https://api.deepseek.com"
    assert data["api_key_configured"] is False


def test_unified_error_envelope_for_validation_error(monkeypatch):
    app = _load_app(monkeypatch)
    client = TestClient(app)

    # /api/health has no required params; use a route that will 404/422 style.
    # Send invalid JSON body to a POST endpoint we add for validation check.
    resp = client.post("/api/_validation_probe", json={"limit": "not-an-int"})
    assert resp.status_code == 400
    body = resp.json()

    assert "error" in body
    err = body["error"]
    assert err["code"] == "INVALID_ARGUMENT"
    assert isinstance(err["message"], str) and err["message"]
    assert isinstance(err["hint"], str) and err["hint"]
    assert isinstance(err["trace_id"], str) and err["trace_id"]
    assert isinstance(err.get("details"), dict)


def test_unified_error_envelope_for_not_found(monkeypatch):
    app = _load_app(monkeypatch)
    client = TestClient(app)

    resp = client.get("/api/no-such-route")
    assert resp.status_code == 404
    body = resp.json()
    err = body["error"]
    assert err["code"] == "NOT_FOUND"
    assert isinstance(err["trace_id"], str) and err["trace_id"]
    assert "message" in err and "hint" in err


def test_pydantic_models_validate_step_trace_contract(monkeypatch):
    # Import after env isolation not required but keeps consistency.
    for mod_name in list(sys.modules):
        if mod_name == "app" or mod_name.startswith("app."):
            del sys.modules[mod_name]
    # minimal import path setup
    if str(BACKEND_ROOT) not in sys.path:
        sys.path.insert(0, str(BACKEND_ROOT))

    from app.schemas.step_trace import StepTrace  # noqa: WPS433

    payload = {
        "trace_id": "st_20261219_001",
        "repo_id": "repo_ref_01",
        "file_path": "langgraph/pregel/loop.py",
        "language": "python",
        "entry_symbol": "PregelLoop.tick",
        "mode": "real",
        "fallback_reason": None,
        "code_lines": [{"line": 42, "text": "def tick(self, tasks):"}],
        "mocked_calls": [],
        "steps": [
            {
                "index": 0,
                "line": 43,
                "function": "tick",
                "event": "line",
                "locals_snapshot": {"tasks": ["node_a"], "pending": []},
                "locals_diff": {"added": {"pending": "[]"}, "changed": {}, "removed": []},
                "structure_events": [{"target": "pending", "op": "init", "summary": "创建空任务列表"}],
                "stdout_delta": "",
                "explanation": "初始化本轮待调度任务队列",
            }
        ],
        "truncated": False,
        "duration_ms": 148,
    }
    trace = StepTrace.model_validate(payload)
    assert trace.mode == "real"
    assert trace.fallback_reason is None
    assert trace.steps[0].line == 43

    # simulated requires fallback_reason
    bad = dict(payload)
    bad["mode"] = "simulated"
    bad["fallback_reason"] = None
    try:
        StepTrace.model_validate(bad)
        assert False, "expected validation error"
    except Exception as exc:
        assert "fallback_reason" in str(exc)


def test_pydantic_models_validate_patch_and_memory(monkeypatch):
    for mod_name in list(sys.modules):
        if mod_name == "app" or mod_name.startswith("app."):
            del sys.modules[mod_name]
    if str(BACKEND_ROOT) not in sys.path:
        sys.path.insert(0, str(BACKEND_ROOT))

    from app.schemas.patch import PatchProposal, PatchConfirmRequest  # noqa: WPS433
    from app.schemas.memory import LearningMemoryUpsert, ConfusionNoteCreate  # noqa: WPS433
    from app.schemas.error import ErrorEnvelope, ErrorBody  # noqa: WPS433

    proposal = PatchProposal.model_validate(
        {
            "proposal_id": "pp_1",
            "repo_id": "repo_ws_1",
            "target_path": "src/a.py",
            "unified_diff": "--- a/src/a.py\n+++ b/src/a.py\n",
            "confirm_token": "tok",
            "expires_at": "2026-12-19T16:00:00Z",
            "risk_summary": "low",
            "base_sha256": "abc",
            "rationale": "test",
        }
    )
    assert proposal.repo_id == "repo_ws_1"

    confirm = PatchConfirmRequest.model_validate(
        {"proposal_id": "pp_1", "confirm_token": "tok", "confirmed_by_user": True}
    )
    assert confirm.confirmed_by_user is True

    mem = LearningMemoryUpsert.model_validate(
        {
            "one_liner": "入口",
            "upstream": ["a"],
            "downstream": ["b"],
            "mastery": "confused",
            "notes": "note",
        }
    )
    assert mem.mastery == "confused"

    confusion = ConfusionNoteCreate.model_validate({"question": "why?", "line_range": "10-20", "resolved": False})
    assert confusion.resolved is False

    err = ErrorEnvelope(error=ErrorBody(code="INVALID_ARGUMENT", message="m", hint="h", trace_id="t", details={}))
    assert err.error.code == "INVALID_ARGUMENT"
