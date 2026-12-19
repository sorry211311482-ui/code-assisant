"""F04 file browsing tests."""

import hashlib
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.app.routers.files import get_repo_registry as files_get_repo_registry
from backend.app.routers.files import router as files_router
from backend.app.routers.repos import get_repo_registry as repos_get_repo_registry
from backend.app.routers.repos import router as repos_router
from backend.app.services.repo_registry import RepoRegistry


@pytest.fixture
def registry(tmp_path):
    return RepoRegistry(tmp_path / "data" / "mounts.db")


@pytest.fixture
def repo_tree(tmp_path, registry):
    root = tmp_path / "repo"
    root.mkdir()
    (root / "src").mkdir()
    (root / "src" / "main.py").write_text("line1\nline2\nline3\n", encoding="utf-8")
    (root / "src" / "util.ts").write_text("export const x = 1;\n", encoding="utf-8")
    # noise dirs that must be filtered
    (root / ".git").mkdir()
    (root / ".git" / "config").write_text("secret", encoding="utf-8")
    (root / "node_modules").mkdir()
    (root / "node_modules" / "pkg.js").write_text("x", encoding="utf-8")
    (root / "__pycache__").mkdir()
    (root / "__pycache__" / "a.pyc").write_text("x", encoding="utf-8")
    (root / ".venv").mkdir()
    (root / ".venv" / "lib.py").write_text("x", encoding="utf-8")
    # nested normal dir
    (root / "src" / "nested").mkdir()
    (root / "src" / "nested" / "deep.py").write_text("deep\n", encoding="utf-8")
    # sensitive file should not be exposed via tree/search/file
    (root / ".env").write_text("SECRET=1\n", encoding="utf-8")
    (root / "secrets").mkdir()
    (root / "secrets" / "prod.pem").write_text("PRIVATE", encoding="utf-8")
    repo = registry.mount(name="demo", root_path=root, role="reference", language_hint="python")
    return repo, root


@pytest.fixture
def client(registry):
    app = FastAPI()
    app.include_router(repos_router)
    app.include_router(files_router)
    app.dependency_overrides[repos_get_repo_registry] = lambda: registry
    app.dependency_overrides[files_get_repo_registry] = lambda: registry
    with TestClient(app) as session:
        yield session


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_tree_filters_noise_dirs(client, repo_tree):
    repo, _ = repo_tree
    resp = client.get(f"/api/repos/{repo.repo_id}/tree")
    assert resp.status_code == 200
    data = resp.json()
    assert data["repo_id"] == repo.repo_id
    names = {n["name"] for n in data["nodes"]}
    assert "src" in names
    assert ".git" not in names
    assert "node_modules" not in names
    assert "__pycache__" not in names
    assert ".venv" not in names
    # nested visible
    src = next(n for n in data["nodes"] if n["name"] == "src")
    child_names = {c["name"] for c in src.get("children", [])}
    assert "main.py" in child_names
    assert "nested" in child_names


def test_tree_respects_max_depth(client, repo_tree):
    repo, _ = repo_tree
    resp = client.get(f"/api/repos/{repo.repo_id}/tree", params={"max_depth": 1})
    assert resp.status_code == 200
    src = next(n for n in resp.json()["nodes"] if n["name"] == "src")
    # depth 1 means children of root included, but their children not expanded
    assert src["children"] == [] or all("children" not in c or c.get("children") in ([], None) for c in src.get("children", []))


def test_read_file_slice_returns_sha_and_total_lines(client, repo_tree):
    repo, root = repo_tree
    content = (root / "src" / "main.py").read_text(encoding="utf-8")
    resp = client.get(
        f"/api/repos/{repo.repo_id}/file",
        params={"path": "src/main.py", "start_line": 2, "end_line": 3},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["repo_id"] == repo.repo_id
    assert data["path"] == "src/main.py"
    assert data["total_lines"] == 3
    assert data["start_line"] == 2
    assert data["end_line"] == 3
    assert data["content"] == "line2\nline3"
    assert data["sha256"] == _sha256(content)
    assert data["language"] == "python"


def test_read_file_slice_truncates_over_200_lines(client, repo_tree):
    repo, root = repo_tree
    lines = "".join(f"l{i}\n" for i in range(1, 260))
    (root / "src" / "big.py").write_text(lines, encoding="utf-8")
    resp = client.get(
        f"/api/repos/{repo.repo_id}/file",
        params={"path": "src/big.py", "start_line": 1, "end_line": 259},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["start_line"] == 1
    assert data["end_line"] == 200
    assert data["total_lines"] == 259
    assert data["truncated"] is True
    assert "200" in data["truncation_hint"]
    assert data["content"].splitlines()[0] == "l1"
    assert data["content"].splitlines()[-1] == "l200"


def test_read_file_rejects_traversal_and_sensitive(client, repo_tree):
    repo, root = repo_tree
    outside = root.parent / "outside.txt"
    outside.write_text("nope", encoding="utf-8")
    for path, code in [
        ("../outside.txt", "PATH_OUT_OF_BOUNDS"),
        ("/etc/passwd", "PATH_OUT_OF_BOUNDS"),
        (".env", "SENSITIVE_FILE_BLOCKED"),
        ("secrets/prod.pem", "SENSITIVE_FILE_BLOCKED"),
    ]:
        resp = client.get(f"/api/repos/{repo.repo_id}/file", params={"path": path})
        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == code


def test_read_file_missing_returns_404(client, repo_tree):
    repo, _ = repo_tree
    resp = client.get(f"/api/repos/{repo.repo_id}/file", params={"path": "src/nope.py"})
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "FILE_NOT_FOUND"


def test_search_finds_keyword_and_ignores_noise(client, repo_tree):
    repo, root = repo_tree
    # put keyword in noise dir too - must not appear
    (root / "node_modules" / "pkg.js").write_text("needle here\n", encoding="utf-8")
    (root / "src" / "main.py").write_text("def needle():\n    return 1\n", encoding="utf-8")
    resp = client.get(f"/api/repos/{repo.repo_id}/search", params={"q": "needle"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["repo_id"] == repo.repo_id
    assert data["query"] == "needle"
    paths = [m["path"] for m in data["matches"]]
    assert "src/main.py" in paths
    assert all(not p.startswith("node_modules/") for p in paths)
    assert all(not p.startswith(".git/") for p in paths)
    match = next(m for m in data["matches"] if m["path"] == "src/main.py")
    assert match["line"] == 1
    assert "needle" in match["snippet"]


def test_search_blocks_traversal_and_sensitive_paths_are_not_returned(client, repo_tree):
    repo, root = repo_tree
    # sensitive file contains keyword but must never be returned / accessed
    (root / ".env").write_text("needle=secret\n", encoding="utf-8")
    resp = client.get(f"/api/repos/{repo.repo_id}/search", params={"q": "needle"})
    assert resp.status_code == 200
    paths = [m["path"] for m in resp.json()["matches"]]
    assert ".env" not in paths
    # explicit traversal attempt as query-like path misuse isn't a param here; search uses q only.
    # but ensure searching doesn't crash and no sensitive leak
    assert all("secret" not in m.get("snippet", "").lower() or m["path"] != ".env" for m in resp.json()["matches"])


def test_tree_blocks_unknown_repo(client):
    resp = client.get("/api/repos/nope/tree")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "REPO_NOT_FOUND"
