"""F08 REST contracts against an isolated FastAPI app and real repository mounts."""

import shlex
import sys
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.app.routers import ide
from backend.app.services.repo_registry import RepoRegistry

CONTEXT = "/api/ide/context"
LATEST = f"{CONTEXT}/latest"
JUMP = "/api/ide/jump"


@pytest.fixture
def registry(tmp_path):
    return RepoRegistry(tmp_path / "mounts.db")


@pytest.fixture
def repo(tmp_path, registry):
    root = tmp_path / "workspace"
    (root / "src").mkdir(parents=True)
    (root / "src/main.py").write_text("print('hi')\n" * 20, encoding="utf-8")
    (root / ".env").write_text("PRIVATE=1\n", encoding="utf-8")
    return registry.mount(name="ws", root_path=root, role="workspace")


def make_app(registry):
    app = FastAPI()
    app.include_router(ide.router)
    app.dependency_overrides[ide.get_repo_registry] = lambda: registry
    return app


@pytest.fixture
def client(registry):
    with TestClient(make_app(registry)) as session:
        yield session


def assert_error(response, status, code):
    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert error["code"] == code
    assert error["trace_id"] and error["message"] and error["hint"]
    assert error["details"] == {}
    assert "PRIVATE" not in response.text


def test_latest_context_default_null(client):
    resp = client.get(LATEST)
    assert resp.status_code == 200
    assert resp.json() == {"event": None}


def test_latest_rechecks_the_file_after_a_link_swap(client, repo):
    path = repo.root_path / "src/main.py"
    payload = {"editor": "vscode", "file_path": str(path), "line": 1, "selection": "previous"}
    assert client.post(CONTEXT, json=payload).status_code == 200
    path.unlink()
    path.symlink_to(repo.root_path / ".env")
    assert client.get(LATEST).json() == {"event": None}


@pytest.mark.parametrize("editor", ["vscode", "pycharm", "other"])
def test_context_round_trip_matches_ide_event(client, repo, editor):
    payload = {
        "editor": editor,
        "file_path": str(repo.root_path / "src/main.py"),
        "line": 12,
        "end_line": 14,
        "selection": "print('hi')\n# 选区",
    }
    response = client.post(CONTEXT, json=payload)
    assert response.status_code == 200
    location = {"repo_id": repo.repo_id, "relative_path": "src/main.py"}
    assert response.json() == {"accepted": True, **location, "line": 12, "end_line": 14}
    latest = client.get(LATEST)
    assert latest.status_code == 200
    event = latest.json()["event"]
    assert event["event_id"]
    assert datetime.fromisoformat(event["received_at"]).tzinfo is not None
    assert event == {
        **payload,
        **location,
        "event_id": event["event_id"],
        "received_at": event["received_at"],
    }
    assert client.get(LATEST).json() == latest.json()


def test_latest_replaced_only_on_success_and_scoped_to_app(client, repo, registry):
    payload = {"editor": "vscode", "file_path": str(repo.root_path / "src/main.py"), "line": 1}
    assert client.post(CONTEXT, json={**payload, "selection": "first"}).status_code == 200
    first = client.get(LATEST).json()["event"]
    second = client.post(CONTEXT, json={**payload, "editor": "pycharm", "line": 2})
    assert second.status_code == 200
    assert second.json()["end_line"] is None
    latest = client.get(LATEST).json()["event"]
    assert latest["event_id"] != first["event_id"]
    assert latest["editor"] == "pycharm" and latest["line"] == 2
    assert latest["end_line"] is None and latest["selection"] is None
    blocked = {**payload, "file_path": str(repo.root_path / ".env"), "selection": "PRIVATE"}
    assert_error(client.post(CONTEXT, json=blocked), 403, "SENSITIVE_FILE_BLOCKED")
    assert client.get(LATEST).json() == {"event": latest}
    with TestClient(make_app(registry)) as other:
        assert other.get(LATEST).json() == {"event": None}
    registry.unmount(repo.repo_id)
    assert client.get(LATEST).json() == {"event": None}
    assert_error(client.post(CONTEXT, json=payload), 403, "PATH_OUT_OF_BOUNDS")


def test_pycharm_relative_path_with_explicit_mount(client, repo):
    payload = {"editor": "pycharm", "file_path": "src/main.py", "line": 1}
    assert_error(client.post(CONTEXT, json=payload), 403, "PATH_OUT_OF_BOUNDS")
    response = client.post(CONTEXT, json={**payload, "repo_id": repo.repo_id})
    assert response.status_code == 200
    assert response.json() == {
        "accepted": True,
        "repo_id": repo.repo_id,
        "relative_path": "src/main.py",
        "line": 1,
        "end_line": None,
    }


def test_nested_mount_and_internal_symlink(client, registry, repo):
    src = repo.root_path / "src"
    nested = registry.mount(name="src", root_path=src, role="workspace")
    (src / "link.py").symlink_to("main.py")
    payload = {"editor": "vscode", "file_path": str(src / "link.py"), "line": 1}
    response = client.post(CONTEXT, json=payload)
    assert response.status_code == 200
    assert response.json()["repo_id"] == nested.repo_id
    assert response.json()["relative_path"] == "main.py"
    assert client.get(LATEST).json()["event"]["file_path"] == str(src / "main.py")


def test_unmounted_paths_and_cross_mount_links(client, registry, repo, tmp_path):
    other = tmp_path / "workspace-copy"
    other.mkdir()
    outside = other / "main.py"
    outside.write_text("x = 1\n")
    (other / "alias.py").symlink_to(repo.root_path / "src/main.py")
    base = {"editor": "vscode", "line": 1}
    for path in (
        outside,
        other / "alias.py",
        repo.root_path / "../workspace-copy/main.py",
        "/etc/passwd",
    ):
        response = client.post(CONTEXT, json={**base, "file_path": str(path)})
        assert_error(response, 403, "PATH_OUT_OF_BOUNDS")
    ref = registry.mount(name="ref", root_path=other, role="reference")
    response = client.post(CONTEXT, json={**base, "file_path": str(outside)})
    assert response.status_code == 200 and response.json()["repo_id"] == ref.repo_id
    (repo.root_path / "redirect.py").symlink_to(outside)
    for payload in (
        {"file_path": str(repo.root_path / "redirect.py")},
        {"file_path": str(outside), "repo_id": repo.repo_id},
        {"file_path": "../workspace-copy/main.py", "repo_id": repo.repo_id},
    ):
        assert_error(client.post(CONTEXT, json={**base, **payload}), 403, "PATH_OUT_OF_BOUNDS")


@pytest.mark.parametrize(
    ("path", "code"),
    [
        ("src/../src/main.py", "PATH_OUT_OF_BOUNDS"),
        ("src/invalid\x00name.py", "PATH_OUT_OF_BOUNDS"),
        ("escape.py", "PATH_OUT_OF_BOUNDS"),
        ("loop.py", "PATH_OUT_OF_BOUNDS"),
        (".env", "SENSITIVE_FILE_BLOCKED"),
        ("alias.py", "SENSITIVE_FILE_BLOCKED"),
        (".env.local", "SENSITIVE_FILE_BLOCKED"),
        ("src/private.pem", "SENSITIVE_FILE_BLOCKED"),
    ],
)
def test_both_routes_guard_original_path_before_following_links(client, repo, path, code):
    root = repo.root_path
    (root / "escape.py").symlink_to(root.parent / "mounts.db")
    (root / "loop.py").symlink_to("loop.py")
    (root / "alias.py").symlink_to(".env")
    (root / ".env.local").symlink_to("src/main.py")
    payload = {
        "editor": "pycharm",
        "file_path": str(root / path),
        "line": 1,
        "selection": "PRIVATE",
    }
    assert_error(client.post(CONTEXT, json=payload), 403, code)
    assert_error(client.get(JUMP, params={"repo_id": repo.repo_id, "path": path}), 403, code)
    assert client.get(LATEST).json() == {"event": None}


@pytest.mark.parametrize("path", ["src", "src/missing.py"])
def test_both_routes_require_a_regular_file(client, repo, path):
    payload = {"editor": "vscode", "file_path": str(repo.root_path / path), "line": 1}
    assert_error(client.post(CONTEXT, json=payload), 404, "FILE_NOT_FOUND")
    assert_error(
        client.get(JUMP, params={"repo_id": repo.repo_id, "path": path}), 404, "FILE_NOT_FOUND"
    )


@pytest.mark.parametrize(
    "bad",
    [{"editor": "vim"}, {"line": True}, {"line": 0}, {"end_line": 1}, {"selection": 123}],
)
def test_context_validates_editor_range_and_selection(client, repo, bad):
    payload = {
        "editor": "vscode",
        "file_path": str(repo.root_path / "src/main.py"),
        "line": 2,
        "selection": "PRIVATE",
    }
    assert_error(client.post(CONTEXT, json={**payload, **bad}), 400, "INVALID_ARGUMENT")
    assert client.get(LATEST).json() == {"event": None}


def test_jump_generates_vscode_and_pycharm_commands(client, repo):
    params = {"repo_id": repo.repo_id, "path": "src/main.py"}
    path = repo.root_path / "src/main.py"
    default = client.get(JUMP, params=params)
    assert default.status_code == 200
    assert default.json() == {
        "editor": "vscode",
        "uri": f"vscode://file{path}:1",
        "cli_command": f"code -g {path}:1",
    }
    vscode = client.get(JUMP, params={**params, "line": 7, "editor": "vscode"})
    assert vscode.status_code == 200
    assert vscode.json() == {
        "editor": "vscode",
        "uri": f"vscode://file{path}:7",
        "cli_command": f"code -g {path}:7",
    }
    pycharm = client.get(JUMP, params={**params, "line": 7, "editor": "pycharm"})
    assert pycharm.status_code == 200
    assert pycharm.json() == {
        "editor": "pycharm",
        "uri": f"pycharm://open?file={path}&line=7",
        "cli_command": f"charm --line 7 {path}",
    }


@pytest.mark.parametrize("editor", ["vscode", "pycharm"])
def test_jump_escapes_uri_and_quotes_a_single_shell_argument(client, repo, editor):
    name = "中文 a'b;$(echo marker)&line=99+?#%.py"
    path = repo.root_path / name
    path.touch()
    params = {"repo_id": repo.repo_id, "path": name, "line": 13, "editor": editor}
    response = client.get(JUMP, params=params)
    assert response.status_code == 200
    jump = response.json()
    assert jump["editor"] == editor
    assert quote(str(path)) in jump["uri"]
    if editor == "vscode":
        assert jump["uri"] == f"vscode://file{quote(str(path))}:13"
        args = ["code", "-g", f"{path}:13"]
    else:
        uri = urlsplit(jump["uri"])
        assert (uri.scheme, uri.netloc, uri.fragment) == ("pycharm", "open", "")
        assert parse_qs(uri.query) == {"file": [str(path)], "line": ["13"]}
        args = ["charm", "--line", "13", str(path)]
    assert shlex.split(jump["cli_command"]) == args
    assert jump["cli_command"] == shlex.join(args)


def test_jump_rejects_absolute_paths_unmounted_repos_and_invalid_arguments(client, repo):
    params = {"repo_id": repo.repo_id, "path": "src/main.py"}
    for path in ("../outside.py", str(repo.root_path / "src/main.py"), "/etc/passwd"):
        assert_error(client.get(JUMP, params={**params, "path": path}), 403, "PATH_OUT_OF_BOUNDS")
    assert_error(client.get(JUMP, params={**params, "repo_id": "missing"}), 404, "REPO_NOT_FOUND")
    for bad in ({"editor": "vim"}, {"editor": "vscode; echo"}, {"line": 0}, {"line": "1; echo"}):
        assert_error(client.get(JUMP, params={**params, **bad}), 400, "INVALID_ARGUMENT")
