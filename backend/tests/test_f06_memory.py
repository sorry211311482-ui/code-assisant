"""F06 learning memory CRUD tests."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

# Make backend package importable when tests run from repo root.
REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.errors import install_exception_handlers
from app.routers.memory import get_memory_service, router as memory_router
from app.routers.repos import get_repo_registry, router as repos_router
from app.services.memory_service import MemoryService
from app.services.repo_registry import RepoRegistry


def _load_schema() -> dict:
    schema_path = REPO_ROOT / "contracts" / "schemas" / "LearningMemory.schema.json"
    return json.loads(schema_path.read_text(encoding="utf-8"))


def _validate_against_schema(instance: dict) -> None:
    import jsonschema

    jsonschema.validate(instance=instance, schema=_load_schema())


@pytest.fixture
def registry(tmp_path):
    return RepoRegistry(tmp_path / "data" / "mounts.db")


@pytest.fixture
def memory_service(tmp_path):
    return MemoryService(tmp_path / "data" / "memory.db")


@pytest.fixture
def client(registry, memory_service):
    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(repos_router)
    app.include_router(memory_router)
    app.dependency_overrides[get_repo_registry] = lambda: registry
    app.dependency_overrides[get_memory_service] = lambda: memory_service
    with TestClient(app) as session:
        yield session


@pytest.fixture
def repo_ref(tmp_path, registry):
    root = tmp_path / "ref_repo"
    root.mkdir()
    (root / "a.py").write_text("print('hi')\n", encoding="utf-8")
    return registry.mount(name="ref", root_path=root, role="reference", language_hint="python")


def test_memory_upsert_get_and_schema(client, repo_ref):
    repo_id = repo_ref.repo_id
    payload = {
        "module_title": "tick",
        "one_liner": "先对同一份状态快照执行整批任务，再统一合并结果。",
        "upstream": ["run"],
        "downstream": ["run_one"],
        "mastery": "confused",
    }
    resp = client.put(f"/api/memory/{repo_id}/nodes/tick", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert data["repo_id"] == repo_id
    assert data["node_id"] == "tick"
    assert data["module_title"] == "tick"
    assert data["one_liner"] == payload["one_liner"]
    assert data["upstream"] == ["run"]
    assert data["downstream"] == ["run_one"]
    assert data["mastery"] == "confused"
    assert data["confusions"] == []
    _validate_against_schema(data)

    # GET list
    resp = client.get(f"/api/memory/{repo_id}")
    assert resp.status_code == 200
    body = resp.json()
    assert body["repo_id"] == repo_id
    assert isinstance(body["items"], list)
    assert len(body["items"]) == 1
    _validate_against_schema(body["items"][0])

    # filter by mastery
    resp = client.get(f"/api/memory/{repo_id}", params={"mastery": "confused"})
    assert resp.status_code == 200
    assert len(resp.json()["items"]) == 1
    resp = client.get(f"/api/memory/{repo_id}", params={"mastery": "mastered"})
    assert resp.status_code == 200
    assert resp.json()["items"] == []


def test_confusion_add_patch_and_persist_across_restart(tmp_path, registry, repo_ref):
    db_path = tmp_path / "data" / "memory.db"
    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(repos_router)
    app.include_router(memory_router)
    svc = MemoryService(db_path)
    app.dependency_overrides[get_repo_registry] = lambda: registry
    app.dependency_overrides[get_memory_service] = lambda: svc

    repo_id = repo_ref.repo_id
    with TestClient(app) as client:
        # create node
        payload = {
            "module_title": "tick",
            "one_liner": "先对同一份状态快照执行整批任务，再统一合并结果。",
            "upstream": ["run"],
            "downstream": ["run_one"],
            "mastery": "confused",
        }
        r = client.put(f"/api/memory/{repo_id}/nodes/tick", json=payload)
        assert r.status_code == 200

        # add confusion
        r = client.post(
            f"/api/memory/{repo_id}/nodes/tick/confusions",
            json={"question": "两个任务更新同一个键时，合并顺序由谁决定？", "resolved": False},
        )
        assert r.status_code == 200
        c1 = r.json()
        assert c1["question"] == "两个任务更新同一个键时，合并顺序由谁决定？"
        assert c1["resolved"] is False
        assert "id" in c1 and c1["id"]

        # add second and resolve
        r = client.post(
            f"/api/memory/{repo_id}/nodes/tick/confusions",
            json={"question": "为什么不在循环里直接提交结果？", "resolved": False},
        )
        assert r.status_code == 200
        c2 = r.json()

        r = client.patch(
            f"/api/memory/{repo_id}/confusions/{c2['id']}",
            json={"resolved": True, "answer": "这样后面的任务仍能读到本轮开始时的快照。"},
        )
        assert r.status_code == 200
        patched = r.json()
        assert patched["resolved"] is True
        assert patched["answer"] == "这样后面的任务仍能读到本轮开始时的快照。"

        # GET reflects confusions
        r = client.get(f"/api/memory/{repo_id}")
        assert r.status_code == 200
        item = r.json()["items"][0]
        _validate_against_schema(item)
        assert len(item["confusions"]) == 2
        by_id = {c["id"]: c for c in item["confusions"]}
        assert by_id[c1["id"]]["resolved"] is False
        assert by_id[c2["id"]]["resolved"] is True
        assert by_id[c2["id"]]["answer"] == "这样后面的任务仍能读到本轮开始时的快照。"

    # "restart": new service instance pointing to same db
    svc2 = MemoryService(db_path)
    app2 = FastAPI()
    install_exception_handlers(app2)
    app2.include_router(repos_router)
    app2.include_router(memory_router)
    app2.dependency_overrides[get_repo_registry] = lambda: registry
    app2.dependency_overrides[get_memory_service] = lambda: svc2
    with TestClient(app2) as client2:
        r = client2.get(f"/api/memory/{repo_id}")
        assert r.status_code == 200
        items = r.json()["items"]
        assert len(items) == 1
        item = items[0]
        _validate_against_schema(item)
        assert item["node_id"] == "tick"
        assert item["mastery"] == "confused"
        assert len(item["confusions"]) == 2


def test_memory_filters_by_repo_and_keyword(client, registry, tmp_path):
    root_a = tmp_path / "repo_a"
    root_a.mkdir()
    repo_a = registry.mount(name="a", root_path=root_a, role="reference", language_hint="python")
    root_b = tmp_path / "repo_b"
    root_b.mkdir()
    repo_b = registry.mount(name="b", root_path=root_b, role="workspace", language_hint="python")

    for node_id, mastery, one_liner in [
        ("n1", "unread", "alpha module"),
        ("n2", "mastered", "beta module"),
    ]:
        r = client.put(
            f"/api/memory/{repo_a.repo_id}/nodes/{node_id}",
            json={
                "module_title": node_id,
                "one_liner": one_liner,
                "upstream": [],
                "downstream": [],
                "mastery": mastery,
            },
        )
        assert r.status_code == 200
        _validate_against_schema(r.json())

    r = client.put(
        f"/api/memory/{repo_b.repo_id}/nodes/n1",
        json={
            "module_title": "n1",
            "one_liner": "other repo",
            "upstream": [],
            "downstream": [],
            "mastery": "confused",
        },
    )
    assert r.status_code == 200

    # repo isolation
    r = client.get(f"/api/memory/{repo_a.repo_id}")
    assert {i["node_id"] for i in r.json()["items"]} == {"n1", "n2"}
    r = client.get(f"/api/memory/{repo_b.repo_id}")
    assert {i["node_id"] for i in r.json()["items"]} == {"n1"}

    # mastery filter
    r = client.get(f"/api/memory/{repo_a.repo_id}", params={"mastery": "mastered"})
    assert [i["node_id"] for i in r.json()["items"]] == ["n2"]

    # keyword filter (q matches one_liner/module_title/node_id)
    r = client.get(f"/api/memory/{repo_a.repo_id}", params={"q": "alpha"})
    assert [i["node_id"] for i in r.json()["items"]] == ["n1"]
    r = client.get(f"/api/memory/{repo_a.repo_id}", params={"q": "n2"})
    assert [i["node_id"] for i in r.json()["items"]] == ["n2"]


def test_memory_404_for_unknown_repo(client):
    r = client.get("/api/memory/nope")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "REPO_NOT_FOUND"


def test_confusion_patch_404(client, repo_ref):
    repo_id = repo_ref.repo_id
    # create node
    client.put(
        f"/api/memory/{repo_id}/nodes/n1",
        json={"module_title": "n1", "one_liner": "x", "upstream": [], "downstream": [], "mastery": "unread"},
    )
    r = client.patch(f"/api/memory/{repo_id}/confusions/nope", json={"resolved": True})
    assert r.status_code == 404
    assert r.json()["error"]["code"] in {"NOT_FOUND", "CONFUSION_NOT_FOUND"}
