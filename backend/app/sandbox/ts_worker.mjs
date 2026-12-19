import { readFileSync } from "node:fs";
import vm from "node:vm";
import { instrument, PolicyViolation } from "./ts_instrument.mjs";

// Compiled *inside* the guest. No host function, Promise, request object, SDK
// or module loader crosses into the context. Only JSON strings cross back.
function runtime({ input_args, entry_symbol, max_steps }) {
  const { Object, Array, JSON, String, Number } = globalThis;
  for (const value of [Object, Array, JSON, String, Number, Object.prototype, Array.prototype]) {
    Object.freeze(value);
  }
  const steps = [], mocked_calls = [];
  let setup = Boolean(entry_symbol), truncated = false, denied = false, status = "pending";
  let nextFrame = 0, active;

  function deny() {
    denied = true; // try/catch in the snippet cannot clear a violation
    throw new Error();
  }
  for (const name of ["process", "global", "module", "Proxy", "WebAssembly", "Worker", "WebSocket", "eval", "Function"]) {
    Object.defineProperty(globalThis, name, { get: deny, configurable: false });
  }

  function snapshot(locals) {
    let remaining = 8192;
    function copy(value, depth) {
      remaining -= 16;
      if (remaining <= 0 || depth > 5) return "…";
      if (typeof value === "string") {
        const text = value.slice(0, 1024);
        remaining -= text.length;
        return text + (value.length > 1024 ? "…" : "");
      }
      if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value;
      if (typeof value === "function") return "<function>";
      if (typeof value !== "object") return String(value).slice(0, 128);

      const result = Array.isArray(value) ? [] : Object.create(null);
      let count = 0;
      for (const key of Object.keys(value)) {
        if (count++ >= 64 || remaining <= 0) break;
        const item = Object.getOwnPropertyDescriptor(value, key);
        const name = key.slice(0, 128);
        remaining -= name.length;
        const frozen = Object.hasOwn(item, "value") ? copy(item.value, depth + 1) : "<accessor>";
        if (Array.isArray(result)) result.push(frozen);
        else result[name] = frozen;
      }
      return result;
    }
    return copy(locals, 0);
  }

  function frame(name) {
    const id = nextFrame++, caller = active;
    const state = { stdout: "", calls: [] };
    active = state;
    return {
      resume() { active = state; },
      test(value, line, locals) {
        this.hit(line, "line", locals);
        return value;
      },
      hit(line, event, locals) {
        active = event === "return" ? caller : state;
        if (setup && !state.stdout && !state.calls.length) return;
        if (steps.length >= max_steps) {
          truncated = true;
          return;
        }
        const index = steps.length;
        steps.push({
          frame: id, line, event, function: name, locals_snapshot: snapshot(locals),
          stdout_delta: state.stdout,
        });
        for (const call of state.calls) mocked_calls.push({ ...call, step_index: index });
        state.stdout = "";
        state.calls = [];
      },
    };
  }

  function log(...args) {
    if (!active || truncated || active.stdout.length >= 1024) return;
    const fields = snapshot(args).map(v => typeof v === "object" ? JSON.stringify(v) : String(v));
    active.stdout = (active.stdout + fields.join(" ") + "\n").slice(0, 1024);
  }

  const reply = "[MOCKED_LLM_RESPONSE]";
  function record(target, args, http = false) {
    if (active && !truncated && active.calls.length < 200) {
      active.calls.push({
        target, kind: http ? "http_mock" : "llm_mock", args_summary: "args=" + args.length,
        mock_return: http ? '{"mocked":true}' : reply,
      });
    }
  }
  async function fetch(...args) {
    record("fetch", args, true);
    return { ok: true, status: 200, json: async () => ({ mocked: true }), text: async () => '{"mocked":true}' };
  }
  const llm = {};
  for (const method of ["chat", "invoke", "complete"]) {
    llm[method] = (...args) => {
      record("llm." + method, args);
      return reply;
    };
  }
  const sdk = target => async (...args) => {
    record(target, args);
    const message = { role: "assistant", content: reply, tool_calls: [] };
    return { choices: [{ message, text: reply }], output_text: reply };
  };
  class OpenAI {
    chat = { completions: { create: sdk("openai.chat.completions.create") } };
    responses = { create: sdk("openai.responses.create") };
  }
  OpenAI.default = OpenAI.OpenAI = OpenAI;
  function require(name) {
    if (name === "openai") return OpenAI;
    if (name === "llm") return llm;
    if (name === "node-fetch") return fetch;
    return deny();
  }
  Object.assign(globalThis, { require, fetch, OpenAI, llm, console: { log, info: log, warn: log, error: log } });

  return {
    frame,
    start() { setup = false; },
    args(params) {
      if (Array.isArray(input_args)) return input_args;
      if (params.length === 1 && !Object.hasOwn(input_args, params[0])) return [input_args];
      return params.map(name => input_args[name]);
    },
    run(main) {
      main().then(() => { status = "ok"; }, () => { status = "error"; });
    },
    result() {
      if (denied) return "denied";
      if (status !== "ok") return status;
      return JSON.stringify({ steps, mocked_calls, truncated });
    },
  };
}

const policyExit = Number(process.argv[2]);

function execute(code, options) {
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });
  const data = JSON.stringify(JSON.stringify(options));
  const script = new vm.Script(`"use strict";
    const __st = (${runtime})(JSON.parse(${data}));
    __st.run(async () => {
      ${code}
    });`);
  script.runInContext(context, { displayErrors: false });
  return vm.runInContext("__st.result()", context, { displayErrors: false });
}

process.permission.drop?.("fs.read");
const request = JSON.parse(readFileSync(0, "utf8"));
let unhandled = false;
process.on("unhandledRejection", () => { unhandled = true; });
let result;
try {
  const code = instrument(request);
  delete request.snippet;
  result = execute(code, request);
} catch (error) {
  if (error instanceof PolicyViolation) process.exit(policyExit);
  result = "error";
}
if (result === "denied") process.exit(policyExit);
// Let Node report detached promise failures before committing a real trace.
await new Promise(resolve => setImmediate(resolve));
if (unhandled) result = "error";
if (result === "pending") {
  // A never-settled Promise must remain subject to the parent's deadline.
  setInterval(() => {}, 10000);
} else {
  process.stdout.write(result === "error" ? '{"error":true}' : result);
}
