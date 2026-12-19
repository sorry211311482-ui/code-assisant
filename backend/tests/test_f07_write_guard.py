"""F07 acceptance tests. Mount the router locally until main.py integrates it."""

import hashlib
import json
import os
import sqlite3
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from threading import Barrier

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend.app.routers.patches import router
from backend.app.routers.repos import get_repo_registry
from backend.app.security import write_guard
from backend.app.security.path_guard import RepoError
from backend.app.services.patch_service import PatchService
from backend.app.services.repo_registry import RepoRegistry
from contracts.validate import load, validate

PROPOSE = "/api/patches/propose"
CONFIRM = "/api/patches/confirm"
ORIGINAL = b"count = 1\r\n"
UPDATED = "count = 2  # 变更"


@pytest.fixture
def root(tmp_path):
    directory = tmp_path / "workspace"
    directory.mkdir()
    (directory / "app.py").write_bytes(ORIGINAL)
    return directory


@pytest.fixture
def registry(tmp_path):
    return RepoRegistry(tmp_path / "data" / "repos.db")


@pytest.fixture
def client(registry):
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_repo_registry] = lambda: registry
    with TestClient(app) as session:
        yield session


@pytest.fixture
def request_body(root, registry):
    repo = registry.mount(name="workspace", root_path=root, role="workspace")
    return {
        "repo_id": repo.repo_id,
        "target_path": "app.py",
        "new_content": UPDATED,
        "rationale": "调整计数",
    }


def propose(client, body):
    response = client.post(PROPOSE, json=body)
    assert response.status_code == 200, response.text
    result = response.json()
    validate("PatchProposal", load(ROOT / "contracts/schemas/PatchProposal.schema.json"), result)
    return result


def approval(proposal):
    return {
        "proposal_id": proposal["proposal_id"],
        "confirm_token": proposal["confirm_token"],
        "confirmed_by_user": True,
    }


def assert_error(response, code, status=403):
    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert error["code"] == code
    assert error["message"] and error["hint"] and error["trace_id"]
    assert error["details"] == {}


def test_reference_denied_before_any_path_lookup(client, registry, root, monkeypatch):
    repo = registry.mount(name="ref", root_path=root, role="reference")
    monkeypatch.setattr(Path, "resolve", lambda *args, **kwargs: pytest.fail("resolved reference"))
    body = {"repo_id": repo.repo_id, "target_path": "app.py", "new_content": UPDATED, "rationale": "test"}
    assert_error(client.post(PROPOSE, json=body), "REFERENCE_REPO_READONLY")
    assert_error(client.post(PROPOSE, json=body | {"target_path": "../x"}), "REFERENCE_REPO_READONLY")
    assert (root / "app.py").read_bytes() == ORIGINAL


def test_single_use_exact_bytes_and_atomic_replace(client, request_body, root, monkeypatch):
    target = root / "app.py"
    target.chmod(0o751)
    proposal = propose(client, request_body | {"risk_summary": "检查调用处"})
    assert proposal["risk_summary"] == "检查调用处"
    assert proposal["base_sha256"] == hashlib.sha256(ORIGINAL).hexdigest()
    diff = proposal["unified_diff"]
    assert diff.startswith("--- a/app.py\n+++ b/app.py\n@@ ")
    assert "-count = 1\r\n+" + UPDATED + "\n\\ No newline at end of file\n" in diff
    assert target.read_bytes() == ORIGINAL
    assert list(root.iterdir()) == [target]
    replaced = []
    replace = os.replace

    def check_replace(src, dst, **kwargs):
        assert target.read_bytes() == ORIGINAL
        assert Path(src).name != Path(dst).name == "app.py"
        replaced.append(dst)
        return replace(src, dst, **kwargs)

    monkeypatch.setattr(os, "replace", check_replace)
    response = client.post(CONFIRM, json=approval(proposal))
    assert response.status_code == 200, response.text
    result = response.json()
    assert result.pop("trace_id").startswith("tr_")
    assert result == {
        "applied": True,
        "repo_id": request_body["repo_id"],
        "target_path": "app.py",
        "new_sha256": hashlib.sha256(UPDATED.encode()).hexdigest(),
    }
    assert_error(client.post(CONFIRM, json=approval(proposal)), "CONFIRM_TOKEN_INVALID")
    assert len(replaced) == 1
    assert target.read_bytes() == UPDATED.encode()
    assert target.stat().st_mode & 0o777 == 0o751
    assert list(root.iterdir()) == [target]


def test_missing_forged_and_cross_proposal_tokens(client, root, request_body, registry):
    first, second = (propose(client, request_body) for _ in range(2))
    assert first["proposal_id"] != second["proposal_id"]
    assert first["confirm_token"] != second["confirm_token"]
    data = approval(first)
    without = {key: value for key, value in data.items() if key != "confirm_token"}
    assert_error(client.post(CONFIRM, json=without), "CONFIRM_TOKEN_REQUIRED")
    for token in (None, "", " "):
        assert_error(
            client.post(CONFIRM, json=without | {"confirm_token": token}), "CONFIRM_TOKEN_REQUIRED"
        )
    for token in ("forged", "伪造", second["confirm_token"]):
        assert_error(client.post(CONFIRM, json=without | {"confirm_token": token}), "CONFIRM_TOKEN_INVALID")
    assert_error(client.post(CONFIRM, json=data | {"proposal_id": "missing"}), "CONFIRM_TOKEN_INVALID")
    assert (root / "app.py").read_bytes() == ORIGINAL
    assert first["confirm_token"].encode() not in registry.db_path.read_bytes()
    assert client.post(CONFIRM, json=data).status_code == 200
    assert_error(client.post(CONFIRM, json=approval(second)), "FILE_CONFLICT", 409)


def test_only_explicit_boolean_true_and_server_side_patch(client, request_body, root):
    assert_error(
        client.post(PROPOSE, json=request_body | {"repo_role": "workspace"}), "INVALID_ARGUMENT", 400
    )
    data = approval(propose(client, request_body))
    data.pop("confirmed_by_user")
    for changes in (
        {},
        {"confirmed_by_user": False},
        {"confirmed_by_user": 1},
        {"confirmed_by_user": "true"},
        {"confirmed_by_user": True, "new_content": "forged"},
    ):
        response = client.post(CONFIRM, json=data | changes)
        assert_error(response, "INVALID_ARGUMENT", 400)
        assert data["confirm_token"] not in response.text
    assert (root / "app.py").read_bytes() == ORIGINAL


def test_token_expires_at_fifteen_minutes(client, request_body, root, monkeypatch):
    now = 1_800_000_000
    monkeypatch.setattr(write_guard, "time", lambda: now)
    proposal = propose(client, request_body)
    assert datetime.fromisoformat(proposal["expires_at"]).timestamp() == now + 900
    now += 900
    assert_error(client.post(CONFIRM, json=approval(proposal)), "CONFIRM_TOKEN_INVALID")
    assert (root / "app.py").read_bytes() == ORIGINAL


@pytest.mark.parametrize("external", [b"count = 1\n", b"edited", None])
def test_external_changes_are_conflicts(client, root, request_body, external):
    target = root / "app.py"
    data = approval(propose(client, request_body))
    if external is None:
        target.unlink()
    else:
        target.write_bytes(external)
    assert_error(client.post(CONFIRM, json=data), "FILE_CONFLICT", 409)
    assert (target.read_bytes() if target.exists() else None) == external
    target.write_bytes(ORIGINAL)
    assert_error(client.post(CONFIRM, json=data), "CONFIRM_TOKEN_INVALID")
    assert target.read_bytes() == ORIGINAL


def test_changes_while_staging_are_not_overwritten(client, request_body, root, monkeypatch):
    data = approval(propose(client, request_body))
    target = root / "app.py"
    monkeypatch.setattr(os, "fsync", lambda fd: target.write_bytes(b"external edit"))
    assert_error(client.post(CONFIRM, json=data), "FILE_CONFLICT", 409)
    assert target.read_bytes() == b"external edit"
    assert list(root.iterdir()) == [target]


def test_new_file_only_after_approval_and_absence_distinct_from_empty(client, request_body, root):
    body = request_body | {"target_path": "src/module.py"}
    proposal = propose(client, body)
    assert proposal["base_sha256"] == hashlib.sha256(b"").hexdigest()
    assert proposal["unified_diff"].startswith("--- /dev/null\n+++ b/src/module.py\n")
    assert not (root / "src").exists()
    assert client.post(CONFIRM, json=approval(proposal)).status_code == 200
    assert (root / "src/module.py").read_bytes() == UPDATED.encode()
    target = root / "empty.py"
    body["target_path"] = target.name
    for change in (target.touch, target.unlink):
        data = approval(propose(client, body))
        change()
        assert_error(client.post(CONFIRM, json=data), "FILE_CONFLICT", 409)


@pytest.mark.parametrize(
    "path,code",
    [
        ("../escape.py", "PATH_OUT_OF_BOUNDS"),
        ("/etc/passwd", "PATH_OUT_OF_BOUNDS"),
        (".env", "SENSITIVE_FILE_BLOCKED"),
        ("subdir/private.pem", "SENSITIVE_FILE_BLOCKED"),
        (".git/config", "SENSITIVE_FILE_BLOCKED"),
    ],
)
def test_path_guard_applies_to_proposals(client, request_body, path, code):
    assert_error(client.post(PROPOSE, json=request_body | {"target_path": path}), code)


def test_symlink_rechecked_at_confirmation(client, request_body, root, tmp_path):
    data = approval(propose(client, request_body))
    outside = tmp_path / "outside.py"
    outside.write_bytes(ORIGINAL)
    target = root / "app.py"
    target.unlink()
    target.symlink_to(outside)
    assert_error(client.post(CONFIRM, json=data), "PATH_OUT_OF_BOUNDS")
    assert_error(client.post(PROPOSE, json=request_body), "PATH_OUT_OF_BOUNDS")
    assert outside.read_bytes() == ORIGINAL
    target.unlink()
    target.symlink_to(".env")
    (root / ".env").write_bytes(ORIGINAL)
    assert_error(client.post(PROPOSE, json=request_body), "SENSITIVE_FILE_BLOCKED")


def test_same_content_symlink_retarget_is_not_approved(client, request_body, root):
    alias = root / "alias.py"
    alias.symlink_to("app.py")
    data = approval(propose(client, request_body | {"target_path": "alias.py"}))
    alias.unlink()
    (root / "other.py").write_bytes(ORIGINAL)
    alias.symlink_to("other.py")
    assert_error(client.post(CONFIRM, json=data), "FILE_CONFLICT", 409)
    assert alias.read_bytes() == (root / "app.py").read_bytes() == ORIGINAL


def test_unmounted_workspace_cannot_turn_into_reference(client, request_body, registry, root):
    data = approval(propose(client, request_body))
    registry.unmount(request_body["repo_id"])
    registry.mount(name="ref", root_path=root, role="reference")
    assert_error(client.post(CONFIRM, json=data), "REPO_NOT_FOUND", 404)
    assert (root / "app.py").read_bytes() == ORIGINAL


def test_confirm_rechecks_live_mount_role(client, request_body, registry, root):
    data = approval(propose(client, request_body))
    db = sqlite3.connect(registry.db_path)
    try:
        with db:
            db.execute(
                "UPDATE mounted_repos SET role = 'reference' WHERE repo_id = ?", (request_body["repo_id"],)
            )
    finally:
        db.close()
    assert_error(client.post(CONFIRM, json=data), "REFERENCE_REPO_READONLY")
    assert (root / "app.py").read_bytes() == ORIGINAL


def test_standalone_guard_does_not_follow_replaced_root(root, tmp_path):
    guard = write_guard.WriteGuard()
    proposal = guard.propose_patch(
        repo_id="ws",
        repo_role="workspace",
        repo_root=root,
        target_path="app.py",
        new_content=UPDATED,
        rationale="test",
    )
    root.rename(tmp_path / "previous")
    root.mkdir()
    (root / "app.py").write_bytes(ORIGINAL)
    with pytest.raises(RepoError, match="PATH_OUT_OF_BOUNDS"):
        guard.confirm_patch(**approval(proposal))
    assert (root / "app.py").read_bytes() == ORIGINAL


def test_hardlink_does_not_disclose_sensitive_file(client, root, request_body):
    private = root / ".env"
    private.write_bytes(b"PRIVATE")
    (root / "alias.py").hardlink_to(private)
    response = client.post(PROPOSE, json=request_body | {"target_path": "alias.py"})
    assert_error(response, "PATH_OUT_OF_BOUNDS")
    assert "PRIVATE" not in response.text


@pytest.mark.parametrize("same_token", [True, False])
def test_restart_and_concurrent_confirmations(client, request_body, registry, root, same_token):
    first = approval(propose(client, request_body))
    second = first if same_token else approval(propose(client, request_body))
    ready = Barrier(2)

    def confirm(data):
        service = PatchService(RepoRegistry(registry.db_path))
        ready.wait(timeout=5)
        try:
            return service.confirm_patch(**data)["applied"]
        except RepoError as exc:
            return exc.code

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = [executor.submit(confirm, data) for data in (first, second)]
        failure = "CONFIRM_TOKEN_INVALID" if same_token else "FILE_CONFLICT"
        assert {f.result() for f in results} == {True, failure}
    assert (root / "app.py").read_bytes() == UPDATED.encode()


def test_replace_failure_leaves_original_and_no_tempfile(client, request_body, root, monkeypatch):
    data = approval(propose(client, request_body))

    def fail(*args, **kwargs):
        raise OSError("local path must not leak")

    monkeypatch.setattr(os, "replace", fail)
    response = client.post(CONFIRM, json=data)
    assert_error(response, "INTERNAL_ERROR", 500)
    assert "local path" not in response.text
    assert_error(client.post(CONFIRM, json=data), "CONFIRM_TOKEN_INVALID")
    assert (root / "app.py").read_bytes() == ORIGINAL
    assert list(root.iterdir()) == [root / "app.py"]


def test_reject_noop_and_non_text_diff(client, request_body, root):
    body = request_body | {"new_content": ORIGINAL.decode()}
    assert_error(client.post(PROPOSE, json=body), "INVALID_ARGUMENT", 400)
    (root / "app.py").write_bytes(b"\xff")
    assert_error(client.post(PROPOSE, json=request_body), "INVALID_ARGUMENT", 400)


def test_trace_records_decision_without_input_or_token(client, request_body, tmp_path):
    data = approval(propose(client, request_body))
    success = client.post(CONFIRM, json=data).json()
    rejection = client.post(CONFIRM, json=data).json()["error"]
    events = [
        json.loads(line)
        for trace in (tmp_path / "traces").glob("*.jsonl")
        for line in trace.read_text().splitlines()
    ]
    assert [event["outcome"] for event in events] == ["pass", "pass", "fail"]
    assert events[1]["trace_id"] == success["trace_id"]
    assert events[2]["trace_id"] == rejection["trace_id"]
    assert events[2]["error"] == "CONFIRM_TOKEN_INVALID"
    for value in (data["confirm_token"], UPDATED, request_body["rationale"], "app.py"):
        assert value not in str(events)


def test_denial_trace_cannot_be_redirected_into_reference(client, registry, root, tmp_path):
    repo = registry.mount(name="ref", root_path=root, role="reference")
    (tmp_path / "traces").symlink_to(root, target_is_directory=True)
    body = {"repo_id": repo.repo_id, "target_path": "app.py", "new_content": UPDATED, "rationale": "test"}
    assert_error(client.post(PROPOSE, json=body), "REFERENCE_REPO_READONLY")
    assert list(root.iterdir()) == [root / "app.py"]
