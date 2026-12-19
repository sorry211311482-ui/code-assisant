"""Exercise the F05 router in isolation against real, read-only mounted trees."""

import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from backend.app.routers import architecture
from backend.app.services.repo_registry import RepoRegistry
from contracts.validate import load, validate

SCHEMA = load(ROOT / "contracts/schemas/ArchitectureMap.schema.json")


def write(root, files):
    for path, source in files.items():
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(source, encoding="utf-8")


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "example"
    root.mkdir()
    registry = RepoRegistry(tmp_path / "mounts.db")
    repo = registry.mount(name="example", root_path=root, role="reference")
    app = FastAPI()
    app.include_router(architecture.router)
    app.dependency_overrides[architecture.get_repo_registry] = lambda: registry
    with TestClient(app) as client:
        yield root, client, f"/api/repos/{repo.repo_id}/architecture-map"


def analyze(project, **options):
    root, client, url = project
    response = client.post(url, json=options) if options else client.post(url)
    assert response.status_code == 200, response.text
    data = response.json()
    validate("ArchitectureMap", SCHEMA, data)  # Also checks node IDs and edge endpoints.
    assert data["repo_id"] == url.split("/")[3]
    assert len(data["nodes"]) <= options.get("max_nodes", 16)
    for node in data["nodes"]:
        path = root / node["file_path"]
        assert path.resolve().is_relative_to(root.resolve()) and not Path(node["file_path"]).is_absolute()
        assert 1 <= node["start_line"] <= len(path.read_text(encoding="utf-8").splitlines())
        assert node["role_summary"].strip() and node["label"].strip()
        assert "/" not in node["id"]  # Also a path parameter for learning memory.
    links = {(e["from_id"], e["to_id"]) for e in data["edges"]}
    assert len(links) == len(data["edges"]) and all(a != b for a, b in links)
    return data


def edges(data):
    labels = {node["id"]: node["label"] for node in data["nodes"]}
    return {(labels[e["from_id"]], labels[e["to_id"]], e["relation"]) for e in data["edges"]}


def test_python_package_ast_calls_aliases_and_glue(project, monkeypatch):
    root, _, _ = project
    monkeypatch.chdir(root)
    write(
        root,
        {
            "src/engine/__init__.py": "",
            "src/engine/main.py": (
                "from engine.loop import tick as step\n"
                "from pathlib import Path\n"
                "Path('should-never-run').touch()\n"
                "\nasync def run():\n    return await step()\n"
            ),
            "src/engine/loop.py": (
                "from . import worker as task\n\n"
                "async def tick():\n    return task.run_one() + task.run_one()\n"
            ),
            "src/engine/worker.py": (
                "# def misleading(): pass\n"
                "def run_one():\n    return normalize(42)\n\n"
                "def normalize(x):\n    return x\n"
            ),
            "tests/helpers.py": "def helper(): pass\n",
            "src/test_runner.py": "def test_run(): pass\n",
            "setup.py": "def build(): pass\n",
            "pyproject.toml": "[tool.ruff]\n",
            ".venv/other.py": "def vendored(): pass\n",
        },
    )
    data = analyze(project)
    assert data["hidden_glue_count"] == 5
    assert all(n["is_core"] and n["mastery"] == "unread" for n in data["nodes"])
    assert {(n["label"], n["file_path"], n["start_line"]) for n in data["nodes"]} == {
        ("run", "src/engine/main.py", 5),
        ("tick", "src/engine/loop.py", 3),
        ("run_one", "src/engine/worker.py", 2),
        ("normalize", "src/engine/worker.py", 5),
    }
    assert edges(data) == {
        ("run", "tick", "calls"),
        ("tick", "run_one", "calls"),
        ("run_one", "normalize", "calls"),
    }
    assert not (root / "should-never-run").exists()
    assert analyze(project) == data


def test_typescript_tsx_chain_reexports_type_only_and_glue_switch(project):
    root, _, _ = project
    write(
        root,
        {
            "src/main.tsx": (
                'import {\n  execute as start,\n} from "./engine";\n'
                'import type { Result } from "./types";\n'
                '/* import { ghost } from "./unused"; */\n'
                "export default function App() { return <div>{start()}</div> }\n"
            ),
            "src/engine/index.ts": 'export { run as execute } from "./loop";\n',
            "src/engine/loop.ts": (
                'import * as jobs from "../worker.js";\n'
                "export const run = async () => { return jobs.perform(); };\n"
            ),
            "src/worker.ts": ("// function ghost() {}\nexport function perform(): number { return 1; }\n"),
            "src/unused.ts": 'export function ghost() { return "perform()"; }\n',
            "src/types.ts": "export interface Result { value: number }\n",
            "src/forward.ts": 'export type { Result } from "./types";\n',
            "src/app.d.ts": "declare function parse(): void;\n",
            "src/worker.spec.ts": "function checkWorker() {}\n",
            "src/App.test.tsx": "function checkApp() {}\n",
            "vite.config.ts": "export default defineConfig({});\n",
            "tsconfig.app.json": "{}\n",
            "prettier.config.cjs": "module.exports = {};\n",
            "node_modules/vendor/index.ts": "export function impossible() {}\n",
        },
    )
    data = analyze(project)
    assert data["hidden_glue_count"] == 9
    assert {(n["label"], n["file_path"], n["start_line"]) for n in data["nodes"]} == {
        ("App", "src/main.tsx", 6),
        ("run", "src/engine/loop.ts", 2),
        ("perform", "src/worker.ts", 2),
        ("ghost", "src/unused.ts", 1),
    }
    assert edges(data) == {("App", "run", "calls"), ("run", "perform", "calls")}
    visible = analyze(project, hide_glue=False)
    assert visible["hidden_glue_count"] == 0
    glue = {n["file_path"] for n in visible["nodes"] if not n["is_core"]}
    assert len(glue) == 9 and "src/app.d.ts" in glue and "vite.config.ts" in glue
    assert not any("node_modules" in n["file_path"] for n in visible["nodes"])


def test_import_dependencies_and_distinct_same_named_symbols(project):
    root, _, _ = project
    write(
        root,
        {
            "lib/left.py": "class Engine: pass\n",
            "lib/right.py": "class Engine: pass\n",
            "lib/app.py": "from .right import Engine as Worker\nclass Pipeline(Worker): pass\n",
            "web/main.ts": 'import go from "./go";\nexport function main() { return go(); }\n',
            "web/go.ts": "export default function launch() {}\n",
        },
    )
    data = analyze(project)
    assert len([n for n in data["nodes"] if n["label"] == "Engine"]) == 2
    paths = {n["id"]: n["file_path"] for n in data["nodes"]}
    assert {(paths[e["from_id"]], paths[e["to_id"]], e["relation"]) for e in data["edges"]} == {
        ("lib/app.py", "lib/right.py", "imports"),
        ("web/main.ts", "web/go.ts", "calls"),
    }


@pytest.mark.parametrize("entry", ["src/z.py", "launch"])
def test_entry_hint_and_max_nodes_keep_connected_chain_and_stable_ids(project, entry):
    root, _, _ = project
    write(root, {f"f{i}.py": f"def other{i}(): pass\n" for i in range(24)})
    write(
        root,
        {
            "src/z.py": "from .b import second\ndef launch(): return second()\n",
            "src/b.py": "def second(): return third()\ndef third(): return fourth()\ndef fourth(): pass\n",
        },
    )
    assert len(analyze(project)["nodes"]) == 16
    data = analyze(project, entry_hint=entry, max_nodes=4)
    assert [n["label"] for n in data["nodes"]] == ["launch", "second", "third", "fourth"]
    assert len(data["edges"]) == 3
    path = root / "src/z.py"
    path.write_text("\n" + path.read_text())
    shifted = analyze(project, entry_hint=entry, max_nodes=4)
    assert shifted["nodes"][0]["start_line"] == 3
    assert [n["id"] for n in shifted["nodes"]] == [n["id"] for n in data["nodes"]]


def test_path_guard_and_parse_failures_are_isolated(project):
    root, client, url = project
    write(
        root,
        {
            "valid.py": "def ok(): pass\n",
            "broken.py": "def broken(:\n",
            "secrets.py": "def leaked(): pass\n",
            ".git/data.py": "def leaked(): pass\n",
            "credentials/pay.ts": "export function leaked() {}\n",
        },
    )
    outside = root.parent / "outside.py"
    outside.write_text("def leaked(): pass\n")
    (root / "escape.py").symlink_to(outside)
    (root / "cycle").symlink_to(root, target_is_directory=True)
    (root / "link.py").symlink_to(root / "secrets.py")
    assert [n["label"] for n in analyze(project, hide_glue=False)["nodes"]] == ["ok"]
    for hint, code in [
        ("../outside.py", "PATH_OUT_OF_BOUNDS"),
        (str(outside), "PATH_OUT_OF_BOUNDS"),
        ("escape.py", "PATH_OUT_OF_BOUNDS"),
        ("secrets.py", "SENSITIVE_FILE_BLOCKED"),
    ]:
        response = client.post(url, json={"entry_hint": hint})
        assert response.status_code == 403 and response.json()["error"]["code"] == code
        assert str(outside) not in response.text


@pytest.mark.parametrize(
    "payload", [{"max_nodes": 3}, {"max_nodes": 25}, {"hide_glue": "no"}, {"path": "."}]
)
def test_invalid_arguments(project, payload):
    _, client, url = project
    response = client.post(url, json=payload)
    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "INVALID_ARGUMENT" and error["trace_id"] and error["hint"]


def test_unknown_mount_unsupported_language_and_empty_package(project):
    root, client, url = project
    missing = client.post("/api/repos/missing/architecture-map", json={})
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "REPO_NOT_FOUND"
    write(root, {"main.rs": "fn main() {}\n"})
    unsupported = client.post(url)
    assert unsupported.status_code == 400
    assert "TypeScript" in unsupported.json()["error"]["hint"]
    write(root, {"__init__.py": ""})
    data = analyze(project)
    assert data["hidden_glue_count"] == 1 and data["nodes"] == [] and data["edges"] == []


def test_mastery_is_joined_by_repo_and_stable_node_id(project):
    root, client, _ = project
    write(root, {"main.py": "def main(): return helper()\ndef helper(): pass\n"})
    data = analyze(project)
    node_id = next(n["id"] for n in data["nodes"] if n["label"] == "helper")

    class Memory:
        def list_memory(self, *, registry, repo_id):
            assert registry.get(repo_id).root_path == root.resolve()
            assert repo_id == data["repo_id"]
            return {"repo_id": repo_id, "items": [{"node_id": node_id, "mastery": "confused"}]}

    client.app.dependency_overrides[architecture.get_memory_service] = Memory
    result = analyze(project)
    assert {n["label"]: n["mastery"] for n in result["nodes"]} == {
        "main": "unread",
        "helper": "confused",
    }


def test_ts_generators_and_top_level_bootstrap(project):
    root, _, _ = project
    write(
        root,
        {
            "main.ts": 'import { stream } from "./stream";\nvoid stream();\n',
            "stream.ts": "export async function* stream() { yield 1; }\n",
        },
    )
    data = analyze(project)
    assert edges(data) == {("main", "stream", "calls")}
    assert {n["label"]: n["start_line"] for n in data["nodes"]} == {"main": 2, "stream": 1}


def test_python_factory_and_decorator_bindings(project):
    root, _, _ = project
    write(
        root,
        {
            "app/main.py": (
                "from .routes import routes\n"
                "def create_app():\n    return Application(routes)\n"
                "app = create_app()\n"
            ),
            "app/routes.py": ("routes = Router()\n@routes.get('/items')\nasync def items(): return []\n"),
        },
    )
    data = analyze(project)
    assert edges(data) == {
        ("app", "create_app", "calls"),
        ("create_app", "routes", "imports"),
        ("routes", "items", "decorates"),
    }
    assert {n["label"]: n["start_line"] for n in data["nodes"]} == {
        "app": 4,
        "create_app": 2,
        "routes": 1,
        "items": 3,
    }


def test_typescript_wildcard_forwarding_and_semicolon_free_entry(project):
    root, _, _ = project
    write(
        root,
        {
            "src/main.ts": "import { run } from './lib'\nrun<number>(42)\n",
            "src/lib/index.ts": "export * from './recursive'\nexport * from './work'\n",
            "src/lib/recursive.ts": "export * from './index'\n",
            "src/lib/work.ts": "export function run<T>(x: T) { return x }\n",
        },
    )
    data = analyze(project)
    assert edges(data) == {("main", "run", "calls")}
    assert data["hidden_glue_count"] == 2


def test_typescript_entry_points_to_executable_line_after_style_import(project):
    root, _, _ = project
    write(
        root,
        {
            "main.ts": ('import "./styles.css";\nimport start from "./entry";\nstart();\n'),
            "entry.ts": "export default () => 42;\n",
        },
    )
    data = analyze(project)
    assert {n["label"]: n["start_line"] for n in data["nodes"]} == {"main": 3, "entry": 1}
    assert edges(data) == {("main", "entry", "calls")}


def test_unresolvable_references_do_not_connect_same_named_symbols(project):
    root, _, _ = project
    write(
        root,
        {
            "main.ts": 'import { run } from "./barrel";\nexport function main() { run(); }\n',
            "barrel.ts": 'export * from "./lib";\nexport * from "./other";\n',
            "lib.ts": "export function run() {}\n",
            "other.ts": "export function run() {}\n",
            "app.py": "from external import run\ndef entry(): return run()\n",
            "lib.py": "def run(): pass\n",
        },
    )
    data = analyze(project)
    assert data["edges"] == []
    assert len(data["nodes"]) == 5
