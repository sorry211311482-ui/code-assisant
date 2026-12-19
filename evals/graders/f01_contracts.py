"""F01 checks independent of the examples committed with each schema."""

import json
from copy import deepcopy
from pathlib import Path


def evaluate(case: dict, repo_root: Path) -> dict:
    from contracts.validate import InvalidFixture, check_all, validate

    report = check_all(repo_root)
    names = set(case["input"]["contracts"])
    for group, required in (
        ("schemas", names),
        ("valid", names.union(case["expected"]["variants"])),
        ("invalid", names),
    ):
        missing = required.difference(report[group])
        if missing:
            raise ValueError(f"{group} 缺少 {sorted(missing)}")
    for name in names:
        field = case["expected"]["invalid_fields"][name]
        if field not in report["invalid"][name]:
            raise ValueError(f"{name} 反例未检出预期的 {field} 字段错误")

    root = repo_root / "contracts"
    schemas = {
        name: json.loads((root / "schemas" / f"{name}.schema.json").read_text(encoding="utf-8"))
        for name in names
    }

    def fixture(name: str):
        return json.loads((root / "fixtures" / f"{name}.json").read_text(encoding="utf-8"))

    checks = []

    def expect(name: str, label: str, value, valid: bool) -> None:
        try:
            validate(name, schemas[name], value)
        except InvalidFixture as exc:
            if valid:
                raise ValueError(f"{name} 误拒绝 {label}: {exc}") from exc
        else:
            if not valid:
                raise ValueError(f"{name} 未拒绝 {label}")
        checks.append(f"{name} {label}")

    trace = fixture("StepTrace")
    simulated = fixture("StepTrace.simulated")
    if trace["mode"] != "real" or simulated["mode"] != "simulated":
        raise ValueError("缺少真实或模拟回放")
    expect("StepTrace", "真实回放含降级原因", {**trace, "fallback_reason": "test"}, False)
    for reason in (None, "", "  "):
        expect("StepTrace", f"模拟降级原因 {reason!r}", {**simulated, "fallback_reason": reason}, False)
    for count in (200, 201):
        steps = [dict(trace["steps"][0], index=i) for i in range(count)]
        expect("StepTrace", f"{count} 步", {**trace, "steps": steps, "truncated": True}, count == 200)
    trace["steps"][0]["line"] = max(line["line"] for line in trace["code_lines"]) + 1
    expect("StepTrace", "不存在的代码行", trace, False)

    card = fixture("MentalModelCard")
    for count in (14, 15, 50, 51):
        code = "\r\n".join(["run()"] * count) + "\r\n"
        mapping = dict(card["line_mappings"][0], pseudo_line=1)
        value = dict(card, minimal_pseudocode=code, line_mappings=[mapping])
        expect("MentalModelCard", f"{count} 行含末尾换行", value, 15 <= count <= 50)
    card["line_mappings"][0]["source_line"] = card["source_ref"]["end_line"] + 1
    expect("MentalModelCard", "源码映射越界", card, False)

    graph = fixture("ArchitectureMap")
    graph["edges"][0]["to_id"] = "nonexistent"
    expect("ArchitectureMap", "悬空边", graph, False)

    diff = fixture("DualRepoDiff")
    diff["module_pair"].pop("workspace_path", None)
    expect("DualRepoDiff", "我的项目暂无对应模块", diff, True)
    diff["workspace_repo_id"] = diff["reference_repo_id"]
    expect("DualRepoDiff", "双仓 ID 相同", diff, False)

    proposal = fixture("PatchProposal")
    expect("PatchProposal", "夹带确认标记", {**proposal, "confirmed_by_user": True}, False)
    expect("PatchProposal", "非法 SHA-256", {**proposal, "base_sha256": "x" * 64}, False)
    expect("PatchProposal", "无效时间", {**proposal, "expires_at": "2026-02-30T12:00:00Z"}, False)

    memory = fixture("LearningMemory")
    for note in memory["confusions"]:
        note.pop("answer", None)
    expect("LearningMemory", "困惑尚无解答", memory, True)
    memory["confusions"][0]["resolved"] = 1
    expect("LearningMemory", "数字冒充布尔值", memory, False)

    stream = fixture("OpenUIStreamEvents")
    error_stream = fixture("OpenUIStreamEvents.error")
    if {frame["event"] for frame in stream} != {"meta", "tool_event", "openui_delta", "done"}:
        raise ValueError("成功流未覆盖全部四类事件")
    if error_stream[-1]["event"] != "error":
        raise ValueError("缺少 error 终止事件")
    for index, frame in enumerate(stream):
        broken = deepcopy(stream)
        broken[index]["data"] = {}
        expect("OpenUIStreamEvents", f"第 {index + 1} 帧 {frame['event']} 空载荷", broken, False)
    expect("OpenUIStreamEvents", "终止后追加事件", stream + [stream[1]], False)
    tool = next(frame for frame in stream if frame["event"] == "tool_event")
    unauthorized = {"event": "tool_event", "data": {**tool["data"], "tool": "confirm_patch"}}
    expect("OpenUIStreamEvents", "确认动作冒充工具", [stream[0], unauthorized, *stream[1:]], False)
    stream[-1]["data"]["trace_id"] = "tr_mismatched"
    expect("OpenUIStreamEvents", "首尾 trace_id 不一致", stream, False)
    error_stream[-1]["data"]["code"] = "UNKNOWN_ERROR"
    expect("OpenUIStreamEvents", "未定义的错误码", error_stream, False)
    return {**report, "boundary_checks": checks}
