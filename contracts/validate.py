#!/usr/bin/env python3
"""Offline F01 checks. Use only the Draft 7 keywords used by these contracts."""

import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTRACTS = (
    "StepTrace", "ArchitectureMap", "MentalModelCard", "DualRepoDiff",
    "PatchProposal", "LearningMemory", "OpenUIStreamEvents",
)
KEYWORDS = {
    "$schema", "title", "description", "type", "properties", "required",
    "additionalProperties", "items", "minItems", "maxItems", "enum", "const",
    "minimum", "pattern", "format", "oneOf",
}
JSON_TYPES = {
    dict: "object", list: "array", str: "string", int: "integer",
    float: "number", bool: "boolean", type(None): "null",
}
DATE_TIME = re.compile(r"\d{4}-\d\d-\d\d[Tt]\d\d:\d\d:\d\d(?:\.\d+)?(?:[Zz]|[+-]\d\d:[0-5]\d)")


class InvalidFixture(ValueError):
    """Only a data validation error can count as an expected rejection."""


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"重复 JSON 键 {key}")
        result[key] = value
    return result


def _reject_constant(token):
    raise ValueError(f"非法 JSON 常量 {token}")


def load(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_object, parse_constant=_reject_constant)
    except ValueError as exc:
        raise ValueError(f"{path}: {exc}") from exc


def _check_keywords(schema: dict, path: str) -> None:
    """Reject unsupported rules even in branches the current examples don't visit."""
    if not isinstance(schema, dict):
        raise ValueError(f"{path} 需要 Schema 对象")
    unknown = schema.keys() - KEYWORDS
    if unknown:
        raise ValueError(f"{path} 不支持的 Schema 关键字 {sorted(unknown)}")
    types = schema.get("type", [])
    if isinstance(types, str):
        types = [types]
    if set(types) - set(JSON_TYPES.values()):
        raise ValueError(f"{path} 未知的 Schema 类型 {types}")
    if "format" in schema and schema["format"] != "date-time":
        raise ValueError(f"{path} 只支持 date-time 格式")
    if "additionalProperties" in schema and schema["additionalProperties"] is not False:
        raise ValueError(f"{path} 只支持 additionalProperties=false 或省略")
    if "pattern" in schema:
        re.compile(schema["pattern"])
    for field, child in schema.get("properties", {}).items():
        _check_keywords(child, f"{path}.{field}")
    if "items" in schema:
        _check_keywords(schema["items"], f"{path}[]")
    for i, branch in enumerate(schema.get("oneOf", [])):
        _check_keywords(branch, f"{path}.oneOf[{i}]")


def _validate(schema: dict, value, path: str) -> None:
    if "type" in schema:
        expected = schema["type"]
        allowed = [expected] if isinstance(expected, str) else expected
        actual = JSON_TYPES[type(value)]
        if type(value) is float and value.is_integer():
            actual = "integer"
        if actual not in allowed and not (actual == "integer" and "number" in allowed):
            raise InvalidFixture(f"{path} 类型应为 {expected}，得到 {actual}")
    if "const" in schema and value != schema["const"]:
        raise InvalidFixture(f"{path} 应为 {schema['const']}")
    if "enum" in schema and value not in schema["enum"]:
        raise InvalidFixture(f"{path} 应属于 {schema['enum']}")
    if "minimum" in schema and value < schema["minimum"]:
        raise InvalidFixture(f"{path} 不得小于 {schema['minimum']}")
    if "pattern" in schema and not re.search(schema["pattern"], value):
        raise InvalidFixture(f"{path} 不符合 pattern")
    if schema.get("format") == "date-time":
        if not DATE_TIME.fullmatch(value):
            raise InvalidFixture(f"{path} 需要带时区的 date-time")
        try:
            datetime.fromisoformat(value.upper())
        except ValueError as exc:
            raise InvalidFixture(f"{path} 时间格式无效") from exc
    if isinstance(value, dict):
        properties = schema.get("properties", {})
        missing = set(schema.get("required", ())) - value.keys()
        if missing:
            raise InvalidFixture(f"{path} 缺少 {sorted(missing)}")
        extra = value.keys() - properties.keys()
        if extra and schema.get("additionalProperties") is False:
            raise InvalidFixture(f"{path} 多余字段 {sorted(extra)}")
        for key, child in properties.items():
            if key in value:
                _validate(child, value[key], f"{path}.{key}")
    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            raise InvalidFixture(f"{path} 至少 {schema['minItems']} 项")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            raise InvalidFixture(f"{path} 最多 {schema['maxItems']} 项")
        if "items" in schema:
            for i, item in enumerate(value):
                _validate(schema["items"], item, f"{path}[{i}]")
    if "oneOf" in schema:
        errors = []
        for branch in schema["oneOf"]:
            try:
                _validate(branch, value, path)
            except InvalidFixture as exc:
                errors.append(str(exc))
        if len(schema["oneOf"]) - len(errors) != 1:
            raise InvalidFixture(f"{path} 必须恰好匹配一个分支 ({' / '.join(errors)})")


def _stream(frames: list) -> None:
    events = " ".join(frame["event"] for frame in frames)
    if not re.fullmatch(r"meta (?:tool_event )*(?:(?:openui_delta )+done|(?:openui_delta )*error)", events):
        raise InvalidFixture(f"SSE 事件顺序错误 ({events})")
    end = frames[-1]["data"]
    if frames[0]["data"]["trace_id"] != end["trace_id"]:
        raise InvalidFixture("SSE 首尾 trace_id 不一致")
    if frames[-1]["event"] == "done":
        text = "".join(frame["data"]["delta"] for frame in frames if frame["event"] == "openui_delta")
        if not re.match(r"root\s*=\s*WorkspaceResponse\(", text):
            raise InvalidFixture("SSE 拼接结果缺少 root = WorkspaceResponse(...)")
        counts = end["token_usage"]
        if counts["prompt_tokens"] + counts["completion_tokens"] != counts["total_tokens"]:
            raise InvalidFixture("SSE token_usage 合计有误")


def validate(name: str, schema: dict, value) -> None:
    """Check the schema, then the references and ordering across fields."""
    _validate(schema, value, name)
    if name == "StepTrace":
        lines = {entry["line"] for entry in value["code_lines"]}
        indexes = {step["index"] for step in value["steps"]}
        if len(indexes) != len(value["steps"]):
            raise InvalidFixture("steps.index 重复")
        for i, step in enumerate(value["steps"]):
            if step["line"] not in lines:
                raise InvalidFixture(f"steps[{i}].line 不在 code_lines 内")
        for i, call in enumerate(value["mocked_calls"]):
            if call["step_index"] not in indexes:
                raise InvalidFixture(f"mocked_calls[{i}].step_index 不在 steps 内")
    elif name == "ArchitectureMap":
        ids = {node["id"] for node in value["nodes"]}
        if len(ids) != len(value["nodes"]):
            raise InvalidFixture("nodes.id 重复")
        for i, edge in enumerate(value["edges"]):
            if not {edge["from_id"], edge["to_id"]} <= ids:
                raise InvalidFixture(f"edges[{i}] 的端点不存在")
    elif name == "MentalModelCard":
        ref = value["source_ref"]
        count = len(value["minimal_pseudocode"].splitlines())
        for i, mapping in enumerate(value["line_mappings"]):
            if mapping["pseudo_line"] > count or not ref["start_line"] <= mapping["source_line"] <= ref["end_line"]:
                raise InvalidFixture(f"line_mappings[{i}] 超出伪代码或源码行范围")
    elif name == "DualRepoDiff":
        if value["reference_repo_id"] == value["workspace_repo_id"]:
            raise InvalidFixture("参考仓与工作仓的 ID 必须不同")
    elif name == "OpenUIStreamEvents":
        _stream(value)


def _fields(schema: dict, fields, path: str) -> None:
    declared = {field.removesuffix("?") for field in fields}
    required = {field for field in fields if not field.endswith("?")}
    if (
        schema.get("type") != "object"
        or schema.get("additionalProperties") is not False
        or set(schema["properties"]) != declared
        or set(schema["required"]) != required
    ):
        raise ValueError(f"{path} 与 docs/spec.md 不符，预期字段 {sorted(fields)}")


def _example_fields(schema: dict, example, path: str) -> None:
    if isinstance(example, dict) and not path.endswith((".locals_snapshot", ".added", ".changed")):
        _fields(schema, example, path)
        for key, child in example.items():
            _example_fields(schema["properties"][key], child, f"{path}.{key}")
    elif isinstance(example, list) and example:
        _example_fields(schema["items"], example[0], f"{path}[]")


def _props(schema: dict, fields: dict, path: str) -> None:
    """Read the flat and nested field declarations in the OpenUI Props column."""
    _fields(schema, fields, path)
    for key, kind in fields.items():
        field = schema["properties"][key.removesuffix("?")]
        location = f"{path}.{key}"
        if kind.startswith("Array<") or kind.endswith("[]"):
            if field["type"] != "array":
                raise ValueError(f"{location} 应为数组")
            field = field["items"]
            kind = kind[6:-1] if kind.startswith("Array<") else kind[:-2]
        if kind.startswith("{"):
            nested = {}
            for part in kind[1:-1].split(","):
                name, _, annotation = part.partition(":")
                nested[name.strip()] = annotation.strip()
            _props(field, nested, location)
        elif kind.startswith('"'):
            if set(re.findall(r'"([^"]+)"', kind)) != set(field["enum"]):
                raise ValueError(f"{location} 枚举与 docs/spec.md 不符")
        elif kind and kind != field["type"] and (kind, field["type"]) != ("number", "integer"):
            raise ValueError(f"{location} 类型与 docs/spec.md 不符，应为 {kind}")


def _check_spec(schemas: dict, spec: str) -> None:
    # The spec excerpts describe shapes, not complete traces or event sequences.
    trace = re.search(r"### `StepTrace` JSON Schema[^\n]*\n.*?```json\n(.*?)\n```", spec, re.S)
    if not trace:
        raise ValueError("docs/spec.md 缺少 StepTrace JSON 示例")
    example = json.loads(trace[1])
    _validate(schemas["StepTrace"], example, "StepTrace")
    _example_fields(schemas["StepTrace"], example, "StepTrace")

    items = schemas["OpenUIStreamEvents"]["items"]
    _fields(items, ("event", "data"), "SSE")
    frames = dict(re.findall(r'`event: (\w+)`.*\n\s*`(.+?)`', spec))
    branches = {b["properties"]["event"]["const"]: b["properties"]["data"] for b in items["oneOf"]}
    if frames.keys() != branches.keys() or len(frames) != 5:
        raise ValueError("SSE 事件类型与 docs/spec.md 不符")
    for event, raw in frames.items():
        data = json.loads(raw)
        _validate(items, {"event": event, "data": data}, event)
        _example_fields(branches[event], data, event)
    code_table = spec.partition("标准错误码表")[2].partition("### REST API")[0]
    codes = set(re.findall(r"`([A-Z_]+)`", code_table))
    if codes != set(branches["error"]["properties"]["code"]["enum"]):
        raise ValueError("SSE 错误码与 docs/spec.md 不符")
    tool_section = spec.partition("## 工具与接口契约")[2].partition("## 提示词")[0]
    tools = set(re.findall(r"^### `(\w+)`\s*$", tool_section, re.M))
    if tools != set(branches["tool_event"]["properties"]["tool"]["enum"]):
        raise ValueError("SSE 工具名与 docs/spec.md 不符")

    # The other five contracts are specified as inline code in the Props table.
    for name in ("ArchitectureMap", "MentalModelCard", "DualRepoDiff", "PatchProposal", "LearningMemory"):
        component = {"PatchProposal": "PatchConfirmCard", "LearningMemory": "LearningMemoryCard"}.get(name, name)
        row = next((line for line in spec.splitlines() if line.startswith(f"| `{component}` |")), "")
        props = dict(re.findall(r"`(\w+\??): ([^`]+)`", row))
        _props(schemas[name], props, name)


def _schema(root: Path, name: str) -> dict:
    schema = load(root / "schemas" / f"{name}.schema.json")
    _check_keywords(schema, name)
    if schema.get("title") != name or schema.get("$schema") != "http://json-schema.org/draft-07/schema#":
        raise ValueError(f"{name} 的 title 或 Schema 版本不符")
    return schema


def check_all(repo_root: Path = ROOT) -> dict:
    root = repo_root / "contracts"
    schemas = {name: _schema(root, name) for name in CONTRACTS}
    _check_spec(schemas, (repo_root / "docs/spec.md").read_text(encoding="utf-8"))
    fixtures = root / "fixtures"
    valid, invalid = [], {}
    for folder, negative in ((fixtures, False), (fixtures / "invalid", True)):
        required = set(CONTRACTS)
        if not negative:
            required.update(("StepTrace.simulated", "OpenUIStreamEvents.error"))
        paths = sorted(folder.glob("*.json"))
        missing = required - {p.stem for p in paths}
        if missing:
            raise FileNotFoundError(f"{folder} 缺少样例 {sorted(missing)}")
        for path in paths:
            name = path.stem.split(".")[0]
            if name not in schemas:
                raise ValueError(f"{path} 无对应 Schema")
            value = load(path)
            if negative:
                try:
                    _validate(schemas[name], value, name)
                except InvalidFixture as exc:
                    invalid[path.stem] = str(exc)
                else:
                    raise ValueError(f"{path} 反例被 Schema 错误接受")
            else:
                try:
                    validate(name, schemas[name], value)
                except InvalidFixture as exc:
                    raise ValueError(f"{path} 正例被拒绝: {exc}") from exc
                valid.append(path.stem)
    return {"schemas": list(schemas), "valid": valid, "invalid": invalid}


def main() -> int:
    parser = argparse.ArgumentParser(description="核对 F01 规格与全部正反例，或校验一份 JSON 数据")
    parser.add_argument("contract", nargs="?", choices=CONTRACTS)
    parser.add_argument("file", nargs="?", type=Path)
    args = parser.parse_args()
    try:
        if args.contract:
            if not args.file:
                parser.error("请提供待校验 JSON 文件路径")
            validate(args.contract, _schema(ROOT / "contracts", args.contract), load(args.file))
            print(f"PASS {args.contract} {args.file}")
        else:
            report = check_all()
            print(f"PASS {len(report['schemas'])} schemas vs docs/spec.md, "
                  f"{len(report['valid'])} valid accepted, {len(report['invalid'])} invalid rejected")
    except (OSError, ValueError, KeyError, TypeError, re.error) as exc:
        print(f"FAIL {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
