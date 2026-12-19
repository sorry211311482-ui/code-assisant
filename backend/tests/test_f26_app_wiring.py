"""F26 backend wiring & Live contract regression tests."""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend.app.main import create_app
from backend.app.routers import files, repos
from backend.app.services.repo_registry import RepoRegistry


def test_main_app_mounts_all_21_spec_routes_including_sandbox() -> None:
    app = create_app()
    paths = app.openapi()["paths"]
    routes = {
        (method.upper(), path)
        for path, ops in paths.items()
        for method in ops
        if method.lower() in {"get", "post", "put", "patch", "delete"}
    }
    expected = {
        ("GET", "/api/health"),
        ("GET", "/api/repos"),
        ("POST", "/api/repos/mount"),
        ("DELETE", "/api/repos/{repo_id}"),
        ("GET", "/api/repos/{repo_id}/tree"),
        ("GET", "/api/repos/{repo_id}/file"),
        ("GET", "/api/repos/{repo_id}/search"),
        ("POST", "/api/repos/{repo_id}/architecture-map"),
        ("POST", "/api/analysis/mental-model"),
        ("POST", "/api/analysis/dual-diff"),
        ("POST", "/api/sandbox/trace"),
        ("POST", "/api/patches/propose"),
        ("POST", "/api/patches/confirm"),
        ("GET", "/api/memory/{repo_id}"),
        ("PUT", "/api/memory/{repo_id}/nodes/{node_id}"),
        ("POST", "/api/memory/{repo_id}/nodes/{node_id}/confusions"),
        ("PATCH", "/api/memory/{repo_id}/confusions/{confusion_id}"),
        ("POST", "/api/ide/context"),
        ("GET", "/api/ide/context/latest"),
        ("GET", "/api/ide/jump"),
        ("POST", "/api/guide/stream"),
        ("GET", "/api/traces/{trace_id}"),
    }
    missing = expected - routes
    assert not missing, f"Missing routes on main app: {sorted(missing)}"


def test_cors_allows_local_vite_origins_and_exposes_custom_headers() -> None:
    app = create_app()
    client = TestClient(app)
    for origin in ("http://127.0.0.1:5173", "http://localhost:5173"):
        resp = client.options(
            "/api/sandbox/trace",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert resp.status_code in (200, 204)
        assert resp.headers.get("access-control-allow-origin") == origin

        health = client.get("/api/health", headers={"Origin": origin})
        assert health.status_code == 200
        assert health.headers.get("access-control-allow-origin") == origin
        exposed = health.headers.get("access-control-expose-headers", "")
        assert "X-Trace-Id" in exposed
        assert "X-Execution-Mode" in exposed


def test_files_router_shares_repo_registry_and_emits_kind_contract(tmp_path: Path) -> None:
    assert files.get_repo_registry is repos.get_repo_registry

    app = create_app()
    registry = RepoRegistry(tmp_path / "data" / "mounts.db")
    app.dependency_overrides[repos.get_repo_registry] = lambda: registry

    repo_root = tmp_path / "sample_repo"
    (repo_root / "pkg").mkdir(parents=True)
    (repo_root / "pkg" / "__init__.py").write_text("", encoding="utf-8")
    (repo_root / "pkg" / "core.py").write_text("x = 1\n", encoding="utf-8")
    (repo_root / "__pycache__").mkdir()
    (repo_root / "__pycache__" / "core.pyc").write_bytes(b"0")

    client = TestClient(app)
    mounted = client.post(
        "/api/repos/mount",
        json={"name": "sample", "root_path": str(repo_root), "role": "reference"},
    )
    assert mounted.status_code == 201
    repo_id = mounted.json()["repo_id"]

    tree = client.get(f"/api/repos/{repo_id}/tree")
    assert tree.status_code == 200
    body = tree.json()
    assert body["hidden_glue_count"] >= 2
    pkg_dir = next(n for n in body["nodes"] if n["name"] == "pkg")
    assert pkg_dir["kind"] == "dir"
    assert pkg_dir["type"] == "directory"
    core_file = next(n for n in pkg_dir["children"] if n["name"] == "core.py")
    assert core_file["kind"] == "file"
    assert core_file["type"] == "file"
    assert core_file["language"] == "python"


def test_repo_registry_honors_env_db_path(tmp_path: Path, monkeypatch) -> None:
    custom_db = tmp_path / "isolated" / "custom.db"
    monkeypatch.setenv("CODE_ASSISANT_DB_PATH", str(custom_db))
    reg = RepoRegistry()
    assert reg.db_path == custom_db
    assert custom_db.exists()
