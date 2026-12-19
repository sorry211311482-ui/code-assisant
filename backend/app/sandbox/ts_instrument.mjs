// Use the parser shipped in Node, never a module resolved from a mounted repo.
import acorn from "internal/deps/acorn/acorn/dist/acorn";
import Module from "node:module";

const functions = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const loops = new Set(["ForStatement", "ForInStatement", "ForOfStatement", "WhileStatement", "DoWhileStatement"]);
const forbidden = new Set([
  "process", "global", "module", "__dirname", "__filename", "eval", "Function",
  "Proxy", "WebAssembly", "Worker", "WebSocket", "XMLHttpRequest", "EventSource",
  "child_process", "fs", "net", "Deno", "Bun", "__st", "__stFrame", "__stValue",
]);

export class PolicyViolation extends Error {}

function children(node) {
  return Object.values(node).flat().filter(child => child?.type).sort((a, b) => a.start - b.start);
}

// Scan dead branches too. Dynamic require only sees the guest's mock registry.
function preflight(node, parent) {
  if (node.type === "Identifier") {
    const key = !parent.computed && (
      (parent.type === "Property" && parent.key === node && !parent.shorthand) ||
      (parent.type === "MemberExpression" && parent.property === node &&
       parent.object.name !== "globalThis" && parent.object.type !== "ThisExpression")
    );
    if (!key && forbidden.has(node.name)) throw new PolicyViolation();
  }
  if (node.type === "ImportExpression" || node.type === "MetaProperty" || node.type === "WithStatement") {
    throw new PolicyViolation();
  }
  if (node.type === "MemberExpression") {
    const key = node.computed ? node.property.value : node.property.name;
    if (["constructor", "__proto__", "prototype"].includes(key)) throw new PolicyViolation();
  }
  const specifier = node.type === "CallExpression" && node.callee.name === "require"
    ? node.arguments[0] : node.source;
  const name = specifier?.value;
  if (typeof name === "string" && (Module.isBuiltin(name) || /^(?:[./]|\w+:)/.test(name))) {
    throw new PolicyViolation();
  }
  // Missing packages can be simulated by the orchestrator. Scan the rest
  // first so they cannot mask a policy failure elsewhere in the snippet.
  let missing = typeof name === "string" && !["openai", "llm", "node-fetch"].includes(name);
  for (const child of children(node)) {
    if (preflight(child, node)) missing = true;
  }
  return missing;
}

function bindings(pattern) {
  switch (pattern.type) {
    case "Identifier": return [pattern.name];
    case "AssignmentPattern": return bindings(pattern.left);
    case "RestElement": return bindings(pattern.argument);
    case "ArrayPattern": return pattern.elements.filter(Boolean).flatMap(bindings);
    case "ObjectPattern": return pattern.properties.flatMap(p => bindings(p.value ?? p));
    case "VariableDeclaration": return pattern.declarations.flatMap(d => bindings(d.id));
    default: return [];
  }
}

function hoistVars(node, names) {
  if (functions.has(node.type) || node.type === "StaticBlock") return;
  if (node.type === "VariableDeclaration" && node.kind === "var") {
    bindings(node).forEach(name => names.add(name));
  }
  for (const child of children(node)) hoistVars(child, names);
}

function mockImport(node) {
  const load = `require(${JSON.stringify(node.source.value)})`;
  if (!node.specifiers.length) return load + ";";
  return node.specifiers.map(s => {
    const prop = s.imported && (s.imported.name ?? s.imported.value);
    return `const ${s.local.name}=${load}${prop ? "[" + JSON.stringify(prop) + "]" : ""};`;
  }).join("\n");
}

function entryCall(body, symbol) {
  if (!symbol) return "";
  const [name, method] = symbol.split(".");
  let target = name;
  let fn;
  for (const statement of body) {
    const node = statement.declaration ?? statement;
    if (node.type === "FunctionDeclaration" && node.id?.name === name && !method) fn = node;
    if (node.type === "VariableDeclaration" && !method) {
      const init = node.declarations.find(d => d.id.name === name)?.init;
      if (functions.has(init?.type)) fn = init;
    }
    if (node.type === "ClassDeclaration" && node.id?.name === name && method) {
      const member = node.body.body.find(m => m.kind === "method" && m.key.name === method);
      if (member) {
        fn = member.value;
        target = member.static ? symbol : `new ${name}().${method}`;
      }
    }
  }
  if (!fn || fn.generator) throw new SyntaxError("Invalid entry");
  const params = fn.params.map(p => p.name ?? p.left?.name ?? null);
  return `__st.start(); await ${target}(...__st.args(${JSON.stringify(params)}));`;
}

export function instrument({ snippet, language, entry_symbol }) {
  // On Node without native stripping, plain JavaScript can still run. Never
  // guess at types with regexes or rewrite the original line coordinates.
  const source = language === "typescript" && Module.stripTypeScriptTypes
    ? Module.stripTypeScriptTypes(snippet) : snippet;
  const ast = acorn.parse(source, {
    sourceType: "module", ecmaVersion: "latest", locations: true, preserveParens: true,
  });
  if (preflight(ast)) throw new SyntaxError("Unavailable dependency");

  // Instrument AST boundaries, not source lines. Each invocation owns a frame;
  // block-local bindings enter only after declaration and disappear on exit.
  let budget = 4 * 1024 * 1024;
  function scope(names) {
    const fields = "{" + [...names].slice(0, 64).join(",") + "}";
    budget -= fields.length;
    if (budget < 0) throw new RangeError("Trace instrumentation too large");
    return fields;
  }

  function hit(line, names, event = "line") {
    return `__stFrame.hit(${line},"${event}",${scope(names)});`;
  }

  function render(node, names, parent) {
    const { type, loc } = node;
    const line = loc.start.line;
    if (type === "ImportDeclaration") return mockImport(node);
    if (type.startsWith("Export")) {
      if (node.source) throw new SyntaxError("Re-export unsupported");
      return node.declaration ? render(node.declaration, names, node) : "";
    }
    if (functions.has(type)) {
      const local = new Set(node.params.flatMap(bindings));
      const name = node.id?.name ?? parent.id?.name ?? parent.key?.name ?? "<anonymous>";
      const prefix = source.slice(node.start, node.body.start);
      const begin = `const __stFrame=__st.frame(${JSON.stringify(name)});` + hit(line, local, "call");
      const body = node.expression
        ? finish(node.body, local, node.body.loc.start.line, "return")
        : render(node.body, local, node);
      return prefix + "{" + begin + body + "}";
    }
    if (type === "ReturnStatement" || type === "ThrowStatement") {
      return finish(node.argument, names, line, type === "ReturnStatement" ? "return" : "exception");
    }

    const loop = loops.has(type);
    const block = type === "BlockStatement";
    if (loop || block || type === "CatchClause") names = new Set(names);
    if (type === "Program" || (block && functions.has(parent.type))) hoistVars(node, names);
    if (type === "CatchClause" && node.param) bindings(node.param).forEach(n => names.add(n));
    if (block) {
      // A lexical declaration shadows its outer binding from block entry.
      // Don't read it in the temporal dead zone, even on an earlier line.
      for (const statement of node.body) {
        if (statement.type === "VariableDeclaration" && statement.kind !== "var") {
          bindings(statement).forEach(n => names.delete(n));
        }
        if (statement.type === "ClassDeclaration") names.delete(statement.id.name);
      }
    }

    // Preserve operators, whitespace and punctuation between child nodes.
    let text = "", offset = node.start;
    for (const child of children(node)) {
      if (child.start < offset) continue; // shorthand property key and value overlap
      text += source.slice(offset, child.start);
      let part = render(child, names, node);
      if ((loop || type === "IfStatement") && child === node.test) {
        part = `__stFrame.test((${part}),${line},${scope(names)})`;
      } else if (loop && child === node.body) {
        part = "{" + (node.test ? "" : hit(line, names)) + part + "}";
      } else if (type === "IfStatement") {
        part = "{" + part + "}";
      }
      text += part;
      offset = child.end;
    }
    text += source.slice(offset, node.end);
    if (block && functions.has(parent.type)) {
      return text.slice(1, -1) + ";" + hit(loc.end.line, names, "return");
    }
    if (block && (parent.type === "CatchClause" || parent.finalizer === node)) {
      return "{__stFrame.resume();" + text.slice(1);
    }
    if (type === "VariableDeclaration") {
      bindings(node).forEach(n => names.add(n));
      if (loops.has(parent.type) && parent.body !== node) return text;
    }
    if (type === "ExpressionStatement" || type === "VariableDeclaration" || type === "ClassDeclaration") {
      text += ";" + hit(line, names);
    }
    return text;
  }

  function finish(argument, names, line, event) {
    const expr = argument ? render(argument, names, {}) : "void 0";
    const keyword = event === "return" ? "return" : "throw";
    return `{const __stValue=(${expr});${hit(line, names, event)}${keyword} __stValue;}`;
  }

  return 'const __stFrame=__st.frame("<module>");\n' + render(ast, new Set()) +
    "\n;" + entryCall(ast.body, entry_symbol);
}
