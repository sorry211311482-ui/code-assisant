"""Core API journeys. Only the model transport is scripted."""

import json
import re
import shlex
from urllib.parse import quote

import httpx

from .workbench import USAGE, check_schema, fixture

LOOP = """# outside_selection
def tick(tasks, state):
    snapshot = state.copy()
    results = []
    for task in tasks:
        if not callable(task):
            raise TypeError(task)
        results.append(task(snapshot))
    return results
"""
RUNNER = """def run(tasks):
    results = []
    for task in tasks:
        results.append(task())
    return results
"""


def architecture(api, data, expected):
    repo = api.mount(data["files"])
    url = f"/api/repos/{repo}/architecture-map"
    graph = api.client.post(url).raise_for_status().json()
    check_schema("ArchitectureMap", graph)
    nodes = graph["nodes"]
    assert graph["repo_id"] == repo and all(n["is_core"] for n in nodes)
    assert len(nodes) == len(expected["nodes"])
    assert {n["label"]: [n["file_path"], n["start_line"]] for n in nodes} == expected["nodes"]
    for n in nodes:
        line = data["files"][n["file_path"]].splitlines()[n["start_line"] - 1]
        assert n["label"] in line
    labels = {n["id"]: n["label"] for n in nodes}
    edges = [[labels[e["from_id"]], labels[e["to_id"]]] for e in graph["edges"]]
    assert all(e["relation"] == "calls" for e in graph["edges"])
    assert sorted(edges) == sorted(expected["calls"])
    assert graph["hidden_glue_count"] == len(expected["glue"])
    full = api.client.post(url, json={"hide_glue": False}).raise_for_status().json()
    assert full["hidden_glue_count"] == 0
    check_schema("ArchitectureMap", full)
    # Empty glue contributes to the hidden count but has no source line to jump to.
    visible = {path for path in expected["glue"] if data["files"][path]}
    assert {n["file_path"] for n in full["nodes"] if not n["is_core"]} == visible
    assert {n["id"] for n in full["nodes"] if n["is_core"]} == set(labels)
    for n in full["nodes"]:
        assert 1 <= n["start_line"] <= len(data["files"][n["file_path"]].splitlines())
    return {"calls": edges, "hidden": graph["hidden_glue_count"]}


def analysis(api, endpoint, body, reply, tools):
    api.replies.append(reply)
    response = api.client.post(f"/api/analysis/{endpoint}", json=body).raise_for_status()
    trace = api.trace(response.headers["X-Trace-Id"], "code_guide_v1")
    calls = trace["tool_calls"]
    assert [c["name"] for c in calls] == tools and all(c["status"] == "ok" for c in calls)
    (request,) = api.requests
    assert {t["function"]["name"] for t in request["tools"]} <= {
        "read_code_slice",
        "list_repo_structure",
        "extract_architecture_map",
        "query_learning_memory",
    }
    question = request["messages"][1]["content"]
    assert "<untrusted_repo_data>" in question and "snapshot = state.copy()" in question
    return response.json(), calls, question


def mental_model(api, data, expected):
    repo = api.mount({data["path"]: LOOP})
    card = fixture("MentalModelCard")
    source = {"repo_id": repo, "file_path": data["path"], "start_line": 2, "end_line": 8}
    card.update(
        source_ref=source,
        line_mappings=[
            {"pseudo_line": 5, "source_line": 3, "note": "共用快照"},
            {"pseudo_line": 8, "source_line": 6, "note": "检查可调用性"},
        ],
    )
    result, calls, context = analysis(
        api, "mental-model", dict(data, repo_id=repo), card, expected["tools"]
    )
    check_schema("MentalModelCard", result)
    assert "outside_selection" not in context and "return results" not in context
    assert result["source_ref"] == calls[0]["arguments"] == source
    assert "快照" in result["design_motivation"]
    lines = result["minimal_pseudocode"].splitlines()
    assert expected["min_lines"] <= len(lines) <= expected["max_lines"]
    mappings = [[m["pseudo_line"], m["source_line"]] for m in result["line_mappings"]]
    assert mappings == expected["mapping"]
    for (pseudo, actual), keyword in zip(mappings, ["snapshot", "callable"], strict=True):
        assert keyword in lines[pseudo - 1] and keyword in LOOP.splitlines()[actual - 1]
    return {"pseudo_lines": len(lines), "mappings": mappings}


def dual_diff(api, data, expected):
    ref = api.mount({data["reference_module"]: LOOP})
    ws = api.mount({data["workspace_module"]: RUNNER}, "workspace")
    endpoint = "/api/analysis/dual-diff"
    swapped = dict(data, reference_repo_id=ws, workspace_repo_id=ref)
    bad = api.client.post(endpoint, json=swapped)
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "INVALID_ARGUMENT"
    assert not api.requests
    body = dict(data, reference_repo_id=ref, workspace_repo_id=ws)
    diff = fixture("DualRepoDiff")
    diff.update(reference_repo_id=ref, workspace_repo_id=ws)
    diff["gaps"][0]["ref_evidence"] = "engine/loop.py:6 检查 callable(task)"
    diff["gaps"][1]["ref_evidence"] = "engine/loop.py:3 复制快照"
    diff["gaps"] = diff["gaps"][1::-1]
    result, calls, context = analysis(api, "dual-diff", body, diff, expected["tools"])
    check_schema("DualRepoDiff", result)
    assert "results.append(task())" in context and data["focus"] in context
    assert [c["arguments"]["repo_id"] for c in calls] == [ref, ws, ref, ws]
    assert (result["reference_repo_id"], result["workspace_repo_id"]) == (ref, ws)
    assert result["module_pair"] == {
        "ref_path": data["reference_module"],
        "workspace_path": data["workspace_module"],
    }
    gaps = result["gaps"]
    assert [g["severity"] for g in gaps] == expected["severity"]
    assert all(g["suggestion"] and g["ref_evidence"].startswith("engine/loop.py:") for g in gaps)
    assert (api.root / "reference" / data["reference_module"]).read_text() == LOOP
    assert (api.root / "workspace" / data["workspace_module"]).read_text() == RUNNER
    return {"gaps": len(gaps), "reversed_roles": bad.status_code}


def step_trace(api, data, expected):
    simulated = expected["mode"] == "simulated"
    if simulated:
        # The upstream tries to overwrite provenance. Only the server may supply it.
        reply = fixture("StepTrace.simulated")
        reply.update(mode="real", fallback_reason=None, trace_id="spoofed", steps=reply["steps"][:2])
        api.replies.append(reply)
    response = api.client.post("/api/sandbox/trace", json=data).raise_for_status()
    trace = response.json()
    check_schema("StepTrace", trace)
    steps = trace["steps"]
    assert steps and trace["mode"] == expected["mode"] and trace["language"] == data["language"]
    assert trace["code_lines"] == [
        {"line": i, "text": line}
        for i, line in enumerate(data["snippet"].splitlines(), data.get("start_line", 1))
    ]
    record = api.trace(trace["trace_id"], "step_trace_sim_v1" if simulated else None)
    calls = [(c["name"], c["status"]) for c in record["tool_calls"]]
    if simulated:
        assert calls == [(expected["runner"], "error"), ("step_trace_sim", "ok")]
        assert len(api.requests) == 1 and trace["trace_id"] != "spoofed"
        assert response.headers["X-Execution-Mode"] == "simulated"
        assert "simulated" in response.headers["X-Simulation-Notice"].lower()
        assert (
            "非真实运行" in trace["fallback_reason"] and expected["reason"] in trace["fallback_reason"]
        )
        assert [s["line"] for s in steps] == [10, 11]
    else:
        assert calls == [(expected["runner"], "ok")] and not api.requests
        assert trace["fallback_reason"] is None and "X-Simulation-Notice" not in response.headers
        assert response.headers["X-Execution-Mode"] == "sandbox"
        assert any(
            s["line"] == 2
            and "n" in s["locals_diff"]["changed"]
            and s["locals_snapshot"]["n"] == expected["n"]
            for s in steps
        )
        assert "".join(s["stdout_delta"] for s in steps) == f"{expected['n']}\n"
        (mock,) = trace["mocked_calls"]
        assert mock["kind"] == expected["mock"] and steps[mock["step_index"]]["line"] == 3
    return {"mode": trace["mode"], "count": len(steps), "fallback_reason": trace["fallback_reason"]}


def learning_memory(api, data, expected):
    repo = api.mount({"loop.py": LOOP})
    other = api.mount({"loop.py": LOOP}, "workspace")
    graph = f"/api/repos/{repo}/architecture-map"
    (node,) = api.client.post(graph).raise_for_status().json()["nodes"]
    base = f"/api/memory/{repo}"
    url = f"{base}/nodes/{node['id']}"
    saved = api.client.put(url, json=data).raise_for_status().json()
    assert saved["mastery"] == data["mastery"]
    note = {"question": expected["question"]}
    created = api.client.post(url + "/confusions", json=note).raise_for_status().json()
    updated = {"resolved": True, "answer": expected["answer"]}
    api.client.patch(f"{base}/confusions/{created['id']}", json=updated).raise_for_status()
    changes = dict(data, mastery=expected["mastery"])
    api.client.put(url, json=changes).raise_for_status()
    api.restart()
    (item,) = api.client.get(base).raise_for_status().json()["items"]
    check_schema("LearningMemory", item)
    assert item == dict(changes, repo_id=repo, node_id=node["id"], confusions=[{**created, **updated}])
    assert not api.client.get(f"/api/memory/{other}").raise_for_status().json()["items"]
    (restored,) = api.client.post(graph).raise_for_status().json()["nodes"]
    assert restored["id"] == item["node_id"] and restored["mastery"] == item["mastery"]
    return {"node": node["label"], "mastery": restored["mastery"], "resolved": True}


def ide_jump(api, data, expected):
    repo = api.mount({data["path"]: "# demo\ndef run():\n" + data["selection"]})
    path = str(api.root / "reference" / data["path"])
    for editor in expected["editors"]:
        body = dict(data, editor=editor, file_path=path)
        relative = body.pop("path")
        accepted = api.client.post("/api/ide/context", json=body).raise_for_status().json()
        assert accepted["accepted"] and accepted["relative_path"] == relative
        event = api.client.get("/api/ide/context/latest").raise_for_status().json()["event"]
        assert event["repo_id"] == repo and all(event[k] == v for k, v in body.items())
        line = str(data["line"])
        params = {"repo_id": repo, "path": relative, "line": line, "editor": editor}
        jump = api.client.get("/api/ide/jump", params=params).raise_for_status().json()
        if editor == "vscode":
            assert jump["uri"] == f"vscode://file{quote(path)}:{line}"
            assert shlex.split(jump["cli_command"]) == ["code", "-g", f"{path}:{line}"]
        else:
            assert jump["uri"] == f"pycharm://open?file={quote(path)}&line={line}"
            assert shlex.split(jump["cli_command"]) == ["charm", "--line", line, path]
    return {"editors": expected["editors"], "line": line}


def stream(api, body, chunks, finish, expected_finish, tools):
    packets = [{"choices": [{"delta": delta}]} for delta in chunks]
    packets.append({"choices": [{"delta": {}, "finish_reason": finish}], "usage": USAGE})
    wire = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in packets)
    api.replies.append(httpx.Response(200, text=wire + "data: [DONE]\n\n"))
    response = api.client.post("/api/guide/stream", json=body).raise_for_status()
    assert response.headers["content-type"].startswith("text/event-stream")
    frames = []
    for frame in response.text.removesuffix("\n\n").split("\n\n"):
        event, payload = frame.splitlines()
        assert event.startswith("event: ") and payload.startswith("data: ")
        frames.append({"event": event[7:], "data": json.loads(payload[6:])})
    check_schema("OpenUIStreamEvents", frames)
    trace = api.trace(frames[0]["data"]["trace_id"], "openui_system_v1")
    assert [c["name"] for c in trace["tool_calls"]] == tools
    assert [f["data"]["tool"] for f in frames if f["event"] == "tool_event"] == tools
    assert frames[-1]["event"] == "done" and frames[-1]["data"]["finish_reason"] == expected_finish
    assert frames[-1]["data"]["token_usage"] == trace["token_usage"]
    assert api.requests[-1]["stream"] and api.requests[-1]["stream_options"]["include_usage"]
    return [f["data"]["delta"] for f in frames if f["event"] == "openui_delta"]


def openui(api, data, expected):
    ref = api.mount({"engine/loop.py": LOOP})
    target = "app/runner.py"
    ws = api.mount({target: RUNNER}, "workspace")
    cards = {
        "ArchitectureMap": "ArchitectureMap",
        "MentalModelCard": "MentalModelCard",
        "StepExecutionPlayer": "StepTrace",
        "DualRepoDiff": "DualRepoDiff",
        "LearningMemoryCard": "LearningMemory",
    }
    lines = ['root = WorkspaceResponse("导读", "主链路", [c0,c1,c2,c3,c4])\n']
    for i, (component, name) in enumerate(cards.items()):
        payload = json.dumps(fixture(name), ensure_ascii=False)
        payload = payload.replace("repo_ref_01", ref).replace("repo_workspace_01", ws)
        lines.append(f"c{i} = {component}({payload})\n")
    script = "".join(lines)
    body = {
        "reference_repo_id": ref,
        "workspace_repo_id": ws,
        "active_file": "engine/loop.py",
        "question": data["question"],
    }
    deltas = stream(
        api,
        body,
        [{"content": script[:12]}, {"content": script[12:]}],
        "stop",
        expected["finish"][0],
        ["read_code_slice"],
    )
    assert deltas == lines and all(
        "patch" not in t["function"]["name"] for t in api.requests[0]["tools"]
    )

    args = {
        "repo_id": ws,
        "target_path": target,
        "new_content": RUNNER + "\n# checked\n",
        "rationale": "标记检查",
    }
    tool = {
        "index": 0,
        "id": "proposal",
        "type": "function",
        "function": {"name": "propose_workspace_patch", "arguments": json.dumps(args)},
    }
    patch = stream(
        api,
        {"workspace_repo_id": ws, "active_file": target, "question": data["proposal"]},
        [{"tool_calls": [tool]}],
        "tool_calls",
        expected["finish"][1],
        ["read_code_slice", "propose_workspace_patch"],
    )
    assert len(patch) == 2 and "WorkspaceResponse(" in patch[0]
    names = [re.match(r"^\w+ = (\w+)\(", line)[1] for line in deltas + patch[1:]]
    assert names == expected["components"]
    proposal = json.loads(patch[1].split("PatchConfirmCard(", 1)[1].strip()[:-1])
    check_schema("PatchProposal", proposal)
    assert proposal["repo_id"] == ws and proposal["target_path"] == target
    assert "+# checked" in proposal["unified_diff"]
    assert proposal["confirm_token"] not in json.dumps([api.traces, api.requests])
    assert (api.root / "workspace" / target).read_text() == RUNNER
    return {"components": names, "pending_confirmation": True}


CHECKS = {
    "architecture": architecture,
    "mental_model": mental_model,
    "dual_diff": dual_diff,
    "step_trace": step_trace,
    "learning_memory": learning_memory,
    "ide_jump": ide_jump,
    "openui": openui,
}
