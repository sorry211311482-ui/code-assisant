export type CodeLanguage = "python" | "typescript" | "generic";

export type SyntaxTokenKind =
  | "plain"
  | "keyword"
  | "type"
  | "function"
  | "string"
  | "comment"
  | "number"
  | "decorator"
  | "operator";

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

const PYTHON_KEYWORDS = new Set([
  "def",
  "class",
  "return",
  "if",
  "elif",
  "else",
  "for",
  "in",
  "while",
  "not",
  "and",
  "or",
  "is",
  "as",
  "with",
  "try",
  "except",
  "finally",
  "raise",
  "import",
  "from",
  "async",
  "await",
  "pass",
  "break",
  "continue",
  "yield",
  "lambda",
  "del",
  "global",
  "nonlocal",
  "assert",
  "match",
  "case",
  "None",
  "True",
  "False",
  "self",
  "cls",
]);

const PYTHON_BUILTINS = new Set([
  "len",
  "range",
  "copy",
  "callable",
  "list",
  "dict",
  "set",
  "tuple",
  "str",
  "int",
  "float",
  "bool",
  "print",
  "enumerate",
  "zip",
  "map",
  "filter",
  "any",
  "all",
  "min",
  "max",
  "sum",
  "isinstance",
  "super",
  "type",
  "object",
  "Exception",
  "ValueError",
  "TypeError",
  "RuntimeError",
]);

const TS_KEYWORDS = new Set([
  "export",
  "import",
  "from",
  "default",
  "interface",
  "type",
  "enum",
  "class",
  "extends",
  "implements",
  "const",
  "let",
  "var",
  "function",
  "async",
  "await",
  "return",
  "if",
  "else",
  "switch",
  "case",
  "for",
  "of",
  "in",
  "while",
  "do",
  "break",
  "continue",
  "new",
  "this",
  "super",
  "throw",
  "try",
  "catch",
  "finally",
  "private",
  "public",
  "protected",
  "readonly",
  "static",
  "abstract",
  "as",
  "typeof",
  "keyof",
  "instanceof",
  "true",
  "false",
  "null",
  "undefined",
  "void",
]);

const TS_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "unknown",
  "any",
  "never",
  "object",
  "symbol",
  "bigint",
  "Promise",
  "Record",
  "Array",
  "Map",
  "Set",
  "Partial",
  "Required",
  "Readonly",
  "Pick",
  "Omit",
  "Error",
  "Object",
]);

export function detectCodeLanguage(
  filePath?: string | null,
  languageHint?: string | null,
  sampleCode?: string | null
): CodeLanguage {
  const hint = typeof languageHint === "string" ? languageHint.trim().toLowerCase() : "";
  if (hint === "python" || hint === "py") return "python";
  if (
    hint === "typescript" ||
    hint === "ts" ||
    hint === "tsx" ||
    hint === "javascript" ||
    hint === "js" ||
    hint === "jsx"
  ) {
    return "typescript";
  }

  const path = typeof filePath === "string" ? filePath.trim().toLowerCase() : "";
  if (path.endsWith(".py") || path.endsWith(".pyi")) return "python";
  if (
    path.endsWith(".ts") ||
    path.endsWith(".tsx") ||
    path.endsWith(".js") ||
    path.endsWith(".jsx") ||
    path.endsWith(".mjs") ||
    path.endsWith(".cjs")
  ) {
    return "typescript";
  }

  if (typeof sampleCode === "string" && sampleCode.trim()) {
    if (/(^|\n)\s*(def |class |from .+ import |# )/m.test(sampleCode)) {
      return "python";
    }
    if (/(^|\n)\s*(export |import |interface |const |async function |\/\/ )/m.test(sampleCode)) {
      return "typescript";
    }
  }

  return "generic";
}

export function formatLanguageLabel(language: CodeLanguage): string {
  if (language === "python") return "Python";
  if (language === "typescript") return "TypeScript";
  return "Pseudocode";
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isPascalCaseType(word: string): boolean {
  return /^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word);
}

function pushToken(tokens: SyntaxToken[], kind: SyntaxTokenKind, text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
    return;
  }
  tokens.push({ kind, text });
}

const MULTI_CHAR_OPERATORS = [
  "===",
  "!==",
  "->",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "+=",
  "-=",
  "*=",
  "/=",
  "&&",
  "||",
  "??",
  "?.",
  "...",
];

const SINGLE_CHAR_OPERATORS = new Set([
  "=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "!",
  "&",
  "|",
  "^",
  "~",
  ":",
  "?",
]);

/**
 * 将单行源码安全分词为类型化 Token（严格保证拼接还原等于原行文本，零 HTML 注入风险）。
 */
export function tokenizeCodeLine(line: string, language: CodeLanguage): SyntaxToken[] {
  if (!line) return [];

  const tokens: SyntaxToken[] = [];
  const len = line.length;
  const isPython = language === "python" || language === "generic";
  const isTs = language === "typescript";

  let i = 0;

  while (i < len) {
    const ch = line[i];

    // 1. Line comments
    if (isPython && ch === "#") {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }
    if (isTs && ch === "/" && line[i + 1] === "/") {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }
    if (isTs && ch === "/" && line[i + 1] === "*") {
      const closeIdx = line.indexOf("*/", i + 2);
      const end = closeIdx === -1 ? len : closeIdx + 2;
      pushToken(tokens, "comment", line.slice(i, end));
      i = end;
      continue;
    }

    // 2. Python decorators (@dataclass, @staticmethod)
    if (isPython && ch === "@" && i + 1 < len && isIdentStart(line[i + 1])) {
      let end = i + 1;
      while (end < len && (isIdentPart(line[end]) || line[end] === ".")) {
        end += 1;
      }
      pushToken(tokens, "decorator", line.slice(i, end));
      i = end;
      continue;
    }

    // 3. Python prefixed strings (f"...", r'...', b"...")
    if (
      isPython &&
      (ch === "f" || ch === "r" || ch === "b" || ch === "u" || ch === "F" || ch === "R") &&
      (line[i + 1] === '"' || line[i + 1] === "'")
    ) {
      const quote = line[i + 1];
      let end = i + 2;
      while (end < len) {
        if (line[end] === "\\" && end + 1 < len) {
          end += 2;
          continue;
        }
        if (line[end] === quote) {
          end += 1;
          break;
        }
        end += 1;
      }
      pushToken(tokens, "string", line.slice(i, end));
      i = end;
      continue;
    }

    // 4. Quoted strings (including triple quotes and JS template literals)
    if (ch === '"' || ch === "'" || (isTs && ch === "`")) {
      const isTriple = isPython && ch !== "`" && line.slice(i, i + 3) === ch.repeat(3);
      const delim = isTriple ? ch.repeat(3) : ch;
      let end = i + delim.length;
      while (end < len) {
        if (!isTriple && line[end] === "\\" && end + 1 < len) {
          end += 2;
          continue;
        }
        if (line.startsWith(delim, end)) {
          end += delim.length;
          break;
        }
        end += 1;
      }
      pushToken(tokens, "string", line.slice(i, end));
      i = end;
      continue;
    }

    // 5. Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !isIdentPart(line[i - 1]))) {
      let end = i + 1;
      if (ch === "0" && (line[end] === "x" || line[end] === "X")) {
        end += 1;
        while (end < len && /[0-9a-fA-F_]/.test(line[end])) end += 1;
      } else {
        while (end < len && /[0-9_.]/.test(line[end])) end += 1;
        if ((line[end] === "e" || line[end] === "E") && end + 1 < len) {
          end += 1;
          if (line[end] === "+" || line[end] === "-") end += 1;
          while (end < len && /[0-9_]/.test(line[end])) end += 1;
        }
      }
      pushToken(tokens, "number", line.slice(i, end));
      i = end;
      continue;
    }

    // 6. Identifiers, keywords, types, function names
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < len && isIdentPart(line[end])) {
        end += 1;
      }
      const word = line.slice(i, end);
      const nextChar = line[end];

      let kind: SyntaxTokenKind = "plain";
      if (isPython && PYTHON_KEYWORDS.has(word)) {
        kind = "keyword";
      } else if (isTs && TS_KEYWORDS.has(word)) {
        kind = "keyword";
      } else if (isTs && TS_TYPES.has(word)) {
        kind = "type";
      } else if (isPascalCaseType(word)) {
        kind = "type";
      } else if (nextChar === "(") {
        kind = "function";
      } else if (isPython && PYTHON_BUILTINS.has(word)) {
        kind = "type";
      }

      pushToken(tokens, kind, word);
      i = end;
      continue;
    }

    // 7. Multi-char & single-char operators
    const multiOp = MULTI_CHAR_OPERATORS.find((op) => line.startsWith(op, i));
    if (multiOp) {
      pushToken(tokens, "operator", multiOp);
      i += multiOp.length;
      continue;
    }

    if (SINGLE_CHAR_OPERATORS.has(ch)) {
      pushToken(tokens, "operator", ch);
      i += 1;
      continue;
    }

    // 8. Whitespace & punctuation
    pushToken(tokens, "plain", ch);
    i += 1;
  }

  return tokens;
}
