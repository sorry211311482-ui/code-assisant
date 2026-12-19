"""F03 contract tests, runnable before the main FastAPI app is wired up."""

import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# The standalone pytest entry point need not include the repository root.
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.app.routers.repos import get_repo_registry, router
from backend.app.security.path_guard import PathGuard, RepoError
from backend.app.services.repo_registry import RepoRegistry


@pytest.fixture
def root(tmp_path):
    directory = tmp_path / "repo"
    directory.mkdir()
    (directory / "app.py").write_text("original")
    return directory


@pytest.fixture
def registry(tmp_path):
    return RepoRegistry(tmp_path / "data" / "mounts.db")


@pytest.fixture
def client(registry):
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_repo_registry] = lambda: registry
    with TestClient(app) as session:
        yield session


def assert_blocked(root, path, code):
    with pytest.raises(RepoError) as caught:
        PathGuard().resolve_path(root, path)
    assert caught.value.status_code == 403
    assert caught.value.code == code


def test_regular_paths_and_internal_links(root):
    (root / "alias").symlink_to("app.py")
    guard = PathGuard()
    assert guard.resolve_path(root, "alias") == root.resolve() / "app.py"
    assert guard.resolve_path(root, "./src/new.py") == root.resolve() / "src/new.py"
    assert guard.resolve_path(root, ".") == root.resolve()
    assert not (root / "src").exists()


@pytest.mark.parametrize(
    "path",
    ["../file", "a/../app.py", "../.env", "/etc/passwd", r"..\escape", r"C:\x", "\x00", "", None],
)
def test_path_traversal(root, path):
    assert_blocked(root, path, "PATH_OUT_OF_BOUNDS")


def test_absolute_paths_and_symlink_escape(root, tmp_path):
    outside = tmp_path / "repo-other"
    outside.mkdir()
    (outside / "source.py").touch()
    (root / "linked").symlink_to(outside, target_is_directory=True)
    (root / "file").symlink_to("linked/source.py")
    (root / "broken").symlink_to(outside / "missing")
    (root / "cycle").symlink_to("cycle")
    (outside / "back").symlink_to(root / "app.py")
    assert_blocked(root, "linked/back", "PATH_OUT_OF_BOUNDS")
    for path in (root / "app.py", outside, "linked/new.py", "file", "broken", "cycle"):
        assert_blocked(root, path, "PATH_OUT_OF_BOUNDS")


@pytest.mark.parametrize(
    "path",
    [
        ".env",
        "config/.ENV.local",
        ".git/config",
        "keys/prod.PEM",
        "tls/client.key",
        "id_rsa",
        "data/id_ed25519",
        "tokens/AuthKey.p8",
        ".envrc",
        ".ssh/config",
        "secrets/app.py",
        "cloud-credentials.json",
    ],
)
def test_sensitive_paths(root, path):
    target = root / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("private")
    assert_blocked(root, path, "SENSITIVE_FILE_BLOCKED")


def test_sensitive_names_on_both_sides_of_symlinks(root):
    (root / ".env").write_text("private")
    (root / "settings.py").symlink_to(".env")
    (root / "key.pem").symlink_to("app.py")
    for path in ("settings.py", "key.pem"):
        assert_blocked(root, path, "SENSITIVE_FILE_BLOCKED")


def test_mount_list_persist_and_unmount(client, root, tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    assert client.get("/api/repos").json() == {"items": []}
    mounted = []
    for folder, role in [(root, "reference"), (workspace, "workspace")]:
        body = {
            "name": folder.name,
            "root_path": str(folder),
            "role": role,
            "language_hint": "python",
        }
        response = client.post("/api/repos/mount", json=body)
        assert response.status_code in (200, 201)
        repo = response.json()
        assert repo["repo_id"]
        assert repo.items() >= {**body, "root_path": str(folder.resolve())}.items()
        mounted.append(repo)

    assert client.get("/api/repos").json() == {"items": mounted}
    repo_id = mounted[0]["repo_id"]
    reopened = RepoRegistry(tmp_path / "data" / "mounts.db")
    assert reopened.get(repo_id).role == "reference"
    assert client.delete(f"/api/repos/{repo_id}").json() == {
        "removed": True,
        "repo_id": repo_id,
    }
    assert client.get("/api/repos").json() == {"items": mounted[1:]}
    assert (root / "app.py").read_text() == "original"
    response = client.delete(f"/api/repos/{repo_id}")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "REPO_NOT_FOUND"
    with pytest.raises(RepoError, match="REPO_NOT_FOUND"):
        reopened.get(repo_id)


def test_mount_rejects_bad_requests_without_registering(client, root):
    body = {"name": "app", "root_path": str(root), "role": "workspace"}
    for change in (
        {"root_path": str(root / "app.py")},
        {"root_path": str(root / "missing")},
        {"root_path": ""},
        {"root_path": "/"},
        {"name": "  "},
        {"role": "admin"},
        {"language_hint": "invalid"},
        {"repo_id": "spoofed"},
    ):
        response = client.post("/api/repos/mount", json=body | change)
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "INVALID_ARGUMENT"
        assert error["trace_id"] and error["message"] and error["hint"]
    assert client.get("/api/repos").json() == {"items": []}


@pytest.mark.parametrize("relative", [".git", ".ssh", "secrets", "credentials/dev"])
def test_cannot_mount_sensitive_subdirectory_via_alias(client, root, relative):
    folder = root / relative
    folder.mkdir(parents=True)
    alias = root / "alias"
    alias.symlink_to(folder, target_is_directory=True)
    response = client.post(
        "/api/repos/mount",
        json={"name": "ref", "root_path": str(alias), "role": "reference"},
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "SENSITIVE_FILE_BLOCKED"
    assert client.get("/api/repos").json() == {"items": []}


def test_proposal_uses_stored_role_before_target_lookup(registry, root, tmp_path):
    ref = registry.mount(name="ref", root_path=root, role="reference")
    assert registry.resolve_path(ref.repo_id, "app.py") == root.resolve() / "app.py"
    for target in ("app.py", "unknown", "../outside"):
        with pytest.raises(RepoError) as caught:
            registry.resolve_path(ref.repo_id, target, for_write=True)
        assert caught.value.code == "REFERENCE_REPO_READONLY"
        assert caught.value.status_code == 403
    assert (root / "app.py").read_text() == "original"
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    ws = registry.mount(name="work", root_path=workspace, role="workspace")
    target = registry.resolve_path(ws.repo_id, "new.py", for_write=True)
    assert target == workspace.resolve() / "new.py"
    assert not target.exists()
    with pytest.raises(RepoError, match="SENSITIVE_FILE_BLOCKED"):
        registry.resolve_path(ws.repo_id, ".env", for_write=True)


def test_conflicting_roles_cannot_overlap(registry, root, tmp_path):
    ref = registry.mount(name="ref", root_path=root, role="reference")
    alias = tmp_path / "alias"
    alias.symlink_to(root, target_is_directory=True)
    nested = root / "subdir"
    nested.mkdir()
    folders = [root, alias, nested, root.parent]
    case_alias = root.with_name(root.name.upper())
    if case_alias.exists() and case_alias.samefile(root):
        folders.append(case_alias / nested.name)
    for folder in folders:
        with pytest.raises(RepoError, match="REFERENCE_REPO_READONLY"):
            registry.mount(name="other", root_path=folder, role="workspace")
    assert registry.get(ref.repo_id).role == "reference"


def test_cannot_mount_reference_inside_workspace(registry, root):
    registry.mount(name="work", root_path=root, role="workspace")
    nested = root / "module"
    nested.mkdir()
    with pytest.raises(RepoError, match="REFERENCE_REPO_READONLY"):
        registry.mount(name="ref", root_path=nested, role="reference")


def test_mount_root_replaced_by_symlink_fails_closed(registry, root, tmp_path):
    mount = registry.mount(name="repo", root_path=root, role="reference")
    root.rename(tmp_path / "old")
    root.symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(RepoError, match="PATH_OUT_OF_BOUNDS"):
        registry.resolve_path(mount.repo_id, "outside")
