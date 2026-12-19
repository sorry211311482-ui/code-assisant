import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { partialJSONParse } from "@openuidev/react-headless";
import { ThemeProvider } from "@openuidev/react-ui";
import { z } from "zod";

/**
 * F16 脚手架阶段最小 OpenUI 运行时自检与冒烟库
 * 完整 7 组件注册与动作总线将在 F18 实现；此处仅验证三个 OpenUI 官方包与 zod 可正常加载、解析与流式渲染。
 */

const ArchitectureNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  role_summary: z.string(),
  file_path: z.string(),
  start_line: z.number(),
  mastery: z.enum(["unread", "confused", "mastered"]),
  is_core: z.boolean(),
});

const ArchitectureEdgeSchema = z.object({
  from_id: z.string(),
  to_id: z.string(),
  relation: z.string(),
});

const SmokeArchitectureMap = defineComponent({
  name: "ArchitectureMap",
  description: "F16 smoke preview for ArchitectureMap",
  props: z.object({
    payload: z.object({
      repo_id: z.string(),
      nodes: z.array(ArchitectureNodeSchema),
      edges: z.array(ArchitectureEdgeSchema),
      hidden_glue_count: z.number(),
    }),
  }),
  component: ({ props }) => {
    const data = props.payload;
    if (!data) return null;
    const nodes = Array.isArray(data.nodes) ? data.nodes : [];
    const hiddenGlue = typeof data.hidden_glue_count === "number" ? data.hidden_glue_count : 0;
    return (
      <div className="wb-panel" style={{ padding: 12, marginTop: 10 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 8,
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13 }}>ArchitectureMap（OpenUI 冒烟渲染）</strong>
          <span className="wb-badge wb-badge--muted">
            已隐藏胶水文件: {hiddenGlue}
          </span>
        </div>
        <div style={{ display: "grid", gap: 6 }}>
          {nodes.map((node, idx) => (
            <div
              key={node?.id ?? idx}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                padding: "6px 8px",
                borderRadius: 6,
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }}>
                  {node?.label ?? "..."}{" "}
                  <span className="mono" style={{ color: "var(--text-muted)", fontSize: 11 }}>
                    {node?.file_path ?? ""}:{node?.start_line ?? 1}
                  </span>
                </div>
                <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                  {node?.role_summary ?? ""}
                </div>
              </div>
              <span
                className={`wb-badge ${
                  node?.mastery === "mastered"
                    ? "wb-badge--success"
                    : node?.mastery === "confused"
                      ? "wb-badge--warning"
                      : "wb-badge--muted"
                }`}
              >
                {node?.mastery ?? "unread"}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  },
});

const SmokeMentalModelCard = defineComponent({
  name: "MentalModelCard",
  description: "F16 smoke preview for MentalModelCard",
  props: z.object({
    payload: z.object({
      title: z.string(),
      design_motivation: z.string(),
      source_ref: z.object({
        repo_id: z.string(),
        file_path: z.string(),
        start_line: z.number(),
        end_line: z.number(),
      }),
      minimal_pseudocode: z.string(),
      line_mappings: z.array(
        z.object({
          pseudo_line: z.number(),
          source_line: z.number(),
          note: z.string(),
        })
      ),
    }),
  }),
  component: ({ props }) => {
    const data = props.payload;
    if (!data) return null;
    const pseudocode = typeof data.minimal_pseudocode === "string" ? data.minimal_pseudocode : "";
    const lineCount = pseudocode ? pseudocode.split("\n").length : 0;
    const sourceRef = data.source_ref;
    return (
      <div className="wb-panel" style={{ padding: 12, marginTop: 10 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 6,
          }}
        >
          <strong style={{ fontSize: 13 }}>{data.title ?? "MentalModelCard"}</strong>
          {sourceRef?.file_path && (
            <span className="wb-badge wb-badge--reference mono">
              {sourceRef.file_path} L{sourceRef.start_line ?? 1}-L{sourceRef.end_line ?? 1} ·{" "}
              {lineCount} lines
            </span>
          )}
        </div>
        {data.design_motivation && (
          <p style={{ margin: "0 0 8px", color: "var(--text-secondary)", fontSize: 12 }}>
            {data.design_motivation}
          </p>
        )}
        {pseudocode && (
          <pre className="wb-code-block" style={{ maxHeight: 200 }}>
            {pseudocode}
          </pre>
        )}
      </div>
    );
  },
});

const SmokeWorkspaceResponse = defineComponent({
  name: "WorkspaceResponse",
  description: "Root container for F16 OpenUI smoke rendering",
  props: z.object({
    title: z.string(),
    summary: z.string(),
    children: z.array(z.union([SmokeArchitectureMap.ref, SmokeMentalModelCard.ref])),
  }),
  component: ({ props, renderNode }) => (
    <div style={{ display: "grid", gap: 8 }}>
      <div>
        <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)" }}>
          {props.title}
        </div>
        <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>
          {props.summary}
        </div>
      </div>
      <div>{renderNode(props.children)}</div>
    </div>
  ),
});

export const f16SmokeLibrary = createLibrary({
  root: "WorkspaceResponse",
  components: [SmokeWorkspaceResponse, SmokeArchitectureMap, SmokeMentalModelCard],
});

export interface OpenUIPackageProbe {
  reactLangReady: boolean;
  reactUiReady: boolean;
  reactHeadlessReady: boolean;
  zodReady: boolean;
  registeredComponents: string[];
}

export function probeOpenUIRuntime(): OpenUIPackageProbe {
  const headlessSample = partialJSONParse('{"status":"ok"}') as { status?: string } | null;
  const zodSample = z.object({ ok: z.boolean() }).safeParse({ ok: true });
  return {
    reactLangReady: typeof f16SmokeLibrary.toJSONSchema === "function",
    reactUiReady: typeof ThemeProvider === "function",
    reactHeadlessReady: headlessSample?.status === "ok",
    zodReady: zodSample.success,
    registeredComponents: Object.keys(f16SmokeLibrary.components),
  };
}
