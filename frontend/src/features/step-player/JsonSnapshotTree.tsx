import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatValuePreview, type VariableDiffKind } from "./stepTraceUtils";

interface JsonNodeProps {
  name: string;
  value: unknown;
  depth: number;
  diffKind?: VariableDiffKind;
  prevValue?: unknown;
  showCompare?: boolean;
}

function isExpandable(value: unknown): value is Record<string, unknown> | unknown[] {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.length > 0;
  return Object.keys(value).length > 0;
}

function JsonTreeNode({
  name,
  value,
  depth,
  diffKind,
  prevValue,
  showCompare,
}: JsonNodeProps) {
  const expandable = isExpandable(value);
  const [expanded, setExpanded] = useState(depth < 1);

  const rowClass =
    diffKind === "changed"
      ? "sp-json-row sp-json-row--changed"
      : diffKind === "added"
        ? "sp-json-row sp-json-row--added"
        : "sp-json-row";

  const entries: Array<[string, unknown]> = expandable
    ? Array.isArray(value)
      ? value.map((item, idx) => [`[${idx}]`, item])
      : Object.entries(value)
    : [];

  const summary = Array.isArray(value)
    ? `Array(${value.length})`
    : value && typeof value === "object"
      ? `{${Object.keys(value).length} keys}`
      : formatValuePreview(value);

  const hasChangedFromPrev =
    showCompare &&
    depth === 0 &&
    (diffKind === "changed" || diffKind === "added") &&
    prevValue !== undefined;

  return (
    <div className="sp-json-node">
      <div className={rowClass} data-snapshot-key={name} data-diff-kind={diffKind ?? "unchanged"}>
        {expandable ? (
          <button
            type="button"
            className="sp-json-toggle"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span className="sp-json-key">{name}</span>
          </button>
        ) : (
          <span className="sp-json-key" style={{ paddingLeft: 15 }}>
            {name}
          </span>
        )}
        <span style={{ color: "var(--text-muted)" }}>:</span>
        <span className="sp-json-val">
          {expandable && expanded ? summary : formatValuePreview(value)}
        </span>
        {hasChangedFromPrev && (
          <span className="sp-json-prev">（上步: {formatValuePreview(prevValue, 60)}）</span>
        )}
      </div>

      {expandable && expanded && (
        <div className="sp-json-children">
          {entries.map(([childKey, childVal]) => (
            <JsonTreeNode
              key={`${name}.${childKey}`}
              name={childKey}
              value={childVal}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export interface JsonSnapshotTreeProps {
  snapshot: Record<string, unknown>;
  previousSnapshot?: Record<string, unknown>;
  diffKindByName: Map<string, VariableDiffKind>;
  compareWithPrevious?: boolean;
}

export function JsonSnapshotTree({
  snapshot,
  previousSnapshot,
  diffKindByName,
  compareWithPrevious = false,
}: JsonSnapshotTreeProps) {
  const entries = Object.entries(snapshot);
  if (entries.length === 0) {
    return <span className="sp-muted">当前作用域暂无局部变量快照。</span>;
  }

  return (
    <div className="sp-json-tree">
      {entries.map(([key, val]) => (
        <JsonTreeNode
          key={key}
          name={key}
          value={val}
          depth={0}
          diffKind={diffKindByName.get(key) ?? "unchanged"}
          prevValue={previousSnapshot ? previousSnapshot[key] : undefined}
          showCompare={compareWithPrevious}
        />
      ))}
    </div>
  );
}
