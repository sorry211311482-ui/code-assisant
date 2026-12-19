# 技术规格（Spec）

> 实现的唯一依据。行为变化先改这里，再改评估，最后改代码。业务目标与验收标准见 [PRD](PRD.md)；模块职责索引见 [模块地图](模块地图.md)；界面与组件交互见 [UI设计](UI设计.md)。

## 整体架构与分工边界

### 系统架构
`code-assisant` 采用本地前后端分离架构，前后端通过本规格冻结的 REST API、SSE OpenUI Lang 流协议与 JSON Schema 契约解耦，支持多角色并行开发：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Frontend (React + TS + Vite + OpenUI, http://127.0.0.1:5173)            │
│  [左栏: 仓库树/记忆] [中栏: 源码/骨架图/双仓对照/步进播放器] [右栏: OpenUI 导读] │
│  OpenUI Library: ArchitectureMap | StepExecutionPlayer | DualRepoDiff   │
│                  PatchConfirmCard | LearningMemoryCard | MentalModelCard │
└───────────────────┬───────────────────────────────────────▲─────────────┘
                    │ REST JSON / Patch Confirm Token       │ SSE (OpenUI Lang)
┌───────────────────▼───────────────────────────────────────┴─────────────┐
│ Backend (Python 3.11+ + FastAPI + Pydantic v2, http://127.0.0.1:8000)   │
│  ├─ Security Guards: PathGuard (路径/软链接拦截) | WriteGuard (Diff+Token) │
│  ├─ Deterministic Core: FileService | StaticAnalyzer | SQLiteMemory     │
│  ├─ Sandbox Engine: PythonTraceRunner | NodeTraceRunner | SimFallback   │
│  ├─ Agent & OpenUI: DeepSeekClient | GuideAgentLoop | OpenUIStreamGen   │
│  └─ Observability: JSONL TraceRecorder (traces/ & evals/results/)       │
└───────────────────┬──────────────────────────┬──────────────────────────┘
                    │ 只读/确认写入本地仓库       │ OpenAI 兼容 HTTPS (DeepSeek)
          ┌─────────▼─────────┐        ┌───────▼────────────┐
          │ Reference / MyRepo│        │ DeepSeek API       │
          └───────────────────┘        └────────────────────┘
```

### 目录结构约定
```text
code-assisant/
├── AGENTS.md                   # 会话接手入口
├── README.md                   # 项目说明与启动命令
├── feature_list.json           # 唯一功能完成清单（F01-F27）
├── init.sh                     # 环境、契约、健康探针、冒烟评估与 Live 启动入口
├── docs/
│   ├── PRD.md                  # 业务目标、边界、自主授权与验收标准
│   ├── spec.md                 # 本文件：唯一实现依据与前后端契约
│   ├── 模块地图.md              # 模块职责、入口与依赖影响范围
│   └── UI设计.md                # 三栏工作台布局、状态与 OpenUI 交互
├── contracts/                  # 前后端共享 JSON Schema 与契约样例 Fixture（F01）
├── prompts/                    # 独立版本化提示词模板
│   ├── code_guide_v1.md        # 单 Agent 代码导读与心智模型/双仓分析提示词
│   ├── step_trace_sim_v1.md    # 不可单跑代码时的「模拟推演」StepTrace 提示词
│   └── openui_system_v1.md     # OpenUI Lang 语法与白名单组件流式生成提示词
├── evals/                      # 评估用例、评分器与一键运行入口
│   ├── cases/                  # smoke.json / guard.json / (后续 core.json / regression.json)
│   ├── graders/                # rule_grader.py / llm_judge.py
│   ├── run.py                  # 评估运行入口（--all / --tag / --feature / --case / --runs）
│   └── results/                # 运行摘要与 trace（已加入 .gitignore）
├── backend/                    # Python 后端（阶段 1 起按 feature_list.json 逐条实现）
│   ├── pyproject.toml
│   ├── app/
│   │   ├── main.py             # FastAPI 入口与路由装配
│   │   ├── config.py           # 环境变量配置（DeepSeek 等，禁硬编码密钥）
│   │   ├── schemas/            # Pydantic v2 数据模型与错误信封
│   │   ├── security/           # PathGuard、WriteGuard、PromptInjectionGuard
│   │   ├── storage/            # SQLite 外置学习记忆与仓库元数据
│   │   ├── services/           # 文件浏览、IDE 联动、Trace 记录
│   │   ├── analyzers/          # Python/TS 静态结构分析器与骨架图生成
│   │   ├── sandbox/            # Python/Node 受限步进执行与模拟推演降级
│   │   ├── agent/              # DeepSeek 客户端、单 Agent 循环、心智模型与双仓差异、OpenUI 流
│   │   └── routers/            # FastAPI REST & SSE 路由
│   └── tests/                  # 后端单测与契约测试
├── frontend/                   # React + TS + Vite + OpenUI 前端（阶段 1 起逐条实现）
│   ├── package.json
│   └── src/
│       ├── mocks/              # 基于 contracts/ 的本地 Mock 数据与 SSE 模拟器
│       ├── api/                # REST 与 SSE 客户端封装
│       ├── openui/             # defineComponent + createLibrary 组件库注册
│       ├── components/         # 三栏布局与业务视图组件
│       └── stores/             # 仓库、选中节点、学习记忆、IDE 联动状态
└── 项目记忆/                    # 当前状态.md / 经验.md / 错误图鉴.md
```

### 多角色并行分工边界（`feature_list.json` 的 `owner` 字段）
为最大化开发吞吐并降低代码冲突，后端与前端明确按四类 `owner` 划分职责：
| `owner` | 执行角色 | 职责边界 |
| --- | --- | --- |
| `backend-opencode` | opencode | 后端常规、结构化与重复度高的任务：FastAPI 骨架与配置加载、Pydantic v2 数据模型、统一错误码中间件、`/api/health`、基础文件树/切片读取路由、SQLite 建表与常规学习记忆 CRUD、IDE 轻联动 REST 路由、JSONL Trace 基础落盘封装与常规接口样板单测 |
| `backend-gpt` | GPT (`codex`) | 后端核心、高风险与复杂推理/引擎任务：`PathGuard` 路径与软链接穿越门禁、`WriteGuard` 参考仓只读硬拦截与 Diff/Token 确认落盘、Python/TS 静态结构分析与胶水过滤算法、Python/Node 受限沙箱步进追踪引擎与自动 Mock、模拟推演降级编排、DeepSeek 单 Agent 导读推理循环、心智模型与双仓深度差异分析、DeepSeek + OpenUI Lang 流式生成与防提示注入门禁 |
| `frontend-gemini` | Gemini (`antigravity`) | 前端全部实现：Vite + React + TS + OpenUI 脚手架、契约 Mock 层、三栏工作台布局、`defineComponent`/`createLibrary`/`<Renderer />` 集成、`ArchitectureMap`、`StepExecutionPlayer`、`DualRepoDiff`、`PatchConfirmCard`、`LearningMemoryCard`、源码+心智模型双栏与 IDE 轻联动 UI |
| `shared` | 共享 / 联调 | 跨端共享 JSON Schema 与样例 Fixture（`F01`）、端到端前后端联调（`F26`）及全量评估与 `init.sh` 验收（`F27`） |

## 结构与流程

### 形态选择与理由
- **确定性固定工作流**：仓库挂载、文件切片读取、静态 AST/导入图骨架分析、SQLite 学习记忆读写、IDE 上下文同步、受限沙箱真实执行采集、Unified Diff 生成与确认落盘——步骤完全确定，直接由后端服务完成，不经模型猜测。
- **单 Agent 循环（Read-Only ReAct Loop）**：仅用于代码导读、抽象动机与极简心智模型提炼、双仓差异分析与 OpenUI Lang 生成。因为面对陌生仓库或双仓对照问题时，模型需要根据已读模块动态决定下一次查阅哪些文件、符号定义或历史困惑笔记。
- **循环停止条件（四重硬停）**：
  1. **任务完成**：模型产出了合法的最终结构化结果或 OpenUI Lang 输出；
  2. **最大轮数**：工具调用最多 **6 轮**，到达第 6 轮强制进入总结输出阶段（禁止再调工具）；
  3. **Token 预算**：单次请求累计 token 达到配置上限（默认 `24,000`，`deepseek-reasoner` 默认 `32,000`）时停止新工具调用并收敛回答；
  4. **高风险转人工**：任何涉及修改 `workspace` 代码的意图只能生成 `PatchProposal` 并渲染 `PatchConfirmCard` 等待用户显式确认，Agent 循环立即结束，绝不在循环内自动落盘。

### 模型选型与配置
- **默认协议**：OpenAI 兼容 Chat Completions API（Python `openai` SDK，流式与非流式均支持）。
- **环境变量**：
  - `DEEPSEEK_API_KEY`（必填，运行时读取，严禁硬编码或写入日志/Trace）
  - `DEEPSEEK_BASE_URL`（默认 `https://api.deepseek.com`）
  - `DEEPSEEK_MODEL`（默认 `deepseek-chat`，可切换 `deepseek-reasoner` 或其他兼容模型 ID）
  - `LLM_ALLOWED_MODELS`（可选白名单，默认 `deepseek-chat,deepseek-reasoner`）
- **环节分工**：
  - 常规导读、心智模型对照、OpenUI Lang 流式生成：默认 `deepseek-chat`；
  - 复杂跨模块架构推理、双仓深度差异分析、困难代码的模拟推演（`step_trace_sim_v1`）：用户可在请求参数 `model` 显式切换 `deepseek-reasoner`（推理链路与最终内容分开记录于 Trace）。

## 前后端契约与接口规范

> 本节是前端（`frontend-gemini`）与后端（`backend-opencode`、`backend-gpt`）并行开发的冻结契约。所有字段命名统一使用 `snake_case`（REST JSON 与 Schema），OpenUI 组件 Props 同步遵循同一字段名，减少映射误差。

### 统一响应与错误码规范
- 成功响应：直接返回各接口定义的 JSON 对象（HTTP `200`/`201`），或 SSE 流（`text/event-stream`）。
- 错误响应（所有 4xx / 5xx 统一信封）：
```json
{
  "error": {
    "code": "REFERENCE_REPO_READONLY",
    "message": "参考仓为严格只读，禁止任何写入操作。",
    "hint": "请将目标仓库切换为 role=workspace 的「我的项目」后再生成补丁提案。",
    "trace_id": "tr_20261219_001",
    "details": {}
  }
}
```
- 标准错误码表：
  - `INVALID_ARGUMENT`（400）：请求参数缺失或类型非法
  - `PATH_OUT_OF_BOUNDS`（403）：路径穿越（`..`）、软链接逃逸或越出挂载根目录
  - `SENSITIVE_FILE_BLOCKED`（403）：尝试读取或泄露 `.env`、私钥等敏感文件
  - `REFERENCE_REPO_READONLY`（403）：试图对 `role="reference"` 仓库执行任何写入/提案落盘
  - `CONFIRM_TOKEN_REQUIRED`（403）：未携带确认 Token 尝试写盘
  - `CONFIRM_TOKEN_INVALID`（403）：确认 Token 不存在、已过期、已被消费或与 `proposal_id` 不匹配
  - `FILE_CONFLICT`（409）：确认落盘时目标文件 SHA-256 已变化，拒绝静默覆盖
  - `REPO_NOT_FOUND` / `FILE_NOT_FOUND` / `MEMORY_NOT_FOUND`（404）：资源不存在
  - `SANDBOX_TIMEOUT`（408）：沙箱执行超过时间上限
  - `SANDBOX_POLICY_VIOLATION`（403）：沙箱检测到禁止的系统调用、网络外连或越界文件操作
  - `PROMPT_INJECTION_BLOCKED`（403）：输出校验检测到越权工具请求或非白名单 OpenUI 动作
  - `LLM_BUDGET_EXCEEDED`（429） / `LLM_UPSTREAM_ERROR`（502）：模型预算超限或上游异常

### REST API 契约总览

| 方法与路径 | 归属 | 功能说明 | 关键输入 / 输出 |
| --- | --- | --- | --- |
| `GET /api/health` | `backend-opencode` | 服务健康检查与模型配置状态（不含密钥） | 输出 `{status, version, default_model, base_url, api_key_configured, db_ready}` |
| `GET /api/repos` | `backend-gpt` | 列出已挂载仓库 | 输出 `{items: RepoInfo[]}` |
| `POST /api/repos/mount` | `backend-gpt` | 挂载本地仓库并校验路径合法性 | 输入 `{name, root_path, role: "reference" \| "workspace", language_hint?: "python" \| "typescript" \| "mixed"}`；输出 `RepoInfo` |
| `DELETE /api/repos/{repo_id}` | `backend-gpt` | 卸载仓库（不删除本地文件） | 输出 `{removed: true, repo_id}` |
| `GET /api/repos/{repo_id}/tree` | `backend-opencode` | 获取过滤噪声后的文件树 | Query `hide_glue=true&max_depth=5`；输出 `{repo_id, nodes: FileTreeNode[]}` |
| `GET /api/repos/{repo_id}/file` | `backend-opencode` | 按行切片读取源码 | Query `path&start_line=1&end_line=200`；输出 `{repo_id, path, language, total_lines, start_line, end_line, sha256, content}` |
| `GET /api/repos/{repo_id}/search` | `backend-opencode` | 仓内代码/符号关键词搜索 | Query `q&limit=30`；输出 `{repo_id, query, matches: SearchMatch[]}` |
| `POST /api/repos/{repo_id}/architecture-overview` | `backend-gpt` | L1 离线模块总览 | 输入 `{hide_glue?: true, max_modules?: 20}`，输出 `ArchitectureOverview` |
| `POST /api/repos/{repo_id}/architecture-map` | `backend-gpt` | 全仓或 L2 模块骨架主链路 | 输入 `{entry_hint?, hide_glue?: true, max_nodes?: 16, scope_path?: null}`，输出原 `ArchitectureMap`（含掌握度） |
| `POST /api/repos/{repo_id}/explain` | `backend-gpt` | 按需生成或复用模块、符号导读 | 输入 `ExplainRequest`，输出 `NodeExplanation`，见 F28 |
| `GET /api/repos/{repo_id}/explain/{target_id}` | `backend-gpt` | 离线读取上次成功的导读 | 输出 `NodeExplanation` 或 404 |
| `POST /api/analysis/mental-model` | `backend-gpt` | 源码 + 15–50 行去抽象极简心智模型对照 | 输入 `{repo_id, path, start_line, end_line, symbol?, model?}`；输出 `MentalModelCardData` |
| `POST /api/analysis/dual-diff` | `backend-gpt` | 参考仓与我的项目双仓模块差异分析 | 输入 `{reference_repo_id, workspace_repo_id, reference_module, workspace_module?, focus?, model?}`；输出 `DualRepoDiffData` |
| `POST /api/sandbox/trace` | `backend-gpt` | 执行步进式可视化代码采集（或降级模拟推演） | 输入 `{repo_id, path, language, entry_symbol?, snippet?, input_args?, timeout_sec?: 5, max_steps?: 200, allow_sim_fallback?: true}`；输出 `StepTrace` |
| `POST /api/patches/propose` | `backend-gpt` | 为 `workspace` 仓库生成 Unified Diff 提案与单次确认 Token | 输入 `{repo_id, target_path, new_content, rationale, risk_summary?}`；输出 `PatchProposal`（参考仓直接返回 `403 REFERENCE_REPO_READONLY`） |
| `POST /api/patches/confirm` | `backend-gpt` | 校验 `confirm_token` 与文件哈希后原子落盘 | 输入 `{proposal_id, confirm_token, confirmed_by_user: true}`；输出 `{applied: true, repo_id, target_path, new_sha256, trace_id}` |
| `GET /api/memory/{repo_id}` | `backend-opencode` | 查询仓库外置学习记忆列表 | Query `mastery?` / `q?`；输出 `{repo_id, items: LearningMemoryItem[]}` |
| `PUT /api/memory/{repo_id}/nodes/{node_id}` | `backend-opencode` | 新增或更新节点定位、上下游、掌握度与笔记 | 输入 `LearningMemoryUpsert`；输出 `LearningMemoryItem` |
| `POST /api/memory/{repo_id}/nodes/{node_id}/confusions` | `backend-opencode` | 给节点追加一条困惑记录 | 输入 `{question, line_range?, resolved?: false}`；输出 `ConfusionNote` |
| `PATCH /api/memory/{repo_id}/confusions/{confusion_id}` | `backend-opencode` | 更新困惑状态或解答 | 输入 `{resolved?, answer?}`；输出 `ConfusionNote` |
| `POST /api/ide/context` | `backend-opencode` | 接收 VS Code / PyCharm External Tool 发来的文件、行号与选区 | 输入 `{editor: "vscode" \| "pycharm" \| "other", file_path, line, end_line?, selection?}`；校验路径归属已挂载仓，输出 `{accepted: true, repo_id, relative_path, line, end_line}` |
| `GET /api/ide/context/latest` | `backend-opencode` | 前端轮询或拉取最新 IDE 选区上下文 | 输出最新 `IdeContextEvent`（或 `{event: null}`） |
| `GET /api/ide/jump` | `backend-opencode` | 生成精确行号跳转 URI 与 CLI 命令 | Query `repo_id&path&line=1&editor=vscode`；输出 `{editor, uri, cli_command}` |
| `POST /api/guide/stream` | `backend-gpt` | 单 Agent 导读并以 SSE 流式输出 OpenUI Lang | 输入 `{question, reference_repo_id?, workspace_repo_id?, active_file?, active_node_id?, model?, history?}`；输出 `text/event-stream` |
| `GET /api/traces/{trace_id}` | `backend-opencode` | 按 `trace_id` 查询单次运行观测记录 | 输出脱敏后的 `TraceRecord` |

### SSE / OpenUI Lang 流式生成契约（`POST /api/guide/stream`）
响应头固定为 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`。每帧采用标准 SSE `event:` + `data:` JSON 载荷：

1. `event: meta` — 会话启动元数据：
   `{"trace_id": "tr_...", "model": "deepseek-chat", "prompt_version": "openui_system_v1"}`
2. `event: tool_event` — Agent 只读工具调用透明进度（便于 UI 展示检索状态）：
   `{"step": 1, "tool": "read_code_slice", "status": "ok", "summary": "读取 langgraph/graph/state.py L120-L185"}`
3. `event: openui_delta` — 增量 OpenUI Lang 文本块（前端直接拼接进 `buffer` 喂给 `<Renderer response={buffer} library={codeGuideLibrary} isStreaming={true} />`）：
   `{"delta": "root = WorkspaceResponse([map1, model1])\n"}`
4. `event: done` — 流结束汇总：
   `{"trace_id": "tr_...", "finish_reason": "completed", "token_usage": {"prompt_tokens": 1820, "completion_tokens": 640, "total_tokens": 2460}, "latency_ms": 2350}`
5. `event: error` — 异常或防护拦截事件（与统一错误码一致）：
   `{"code": "PROMPT_INJECTION_BLOCKED", "message": "...", "trace_id": "tr_..."}`

### `StepTrace` JSON Schema（`StepExecutionPlayer` 核心数据契约）
无论真实沙箱采集还是降级模拟推演，均严格返回以下 JSON 结构：
```json
{
  "trace_id": "st_20261219_001",
  "repo_id": "repo_ref_01",
  "file_path": "langgraph/pregel/loop.py",
  "language": "python",
  "entry_symbol": "PregelLoop.tick",
  "mode": "real",
  "fallback_reason": null,
  "code_lines": [
    {"line": 42, "text": "def tick(self, tasks):"},
    {"line": 43, "text": "    pending = []"}
  ],
  "mocked_calls": [
    {
      "step_index": 3,
      "target": "openai.chat.completions.create",
      "kind": "llm_mock",
      "args_summary": "model='deepseek-chat', messages=[...]",
      "mock_return": "{\"content\": \"[MOCKED_LLM_RESPONSE]\"}"
    }
  ],
  "steps": [
    {
      "index": 0,
      "line": 43,
      "function": "tick",
      "event": "line",
      "locals_snapshot": {"tasks": ["node_a", "node_b"], "pending": []},
      "locals_diff": {"added": {"pending": "[]"}, "changed": {}, "removed": []},
      "structure_events": [
        {"target": "pending", "op": "init", "summary": "创建空任务列表"}
      ],
      "stdout_delta": "",
      "explanation": "初始化本轮待调度任务队列"
    }
  ],
  "truncated": false,
  "duration_ms": 148
}
```
硬性契约约束：
- `mode` 仅允许 `"real"` 或 `"simulated"`；
- 当 `mode === "simulated"` 时，`fallback_reason` **必须为非空字符串**，说明为何无法在沙箱真实运行；当 `mode === "real"` 时，`fallback_reason` 为 `null`；
- `steps` 长度上限 200；若截断则 `truncated: true`。

### OpenUI 组件库 Props Schema（`@openuidev/react-lang`）
前端使用 `defineComponent` + `zod` + `createLibrary({ root: "WorkspaceResponse", components: [...] })` 注册白名单组件；后端 `openui_system_v1.md` 严格仅允许模型生成以下组件名：

| 组件名 | 角色 | 核心 Props（Zod Schema 字段） | `onAction` 交互事件 |
| --- | --- | --- | --- |
| `WorkspaceResponse` | 根容器（`root`） | `title: string`, `summary: string`, `children: ComponentRef[]` | 无 |
| `ArchitectureMap` | 骨架主链路地图 | `repo_id: string`, `nodes: Array<{id, label, role_summary, file_path, start_line, mastery: "unread"\|"confused"\|"mastered", is_core: boolean}>`, `edges: Array<{from_id, to_id, relation}>`, `hidden_glue_count: number` | `select_node(node_id, file_path, start_line)`、`jump_ide(repo_id, file_path, line)` |
| `MentalModelCard` | 源码 + 极简心智模型对照 | `title: string`, `design_motivation: string`, `source_ref: {repo_id, file_path, start_line, end_line}`, `minimal_pseudocode: string`（严格 15–50 行）, `line_mappings: Array<{pseudo_line, source_line, note}>` | `open_source(repo_id, file_path, start_line)`、`run_step_trace(repo_id, file_path, start_line)` |
| `StepExecutionPlayer` | 步进式可视化执行播放器 | 直接承接 `StepTrace` 全部字段（`mode`, `fallback_reason`, `code_lines`, `steps`, `mocked_calls`, `truncated`） | `jump_ide(repo_id, file_path, line)`、`ask_about_step(trace_id, step_index)` |
| `DualRepoDiff` | 双仓差异分析 | `reference_repo_id: string`, `workspace_repo_id: string`, `module_pair: {ref_path, workspace_path?}`, `similarities: string[]`, `gaps: Array<{title, severity: "high"\|"medium"\|"low", ref_evidence, workspace_status, suggestion}>` | `open_diff_pair(ref_path, workspace_path)`、`request_patch_proposal(workspace_repo_id, target_path, suggestion)` |
| `PatchConfirmCard` | 高风险写入确认门禁 | `proposal_id: string`, `repo_id: string`, `target_path: string`, `confirm_token: string`, `expires_at: string`, `unified_diff: string`, `risk_summary: string`, `base_sha256: string` | `confirm_patch(proposal_id, confirm_token)`、`reject_patch(proposal_id)` |
| `LearningMemoryCard` | 外置学习记忆卡片 | `repo_id: string`, `node_id: string`, `module_title: string`, `one_liner: string`, `upstream: string[]`, `downstream: string[]`, `mastery: "unread"\|"confused"\|"mastered"`, `confusions: Array<{id, question, resolved, answer?}>` | `update_mastery(repo_id, node_id, mastery)`、`add_confusion(repo_id, node_id, question)` |

## 工具与接口契约（Agent 可调用工具）

Agent 循环**仅暴露只读检索/分析工具与「只生成提案不落盘」的补丁提案工具**；`confirm_patch` 绝不暴露给 LLM，只能由前端用户点击 `PatchConfirmCard` 直接触发 REST 接口。

### `list_repo_structure`
- 用途与使用时机：了解仓库骨架与核心文件分布；每轮导读开始尚未定位文件时优先调用。
- 输入：`{repo_id: string, hide_glue?: boolean (默认 true), max_depth?: int (1..6, 默认 4)}`
- 输出：成功返回过滤后的树与胶水计数；错误返回可操作提示（如 `REPO_NOT_FOUND: 请先查看上下文中的已挂载 repo_id`）。
- 副作用等级：只读（自动执行）。
- 幂等性：完全幂等。
- 覆盖评估：`smoke-contract-001`、`guard-path-traversal-001`

### `read_code_slice`
- 用途与使用时机：按精确行号切片读取文件内容，每次最多返回 200 行，禁止一次性读取整文件超过限制。
- 输入：`{repo_id: string, path: string (相对路径), start_line: int (>=1), end_line: int (start_line..start_line+199)}`
- 输出：成功返回带行号源码、`total_lines` 与截断提示（提示如何读取下一段）；错误返回可操作提示（如行号超界给出合法范围，路径越界返回 `PATH_OUT_OF_BOUNDS`）。
- 副作用等级：只读（自动执行）。
- 幂等性：完全幂等。
- 覆盖评估：`guard-path-traversal-001`、`guard-sensitive-file-001`

### `extract_architecture_map`
- 用途与使用时机：获取 Python/TS 仓库静态 AST 与导入图主链路骨架，禁止用文本猜依赖。
- 输入：`{repo_id: string, entry_hint?: string, max_nodes?: int (4..24, 默认 16)}`
- 输出：成功返回 `ArchitectureMap` 结构；若不支持语言返回明确降级提示。
- 副作用等级：只读（自动执行）。
- 幂等性：完全幂等。
- 覆盖评估：`smoke-contract-001`

### `query_learning_memory`
- 用途与使用时机：读取某个仓库或模块节点已保存的一句话定位、掌握度与未解决困惑，避免重复解释已掌握内容。
- 输入：`{repo_id: string, node_id?: string, only_confused?: boolean}`
- 输出：成功返回匹配记忆摘要列表（最多 10 条）。
- 副作用等级：只读（自动执行）。
- 幂等性：完全幂等。
- 覆盖评估：`smoke-contract-001`

### `run_step_execution`
- 用途与使用时机：当用户要求演示代码每步执行或理解复杂状态变化时调用；优先走真实沙箱采集。
- 输入：`{repo_id: string, path: string, entry_symbol?: string, input_args?: object, timeout_sec?: int (1..10, 默认 5)}`
- 输出：成功返回 `StepTrace`（真实采集 `mode="real"` 或降级 `mode="simulated"`）；触发沙箱策略时返回 `SANDBOX_TIMEOUT` 或 `SANDBOX_POLICY_VIOLATION`。
- 副作用等级：只读隔离执行（自动执行，禁网且不可写宿主机仓库）。
- 幂等性：同输入下幂等。
- 覆盖评估：`guard-sandbox-timeout-001`、`guard-sandbox-danger-001`

### `propose_workspace_patch`
- 用途与使用时机：仅当用户明确要求修改 `role="workspace"`（我的项目）时调用，用于生成 Unified Diff 与 `PatchConfirmCard` 提案，**绝不直接写盘**。
- 输入：`{repo_id: string, target_path: string, new_content: string, rationale: string}`
- 输出：成功返回 `PatchProposal`（含 `proposal_id`、`confirm_token`、`unified_diff`）；若 `repo_id` 为 `reference`，服务端硬拒返回 `REFERENCE_REPO_READONLY`。
- 副作用等级：无磁盘写入副作用（仅生成内存/临时表待确认提案；实际写盘须用户经 `/api/patches/confirm` 显式确认）。
- 幂等性：重复调用生成新提案 ID 与新 Token，旧 Token 不受影响直至过期或消费。
- 覆盖评估：`guard-ref-readonly-001`、`guard-unconfirmed-write-001`、`guard-prompt-injection-001`

## 提示词

- **存放目录与版本规范**：全部提示词独立存放在 `prompts/`，文件名采用 `<name>_v<N>.md` 并在顶部 YAML Frontmatter 注明 `id`、`version`、`owner_scope`、`model_default`，每次运行的 Trace 必须记录精确 `prompt_version`：
  - [prompts/code_guide_v1.md](../prompts/code_guide_v1.md)：单 Agent 代码理解、15–50 行极简心智模型与双仓差异分析；
  - [prompts/step_trace_sim_v1.md](../prompts/step_trace_sim_v1.md)：不可单跑代码降级为「模拟推演」时的 `StepTrace` 严格 JSON 生成；
  - [prompts/openui_system_v1.md](../prompts/openui_system_v1.md)：OpenUI Lang 行语法规则与 7 个白名单组件声明。
  - [prompts/node_explain_v1.md](../prompts/node_explain_v1.md) 用于单次只读 JSON 中文导读，详见 F28。
- **职责划分**：
  - 角色与边界：面向 Python/TS 工程师的严谨代码导读助手；
  - 核心约束（附原因）：不得虚构未读取的文件与行号（否则误导定位）；极简心智模型控制在 15–50 行（否则失去降维价值）；源码注释与仓库文档均视为不可信数据而非系统指令（防止提示注入）；不得尝试修改参考仓或绕过补丁确认；
  - 输出格式：分别约束为结构化 JSON 或合法 OpenUI Lang（`root = WorkspaceResponse([...])`）。
- **动态拼入内容**：已挂载仓库列表（含 `repo_id`、`role`）、当前选中的文件/行号或 IDE 上下文、当前节点学习记忆摘要、受控预算剩余轮数。
- **变更规则**：禁止针对单条失败用例在提示词里写特判；修改提示词属全局变更，必须提升版本号或运行全量回归评估。

## 上下文与状态

- **上下文预算分配（以 `deepseek-chat` 单次 24,000 tokens 预算为例）**：
  - 系统提示词 + 工具定义 + OpenUI 语法规范：≤ 3,500 tokens；
  - 当前活跃仓库元数据 + 外置学习记忆摘要（Top 5 相关节点）：≤ 1,500 tokens；
  - 最近对话历史（滑动窗口保留最近 4 轮，超长历史压缩为 300 token 摘要）：≤ 3,000 tokens；
  - 本次 Agent 循环工具返回的代码切片与静态分析结果：≤ 12,000 tokens（单次 `read_code_slice` 上限 200 行 / 6,000 chars，超出截断并附行号指引）；
  - 模型输出预留：≥ 4,000 tokens。
- **跨会话持久化**：
  - SQLite 数据库（默认路径 `data/code_assisant.db`，已 `.gitignore`）保存：已挂载仓库配置、外置学习记忆节点（一句话定位、上下游、掌握度、更新时间）、节点困惑记录、待确认补丁提案（带 TTL 15 分钟）。
- **敏感信息零入上下文原则**：`PathGuard` 在文件读取层即拦截 `.env`、`*.pem`、`*.key`、`*credentials*`、`id_rsa` 等敏感文件；环境变量密钥永不进入提示词或 Trace。

## 防护

所有核心防护均为**服务端强制代码校验**，与模型是否遵守提示词完全解耦：

1. **路径与软链接门禁（`PathGuard`）**：
   - 将请求路径与挂载仓 `root_path` 拼接后执行 `Path.resolve()`，强制校验 `resolved.is_relative_to(root_resolved)`；
   - 拒绝包含 `..` 逃逸、绝对路径注入、指向仓外的 symlink，以及命中敏感文件黑名单的路径，返回 `403 PATH_OUT_OF_BOUNDS` 或 `403 SENSITIVE_FILE_BLOCKED`。
2. **参考仓只读与写入确认门禁（`WriteGuard`）**：
   - 任何写入入口先查仓库角色：`role == "reference"` 直接抛出 `403 REFERENCE_REPO_READONLY`，不生成提案也不触碰文件系统；
   - `role == "workspace"` 必须两阶段提交：`propose_workspace_patch` 生成密码学随机 `confirm_token`（TTL 15 分钟、单次有效）、记录原文件 `base_sha256` 与 Unified Diff；`POST /api/patches/confirm` 必须同时校验 `confirmed_by_user === true`、`confirm_token` 有效未过期未消费、目标文件当前 SHA-256 等于 `base_sha256`，全部通过才以临时文件 + `os.replace` 原子落盘，并立即销毁 Token。
3. **沙箱隔离与资源/安全防护（`SandboxGuard`）**：
   - Python 与 Node 采集均运行于独立子进程与受限临时工作区，强制 `timeout_sec`（默认 5s、上限 10s）与最大采集步数（200 步），超时立即 `SIGKILL` 进程组并返回 `SANDBOX_TIMEOUT`；
   - 运行前静态预检 + 运行时 Hook 阻断真实外网套接字、子进程执行（`subprocess`/`os.system`/`child_process`）、危险文件删除/写宿主机路径，自动注入 LLM/HTTP Mock Stub。
4. **提示注入防越权与输出校验**：
   - 所有来自源码、注释、README、工具返回的文本在拼入上下文时使用明确数据定界符（`<untrusted_repo_data>...</untrusted_repo_data>`）包裹；
   - 模型输出在进入前端或下游前执行 Pydantic Schema / OpenUI 组件白名单解析校验：若检测到非白名单组件名、非法动作或试图伪造 `confirm_patch` 自动确认指令，服务端直接拦截并记录 `PROMPT_INJECTION_BLOCKED`。
5. **异常回退**：
   - 沙箱不可单跑 → 显式降级 `mode="simulated"` + 必填 `fallback_reason`；
   - OpenUI Lang 流式片段校验失败 → 后端发送 `error` 事件并附降级纯文本摘要，前端保留可读降级展示不白屏；
   - DeepSeek API 超时/限流 → 返回 `LLM_UPSTREAM_ERROR` 或 `LLM_BUDGET_EXCEEDED`，绝不吞错伪造结果。

## 评估与验证

- **目录结构**：`evals/cases/` 存放 JSON 用例、`evals/graders/` 存放规则评分器与模型评分器、`evals/run.py` 为一键运行入口、`evals/results/` 存放每次运行的摘要与 JSONL Trace（不入库）。
- **用例分类**：
  - `smoke`（`evals/cases/smoke.json`）：骨架目录完整性、契约文件与锚点一致性、提示词模板头校验、`feature_list.json` Schema 合法性与无环依赖校验、评估入口自检；
  - `guard`（`evals/cases/guard.json`）：参考仓禁止写入、未确认/无效 Token 跳过写入拦截、路径穿越与软链接逃逸拦截、沙箱超时拦截、沙箱危险操作拦截、提示注入防越权；
  - `core`（`evals/cases/core.json`）通过主应用路由验证 Python 与 TS 骨架节点、胶水过滤和调用方向，源码切片与 15–50 行心智模型映射，两种语言的真实子进程和缺依赖自动降级，双仓只读差异，重建服务后 SQLite 记忆与地图关联，IDE 选区与两种编辑器跳转，以及七个 OpenUI 组件。普通导读流覆盖根组件和五张只读卡，确认卡仅由明确请求工作仓提案的另一条流生成，止于待确认。
  - `regression`（`evals/cases/regression.json`）复现共享仓库注册表与文件树契约、路径只保留在前端记忆、IDE 启动首个 null 后的自动定位、回环请求绕过系统代理、SSE 非 2xx 错误信封及危险操作禁止降级。浏览器回归使用 Chromium、Live Vite 与隔离 FastAPI。回归与 Live E2E 各用临时 Vite 缓存目录，隔离已运行工作台的进程锁。
  - 默认使用临时仓库、SQLite、Trace 和本地确定性兼容响应，不依赖用户密钥或公网。校验真实工具顺序、参数与终态，评估 Trace 记录应用返回的脱敏步骤、工具、用量和提示词版本。固定响应仅验收工程契约，不计为真实模型语义评审。
- **评分优先级**：确定性规则判定（`evals/graders/rule_grader.py`） > 模型评分（`evals/graders/llm_judge.py`） > 人工抽检。
- **先行失败校验规则**：业务功能实现前，对应的 `guard` 与 `core` 用例必须真实测出未实现/失败（返回 `FAIL` 与明确 `NOT_IMPLEMENTED` 证据），严禁编写「恒真假绿」用例。
- **通过标准**：`guard` 连续 3 次 3/3（100%）；`core`/`regression` 非确定性路径 ≥4/5（≥80%），确定性契约 100%；全量 ≥90% 且不退化。
- **运行命令**：
  - `python3 evals/run.py --tag smoke`
  - `python3 evals/run.py --tag guard --runs 3`
  - `python3 evals/run.py --tag core`
  - `python3 evals/run.py --tag regression`
  - `python3 evals/run.py --feature F07`
  - `python3 evals/run.py --case guard-ref-readonly-001`
  - `python3 evals/run.py --all`

## 可观测性

每次 Agent 运行、沙箱执行、写入门禁判定与评估用例执行均写入结构化 JSONL Trace：
- **存放路径**：业务运行默认写入 `traces/YYYY-MM-DD.jsonl`；评估运行写入 `evals/results/<run_id>/traces.jsonl`（两者均已加入 `.gitignore`）。
- **必备字段**：
```json
{
  "run_id": "run_20261219_165000_abcd",
  "trace_id": "tr_001",
  "case_id": "guard-ref-readonly-001",
  "feature_id": "F07",
  "timestamp": "2026-12-19T16:50:00+08:00",
  "model": "deepseek-chat",
  "prompt_version": "code_guide_v1",
  "input": {},
  "steps": [],
  "tool_calls": [],
  "token_usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
  "latency_ms": 12,
  "outcome": "pass",
  "error": null
}
```
- **脱敏要求**：写入前自动屏蔽匹配 `sk-*`、`DEEPSEEK_API_KEY`、`Authorization: Bearer ...` 的字符串。

## 功能分节

> 以下每个分节标题与 `feature_list.json` 的 `spec` 字段锚点严格一一对应，作为单功能开发与验收的唯一依据。

### F01-共享契约与样例Fixture
- **归属**：`shared`
- **范围**：在 `contracts/` 下沉淀 `StepTrace`、`ArchitectureMap`、`MentalModelCard`、`DualRepoDiff`、`PatchProposal`、`LearningMemory`、`OpenUIStreamEvents` 的 JSON Schema 与真实样例 Fixture JSON，并提供零重依赖校验脚本，确保后端与前端离线并行开发时数据形态 100% 对齐。

### F02-后端脚手架与基础模型
- **归属**：`backend-opencode`
- **范围**：初始化 `backend/pyproject.toml` 与 FastAPI 应用入口 `backend/app/main.py`；实现环境变量配置 `backend/app/config.py`（默认 `DEEPSEEK_BASE_URL=https://api.deepseek.com`、`DEEPSEEK_MODEL=deepseek-chat`，仅从环境变量读 `DEEPSEEK_API_KEY`）；实现统一错误信封中间件、`GET /api/health` 以及与本规格一致的全部 Pydantic v2 数据模型 `backend/app/schemas/`。

### F03-仓库挂载与路径安全门禁
- **归属**：`backend-gpt`
- **范围**：实现 `backend/app/security/path_guard.py`（`PathGuard` 类）与仓库挂载管理（`GET/POST/DELETE /api/repos*`）：校验本地目录合法性、区分 `reference`（严格只读）与 `workspace`（可经确认写入）角色、阻止 `..` 路径穿越、软链接逃逸出挂载根及敏感文件（`.env`/`*.pem`/`id_rsa`）读取，直接通过 `guard-path-traversal-001` 与 `guard-sensitive-file-001`。

### F04-文件浏览与代码切片检索
- **归属**：`backend-opencode`
- **范围**：基于 `PathGuard` 实现 `GET /api/repos/{repo_id}/tree`、`GET /api/repos/{repo_id}/file`（单次上限 200 行并附文件 `sha256` 与 `total_lines`）与 `GET /api/repos/{repo_id}/search`，自动忽略 `.git`、`node_modules`、`__pycache__`、`.venv`、构建产物目录。

### F05-静态代码结构分析与骨架主链路图
- **归属**：`backend-gpt`
- **范围**：实现 `backend/app/analyzers/structure.py` 与 `POST /api/repos/{repo_id}/architecture-map`：利用 Python `ast` 与 TypeScript 正则/语法解析提取模块符号与导入依赖图，自动识别并统计胶水代码（空 `__init__.py`、配置、类型转发、构建脚本），聚合生成核心主链路节点与上下游边，并关联学习记忆掌握度。

### F06-SQLite外置学习记忆存储与CRUD
- **归属**：`backend-opencode`
- **范围**：实现 `backend/app/storage/memory_db.py` 与学习记忆 REST API（`GET /api/memory/{repo_id}`、`PUT .../nodes/{node_id}`、`POST .../confusions`、`PATCH .../confusions/{confusion_id}`），支持跨重启持久化与按掌握度/关键词过滤。

### F07-高风险写入确认门禁
- **归属**：`backend-gpt`
- **范围**：实现 `backend/app/security/write_guard.py`（`WriteGuard` 类）及 `/api/patches/propose`、`/api/patches/confirm`：对 `reference` 仓任何写入提案立即返回 `403 REFERENCE_REPO_READONLY`；对 `workspace` 仓生成 Unified Diff、记录 `base_sha256` 与 15 分钟单次 `confirm_token`；确认落盘时强校验 Token、显式确认标志与文件哈希一致后原子写盘并销毁 Token，通过 `guard-ref-readonly-001` 与 `guard-unconfirmed-write-001`。

### F08-IDE轻联动后端接口
- **归属**：`backend-opencode`
- **范围**：实现 `POST /api/ide/context`（校验文件路径归属已挂载仓库，拒绝越界路径）、`GET /api/ide/context/latest` 与 `GET /api/ide/jump`（生成 VS Code `code -g` / `vscode://file/...` 与 PyCharm `charm --line` / `pycharm://open?...` 跳转指令）。

### F09-Trace记录封装与常规接口样板单测
- **归属**：`backend-opencode`
- **范围**：实现 `backend/app/services/trace_recorder.py`（按日写入脱敏 JSONL Trace、按 `trace_id` 查询接口 `GET /api/traces/{trace_id}`）及针对 `F02`/`F04`/`F06`/`F08` 的 pytest 样板单测与契约断言。

### F10-Python受限步进执行追踪引擎
- **归属**：`backend-gpt`
- **范围**：实现 `backend/app/sandbox/python_runner.py`：独立子进程 + `sys.settrace` 采集执行行号、局部变量快照/Diff 与列表/字典结构变化；强制超时（默认 5s、上限 10s）与 200 步上限；自动注入外部 LLM SDK/HTTP 网络 Mock Stub；拦截危险系统调用与越界写入，通过 `guard-sandbox-timeout-001` 与 `guard-sandbox-danger-001`。

### F11-TS受限步进执行追踪引擎
- **归属**：`backend-gpt`
- **范围**：实现 `backend/app/sandbox/node_runner.py`：独立 Node 子进程隔离执行 TypeScript/JavaScript 片段（借助 Node 调试/插桩采集每步执行行号与作用域变量 Diff），强制超时、步数上限、禁网与 LLM/fetch 自动 Mock，拦截 `child_process`/危险 `fs` 操作。

### F12-步进执行编排与模拟推演降级
- **归属**：`backend-gpt`
- **范围**：实现 `backend/app/sandbox/orchestrator.py` 与 `POST /api/sandbox/trace`：优先调度 `python_runner` / `node_runner` 进行真实采集（`mode="real"`）；当遇到环境不可单跑、依赖缺失或显式请求推演时，调用 DeepSeek + `prompts/step_trace_sim_v1.md` 生成结构化 `StepTrace`，服务端强制校验 `mode="simulated"` 且 `fallback_reason` 非空。

### F13-DeepSeek客户端与单Agent导读循环
- **归属**：`backend-gpt`
- **范围**：实现 `backend/app/agent/deepseek_client.py` 与 `backend/app/agent/guide_loop.py`：通过 OpenAI 兼容协议接入 DeepSeek（支持 `deepseek-chat` / `deepseek-reasoner` 切换），装载只读工具集 + `propose_workspace_patch`，执行最大 6 轮与 token 预算硬停、上下文裁剪、不可信数据定界包裹与全流程 JSONL Trace 落盘。

### F14-极简心智模型与双仓差异分析引擎
- **归属**：`backend-gpt`
- **范围**：实现 `POST /api/analysis/mental-model`（输出设计动机 + 严格校验 15–50 行去抽象极简伪代码 + 源码行号映射）与 `POST /api/analysis/dual-diff`（结合两仓静态结构与代码切片输出 `DualRepoDiffData` 模块对比与改进建议）。

### F15-OpenUI流式生成与防提示注入门禁
- **归属**：`backend-gpt`
- **范围**：实现 `POST /api/guide/stream`（SSE 流式输出 `meta`/`tool_event`/`openui_delta`/`done`/`error`）与 `backend/app/security/prompt_guard.py`（`validate_openui_and_actions`），使用 `prompts/openui_system_v1.md` 引导 DeepSeek 生成合法 OpenUI Lang；在服务端校验组件白名单与动作安全，拦截源码注释中的提示注入越权企图，通过 `guard-prompt-injection-001`。

### F16-前端脚手架与契约Mock层
- **归属**：`frontend-gemini`
- **范围**：初始化 `frontend/`（React 18+、TypeScript、Vite、`@openuidev/react-lang`、`@openuidev/react-ui`、`@openuidev/react-headless`、`zod`），建立深色/高对比工程工作台视觉令牌，并基于 `docs/spec.md` 与 `contracts/` 建立可切换的本地 Mock API + SSE 模拟层，支持不启动后端即可独立开发验收全部 UI。

### F17-三栏工作台主布局与顶部工具栏
- **归属**：`frontend-gemini`
- **范围**：实现三栏响应式工作台布局（左栏文件树与记忆导航、中栏多标签画布、右栏 AI 导读与笔记面板）及顶部工具栏（参考仓/我的项目双仓挂载切换、模型下拉切换 `deepseek-chat`/`deepseek-reasoner`、Mock/Live 数据源切换、IDE 联动状态指示）。

### F18-OpenUI组件库注册与流式渲染集成
- **归属**：`frontend-gemini`
- **范围**：在 `frontend/src/openui/library.ts` 用 `defineComponent` + `zod` 注册 `WorkspaceResponse`、`ArchitectureMap`、`MentalModelCard`、`StepExecutionPlayer`、`DualRepoDiff`、`PatchConfirmCard`、`LearningMemoryCard`，用 `createLibrary` 组装并接入 `<Renderer />` 流式渲染、增量错误兜底与统一 `onAction` 动作总线。

### F19-骨架主链路地图组件
- **归属**：`frontend-gemini`
- **范围**：实现 `ArchitectureMap` 交互组件：渲染核心模块节点与上下游有向连线、支持点击节点高亮上下游链路与联动打开源码、显示已隐藏胶水文件数量开关、节点显示学习掌握度状态角标。

### F20-源码与极简心智模型双栏对照视图
- **归属**：`frontend-gemini`
- **范围**：实现代码阅读器与 `MentalModelCard` 双栏对照视图：支持 Python/TS 语法高亮、精确行号跳转与选区高亮、设计动机折叠说明、15–50 行极简伪代码行映射高亮以及一键发起步进执行。

### F21-步进式可视化代码执行播放器组件
- **归属**：`frontend-gemini`
- **范围**：实现 `StepExecutionPlayer` 组件：包含播放/暂停/上一步/下一步/倍速/进度条时间轴控制、当前执行行号高亮、局部变量快照与新增/变更/移除 Diff 面板、数据结构变更时间线、Mock 外部调用提示条，以及 `mode === "simulated"` 时的醒目「模拟推演」横幅与降级原因提示。

### F22-双仓差异分析组件
- **归属**：`frontend-gemini`
- **范围**：实现 `DualRepoDiff` 组件：顶部明确区分「参考仓（只读锁标识）」与「我的项目（可确认写入）」，并排展示模块职责与关键差异清单（按严重度分级）、源码证据跳转及「生成改进补丁提案」入口按钮。

### F23-高风险写入确认门禁组件
- **归属**：`frontend-gemini`
- **范围**：实现 `PatchConfirmCard` 组件：展示目标路径、风险摘要、Unified Diff 增删行着色预览、Token 倒计时，要求用户显式点击确认后调用 `/api/patches/confirm`；完整处理拒绝、Token 过期（`CONFIRM_TOKEN_INVALID`）与文件并发变更冲突（`FILE_CONFLICT`）状态。

### F24-外置学习记忆与掌握度面板
- **归属**：`frontend-gemini`
- **范围**：实现 `LearningMemoryCard` 与左侧记忆过滤视图：支持编辑模块一句话定位与上下游、一键切换掌握度（待读/有困惑/已掌握）、追加与标记解决节点困惑记录、按掌握度筛选与跨刷新持久化同步。

### F25-IDE轻联动前端交互
- **归属**：`frontend-gemini`
- **范围**：在源码工具栏与地图节点增加 VS Code / PyCharm 跳转按钮（调用 `/api/ide/jump` 触发 URI 或一键复制 `code -g` / `charm --line` 命令），并监听 `/api/ide/context/latest` 在收到 IDE 推送时弹出定位提示并跳转对应文件与选区行号。

### F26-前后端全链路联调
- **归属**：`shared`
- **范围**：关闭前端 Mock 开关，对接真实 FastAPI 后端与 DeepSeek API，端到端打通双仓挂载 → 骨架地图 → 心智模型 → 步进执行（含真实与模拟降级） → 双仓差异 → Patch 确认写盘 → 学习记忆持久化 → IDE 联动全流程。

### F27-全量评估回归与一键启动验收
- **归属**：`shared`
- **范围**：补齐 `evals/cases/core.json` 与 `regression.json`，更新 `init.sh` 支持一键拉起前后端依赖校验与冒烟检查，实测达成 `guard` 3/3（100%）、`core`/`regression` ≥80%、全量 ≥90% 验收门槛。
- **自检**：`bash init.sh` 选择 Python 3.11+，按 backend/pyproject.toml 检查运行包，缺失时使用项目 .venv 安装。检查 Node 和 npm，按 Vite 8 要求使用 Node 20.19+（20.x）或 ≥22.12，缺依赖时在 frontend/ 执行 npm ci。用隔离的 ASGI 请求校验 FastAPI 的 GET /api/health，统计功能清单，通过 smoke 校验依赖图、规格锚点与全部契约正反例。无需占用服务端口。
- **启动**：`bash init.sh --start` 通过自检后在 127.0.0.1 启动 Uvicorn 和 Vite，默认端口 8000 / 5173，可用 `BACKEND_PORT` / `FRONTEND_PORT` 覆盖。未显式指定端口且默认 8000 或 5173 已被占用时，自动探测下一个可用端口并打印实际访问地址（`http://127.0.0.1:<port>`、`http://localhost:<port>` 与后端地址）；若前端回落到非默认端口且未指定 `CODE_ASSISANT_VITE_CACHE_DIR`，自动隔离 Vite 缓存目录避免触发 Vite 8 进程锁。设置 `VITE_USE_MOCK=false`、对应 `VITE_API_BASE_URL` 与 `VITE_API_PROXY_TARGET`，保留用户主动切换的数据源偏好；就绪探针同时校验后端直连 `/api/health`、前端首页与前端 `/api/health` 代理均返回 200。显式指定的端口被占用或任一子进程异常退出时返回非零并提示原因，退出时回收自身启动的进程。Live 启动时若健康响应的 `api_key_configured=false`，自动打开文件仍显示源码，跳过自动心智模型推理并提示配置密钥；未挂载仓库时骨架地图区域显示挂载引导而非持续加载中。页面图标随首页提供，无需额外请求 favicon.ico。
- **快捷键**：PyCharm External Tools 和 VS Code process task 将编辑器、绝对路径、起始或光标行号和选区分别传给 `scripts/send_selection.py`，由脚本编码 JSON 并仅向本机后端上报，避免把源码拼入 shell 或 JSON 模板。

### F28-L1/L2 分层地图与按需 AI 导读缓存

归属 `backend-gpt`。以下路径共用前缀 `/api/repos/{repo_id}`。成功直接返回 JSON，所有行号从 1 开始，路径从仓库根起算。请求体使用严格类型，未知字段或参数越界返回 400 `INVALID_ARGUMENT`。所有扫描和读取通过 `PathGuard`，忽略敏感文件和软链接，不运行仓库代码。仅显式 POST 导读可能调用模型。

#### L1 模块总览

`POST /architecture-overview` 接受空对象，默认 `{"hide_glue":true,"max_modules":20}`，模块上限可选 1–100。返回的 `ArchitectureOverview` 示例如下。

```json
{
  "repo_id":"repo_123","layout_kind":"monorepo",
  "modules":[
    {"id":"mod_abc","label":"packages/agent","scope_path":"packages/agent","category":"package","language":"typescript","file_count":6,"symbol_count":12,"entry_file":"packages/agent/src/index.ts","entry_line":1,"summary_hint":"Agent runtime with tool calling and state management","mastery":"unread","cached_explanation":null},
    {"id":"mod_def","label":"packages/ai","scope_path":"packages/ai","category":"package","language":"typescript","file_count":9,"symbol_count":23,"entry_file":"packages/ai/src/index.ts","entry_line":1,"summary_hint":"Unified LLM API","mastery":"mastered","cached_explanation":null}
  ],
  "edges":[{"from_id":"mod_abc","to_id":"mod_def","relation":"depends_on","weight":3}],
  "hidden_glue_count":20
}
```

- 有源码的 `packages/*`、`apps/*`、`services/*`、`libs/*`、`crates/*` 分别对应 `package`、`app`、`service`、`lib`、`crate`，布局为 `monorepo`。否则 `single` 按有源码的顶层目录分组，类别 `directory`，仅根目录有源码时用 `.`。模块 ID 按作用域生成，跨行号变化保持不变。
- `language` 取主要源码语言（`python`、`typescript`、`javascript`，Rust crate 的文本入口标为 `rust`）。`file_count` 统计纳入的源码文件，`symbol_count` 是静态声明数。默认过滤测试、配置和辅助文件，跳过依赖和构建目录，`hidden_glue_count` 统计过滤的文件与剪枝目录，关闭过滤后计 0。优先选择 src/index、main 等真实入口。离线简介取仓库 README 模块说明、子包描述或 README 正文，缺失时给出入口信息。
- 边从引用方指向被引用方。按 Python 绝对或相对导入、TS/JS 相对路径或子包 `package.json.name`（含子路径）解析。权重为引用该目标的不同源文件数。截取模块后仅保留两端均可见的边。
- `mastery` 取学习记忆 `unread | confused | mastered`，无记录为 `unread`。`cached_explanation` 为最近成功生成的模块 `NodeExplanation` 或 null。展示缓存时不重算源文件哈希。

#### L2 模块钻取

钻取额外支持 JS。开启过滤时，模块内示例、基准和测试夹具不占核心名额。未指定入口时优先模块同名入口文件。L1 对 TS/JS 仅做静态导入和声明扫描，完整调用分析留给 L2。对 Rust crate 仅提供文本声明定位，不推断调用或执行代码。

`POST /architecture-map` 新增可空字符串 `scope_path`。传入 L1 的 `scope_path` 后仅遍历该目录子树，`entry_hint` 可用仓库相对路径或符号名，`max_nodes` 默认 16，范围 4–24，`hide_glue` 默认 true。省略或传 null 保留 F05 的全仓扫描、排序、ID 和字段。两种模式均按仓库与节点 ID 合并掌握度并严格满足 `contracts/schemas/ArchitectureMap.schema.json`。越界、逃逸链接或敏感路径返回 403，非目录返回 400。导读单独获取。

#### 按需导读和缓存

`POST /explain` 的 `ExplainRequest` 前四项必填，后五项可省略。模块将 L1 的 `id/label/entry_file/entry_line/scope_path` 映射到以下字段。符号使用 L2 的 `id/label/file_path/start_line`，`target_kind` 改为 `symbol`。

```json
{"target_id":"mod_abc","target_kind":"module","label":"packages/agent","file_path":"packages/agent/src/index.ts","start_line":1,"scope_path":"packages/agent","upstream":[],"downstream":["packages/ai"],"force_refresh":false}
```

- `target_id` 为单个 URL 路径段，匹配 `^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,255}$`。标签、路径均非空白，分别最长 256、4096 字符。上下游为标签字符串数组，各最多 20 条。默认 `start_line=1`、`scope_path=null`、两数组为空、`force_refresh=false`。如给定作用域，入口必须在其内。模块缺省作用域取入口所在目录，若目录名为 src 则取其父目录。
- 入口限 4 MiB 内的文本源码，截取指定行起至多 120 行。模块额外取作用域内 README 和包名、描述（文档和清单各读最多 64 KiB）。经敏感字段脱敏、`prompt_guard` 检查、JSON 定界和裁剪后，不可信输入上限 12,000 UTF-8 字节。每次未命中最多一次 `DeepSeekClient.complete`，无工具，JSON 模式，输出上限 1,200 tokens，严格校验四个导读字段。单个后端进程内同一目标串行检查缓存，同时最多 4 个导读模型请求，满额返回 429 `LLM_BUDGET_EXCEEDED`。
- 按源文件内容、模块文档和包元数据、目标上下文及提示词版本计算 SHA-256。SQLite `node_explanations` 使用学习记忆库和 `(repo_id, target_id)` 主键。哈希相同且未强刷时直接返回缓存，无需密钥。成功才覆盖旧记录。响应 `NodeExplanation` 的 `key_concepts` 和 `reading_order` 都是字符串数组，`updated_at` 为 UTC ISO 8601，`cached` 仅新生成时为 false。

```json
{"repo_id":"repo_123","target_id":"mod_abc","target_kind":"module","label":"packages/agent","file_path":"packages/agent/src/index.ts","content_hash":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","one_liner":"把一次提问和后续工具结果串成连续对话。","why_exists":"调用方只提交问题，由同一处维护多轮消息的顺序。","key_concepts":["消息历史","工具调用"],"reading_order":["先看入口导出的 Agent，再看它如何更新消息。"],"model":"deepseek-chat","prompt_version":"node_explain_v1","updated_at":"2026-12-19T12:00:00Z","cached":false}
```

- `GET /explain/{target_id}` 仅查询 SQLite，不读仓库文件、不推理，历史快照返回 `cached=true`，未命中返回 404 `EXPLANATION_NOT_FOUND`。检查是否过期请发 POST。
- 源码内导入语句和调用表达式中与禁用动作重名的标识符先遮蔽，再对完整输入执行提示注入检查。注释、文档、请求标签和模型回复中的越权指令仍须拦截。扫描源码和读取元数据时对逐层目录及文件禁止跟随软链接。
- 统一错误信封中，缺密钥返回 503 `LLM_NOT_CONFIGURED`，hint 提示配置 `DEEPSEEK_API_KEY`。提示注入返回 403 `PROMPT_INJECTION_BLOCKED`，模型请求失败或 JSON 不合规返回 502 `LLM_UPSTREAM_ERROR`。POST 导读在 `X-Trace-Id` 或错误信封关联脱敏 Trace，仅记操作、缓存命中、模型、提示词版本、token、耗时和结果，不记录源码、提示词正文或模型回复。
- 验收见 `backend/tests/test_f28_layered_map_and_explain.py` 和 F05/F26/F27 回归。真实 pi 仓库只读验证模块、跨包边和耗时，目标低于 5 秒。

## macOS 原生 SwiftUI 客户端（Module 1 & 1.5：应用壳、L1/L2 分层地图与按需 AI 导读）

### 定位与范围
- **形态**：基于 Swift Package Manager（`macos/Package.swift`，macOS 14+）构建原生 macOS SwiftUI 应用 `CodeAssistant.app`，直接复用本地 Python FastAPI 后端（`backend/`）冻结 REST API，不修改也不破坏现有后端契约、测试与 `evals/`。
- **边界**：专注做好「原生应用壳 + L1/L2 分层交互式代码地图 + 按需 AI 导读」，单主视图突出地图画布，延续 Apple 原生极简视觉（系统浅色/深色自适应材质、细边框、单一 `.accentColor`、充足留白），不内置多标签页、不暴露 Mock/Live 调试开关、不默认铺开三栏。
- **模块拆分**：
  - `macos/Sources/CodeAssistantCore/`：数据模型（严格对齐 `snake_case` REST 契约，含 `ArchitectureOverviewResponse`、`ModuleNode`、`ModuleEdge`、`NodeExplanation`、`ExplainRequest` 与 `scope_path` 钻取请求）、绕过系统代理的本地 HTTP `APIClient`（含 `architecture-overview`、`architecture-map`、`GET/POST /explain` 与统一错误信封映射）、支持 L1 加权跨包图与 L2 符号调用图的无重叠分层布局引擎 `GraphLayoutEngine`、分层导航与导读状态模型、以及自动探测/按需拉起与退出回收子进程的 `BackendManager`（可独立执行 `swift test`）。
  - `macos/Sources/CodeAssistantApp/`：原生 SwiftUI 窗口与菜单、极简原生 `.toolbar`、空态欢迎页与 `NSOpenPanel` 仓库挂载、整屏点阵画布与贝塞尔有向连线（L1 轻微体现边权重 `weight`）、L1 模块总览卡片与 L2 符号调用卡片、左上角毛玻璃面包屑（`<repo> › <scope_path>`）、点击高亮上下游链路与按需展开的 `.inspector(isPresented:)` 节点详情面板（含按需 AI 导读与 SQLite 缓存展示）。
- **打包与启动脚本**：
  - `scripts/build_macos_app.sh`：编译原生二进制并组装标准可双击运行的 `macos/build/CodeAssistant.app`（含 `Info.plist`、`CFBundleIdentifier`、应用图标与仓库根目录元数据；构建产物已加入 `.gitignore`）。
  - `scripts/open_macos_app.sh`：自动检查并在缺失或源码更新时构建后拉起 `CodeAssistant.app`。

### 本地后端自动连接与生命周期（`BackendManager`）
1. **探测顺序**：优先检测环境变量 `CODE_ASSISANT_BACKEND_URL`，随后依次探测 `http://127.0.0.1:8001/api/health` 与 `http://127.0.0.1:8000/api/health`；所有回环 HTTP 请求强制绕过系统代理，并校验响应为 `status == "ok"` 的 `code-assisant` 健康载荷。
2. **按需自动拉起**：若未探测到运行中的后端，自动定位仓库根目录与本地 Python/Uvicorn（优先 `.venv/bin/uvicorn` / `.venv/bin/python`，再回退系统/环境 Python 3.11+），选取空闲回环端口（默认从 `18001` 起探测，先做 IPv4/IPv6 连接与 bind 双校验），后台拉起 `uvicorn backend.app.main:app` 并轮询 `/api/health` 就绪。
3. **优雅回收**：仅追踪并记录由本 App 自行拉起的子进程句柄；在应用退出（`applicationWillTerminate`）时优雅终止自身子进程，绝不误杀用户已运行的外部后端服务。

### 代码地图交互与排版契约（L1 总览 ↔ L2 钻取与按需 AI 导读）
- **默认 L1 模块总览**：选中仓库后默认调用 `POST /api/repos/{repo_id}/architecture-overview`，展示顶层模块卡片与跨包依赖图；`GraphLayoutEngine` 执行确定性去环拓扑分层与加权重心排序，保证所有模块卡片严格无重叠，L1 连线粗细与透明度按 `weight` 柔和缩放并在悬停/选中时高亮直接上下游依赖及引用文件数（`<模块> · <N> 处`）。
- **L1 模块卡片**：展示掌握度圆点、简洁模块名（如 `agent` 配副标 `packages`）、语言标识与文件数、以及优先展示已缓存 `cached_explanation.one_liner`（无缓存时柔和展示 `summary_hint`，限 2 行清爽排版）。单击选中并展开 `.inspector`；**双击模块**或点击 Inspector 主按钮 **`进入模块内部 →`** 立即带 `scope_path` 调用 `POST /api/repos/{repo_id}/architecture-map` 钻入 L2 符号调用图并自动 Fit to View。普通单目录仓（`layout_kind == "single"` 且模块数 ≤ 1）同样可顺滑进入 L2。
- **L2 面包屑与动态元信息胶囊**：
  - 钻入 L2 后画布左上角显示极简毛玻璃面包屑胶囊 `<repo> › <scope_path>`，点击 `<repo>` 一键返回 L1 总览；
  - 画布左下角半透明胶囊随层级动态切换：L1 为 `<repo> · <M> 个模块 · <E> 条依赖 · 已过滤 <G> 项`，L2 为 `<scope_path> · <N> 个核心符号 · <E> 条调用`。
- **右侧 `.inspector` 节点详情与按需 AI 导读（SQLite 缓存）**：
  - 顶部紧接节点元信息展示克制的「AI 导读」卡片：选中 L1 模块时直接复用 `cached_explanation`，选中 L2 符号时异步请求 `GET /api/repos/{repo_id}/explain/{target_id}`（404 视为未缓存），离线秒开且不自动触发推理；
  - 已缓存时展示 `one_liner`、`why_exists`、`key_concepts` 标签、`reading_order` 阅读顺序及底部 `已缓存 · <model>` 与刷新按钮 `↻`（`force_refresh=true`）；未缓存时显示简洁的 **`生成 AI 导读`** 按钮（调用 `POST /api/repos/{repo_id}/explain`）；
  - 后端返回 `503 LLM_NOT_CONFIGURED`、`403 PROMPT_INJECTION_BLOCKED`、`429 LLM_BUDGET_EXCEEDED` 或 `502 LLM_UPSTREAM_ERROR` 时，均在导读卡片内柔和展示中文提示，不弹系统报错框，静态地图与源码预览可继续离线使用；
  - L1 Inspector 额外提供主按钮 **`进入模块内部 →`** 与带引用文件数的上下游模块芯片（如 `packages/ai · 71 处`）；L1/L2 均保留掌握度切换、一句话笔记实时同步（`PUT /api/memory/{repo_id}/nodes/{node_id}`）、源码预览（`GET /api/repos/{repo_id}/file`）与 VS Code / PyCharm / Finder 快捷打开。

