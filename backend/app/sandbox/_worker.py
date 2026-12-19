"""One request per isolated interpreter. Only JSON crosses the process boundary."""

import inspect
import json
import sys
from pathlib import Path

# -I omits the script directory and all user site packages. Add only the
# trusted backend package root, never the selected repository or temp cwd.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sandbox.mock_runtime import offline_modules
from sandbox.policy import POLICY_EXIT, checked_code, isolate, restricted_builtins, set_limits
from sandbox.python_tracer import PythonTracer


def _entry(namespace, symbol):
    parts = symbol.split(".")
    if any(not p.isidentifier() or p.startswith("__") for p in parts) or len(parts) > 2:
        raise SystemExit(POLICY_EXIT)
    target = namespace[parts[0]]
    if len(parts) == 2:
        if not isinstance(target, type) or target.__module__ != namespace["__name__"]:
            raise ValueError
        target = getattr(target(), parts[1])
    if not (inspect.isfunction(target) or inspect.ismethod(target)) or (
        target.__code__.co_filename != "<snippet>"
        or inspect.iscoroutinefunction(target)
        or inspect.isgeneratorfunction(target)
        or inspect.isasyncgenfunction(target)
    ):
        raise ValueError
    return target


def run(request):
    set_limits(request["timeout_sec"])
    tracer = PythonTracer(request["max_steps"])
    modules = offline_modules(tracer.record)
    code = checked_code(request["snippet"], modules)
    symbol = request["entry_symbol"]
    namespace = {
        "__name__": "__snippet__" if symbol else "__main__",
        "__builtins__": restricted_builtins(modules, tracer.print),
    }
    isolate(code)
    tracer.setup = bool(symbol)
    sys.settrace(tracer)
    try:
        exec(code, namespace)  # noqa: S102 - only preflighted code in the isolated child
        if symbol:
            target = _entry(namespace, symbol)
            args = request["input_args"]
            tracer.setup = False
            if isinstance(args, dict):
                target(**args)
            else:
                target(*args)
    finally:
        sys.settrace(None)
    if not tracer.steps:
        raise ValueError
    return {"steps": tracer.steps, "mocked_calls": tracer.mocked_calls, "truncated": tracer.truncated}


if __name__ == "__main__":
    try:
        response = run(json.load(sys.stdin))
    except MemoryError:
        raise SystemExit(POLICY_EXIT) from None
    except Exception as exc:  # noqa: BLE001 - user exception boundary
        # Do not expose values from user exceptions or interpreter paths.
        response = {"error": f"片段无法独立运行（{type(exc).__name__}），请检查依赖、入口和参数。"}
    sys.stdout.write(json.dumps(response, allow_nan=False))
