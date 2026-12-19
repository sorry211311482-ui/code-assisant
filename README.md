# code-assisant

## 项目简介

`code-assisant` 是面向 Python 与 TypeScript 开发者的本地 Web「代码理解与双仓导读工作台」，聚焦解决阅读开源 Agent 框架、双仓对照仿写、以及回看自己/AI 编写代码时的三大痛点：**全局迷路、抽象设计动机看不懂、看了后面忘前面**。

核心能力包括：
- **骨架主链路地图**：自动屏蔽胶水代码，提炼核心模块节点、上下游依赖与精确文件定位；
- **源码 + 极简心智模型对照**：拆解框架抽象动机，提供 15–50 行去抽象极简伪代码；
- **步进式可视化代码执行播放器（`StepExecutionPlayer`）**：优先在受限沙箱真实采集每步执行行号、局部变量变更与数据结构快照（自动 Mock 外部 LLM 与网络调用），不可单跑时降级为明确标注「模拟推演」的结构化回放；
- **双仓差异分析**：同时挂载「参考仓（服务端强制只读）」与「我的项目（经 Diff 确认后方可写入）」；
- **外置学习记忆**：基于本地 SQLite 持久化模块一句话定位、掌握度、节点困惑记录与笔记；
- **IDE 轻联动与安全门禁**：支持 VS Code / PyCharm 精确定位与上下文回传；写入操作强制经过 Unified Diff 预览与显式确认 Token 校验。

## 技术栈与分工边界

- **模型 API**：默认接入 **DeepSeek**（OpenAI 兼容协议，`DEEPSEEK_BASE_URL=https://api.deepseek.com`，`DEEPSEEK_API_KEY` 仅从环境变量读取，默认 `deepseek-chat`，支持切换 `deepseek-reasoner` 或其他 OpenAI 兼容模型）。
- **后端（`backend/`）**：Python 3.11+、FastAPI、Pydantic v2、SQLite、OpenAI SDK、Python/TS 静态结构分析器、受限步进执行沙箱、OpenUI Lang 流式生成接口与 JSONL Trace 记录器。其中常规/重复任务（骨架配置、Pydantic 模型、SQLite CRUD、常规 REST 路由、样板单测、基础文件读写封装）归属 `backend-opencode`，核心/复杂任务（Agent 推理编排、DeepSeek + OpenUI 流式生成、Python/TS 沙箱步进追踪、双仓深度分析、高风险写入确认与路径门禁）归属 `backend-gpt`。
- **前端（`frontend/`，`frontend-gemini`）**：React、TypeScript、Vite、OpenUI（`@openuidev/react-lang`、`@openuidev/react-ui`、`@openuidev/react-headless`）生成式组件库与三栏工作台。

## 环境要求与一键检查

- Python 3.11+
- Node.js 20+（前端开发阶段需要）
- 环境变量（运行时配置于本地 `.env`，严禁入库）：
  - `DEEPSEEK_API_KEY`：DeepSeek API 密钥
  - `DEEPSEEK_BASE_URL`：可选，默认 `https://api.deepseek.com`
  - `DEEPSEEK_MODEL`：可选，默认 `deepseek-chat`

运行立项/开发前自检脚本：

```bash
bash init.sh
```

运行评估骨架：

```bash
# 运行全部冒烟检查
python3 evals/run.py --tag smoke

# 运行防护与硬约束检查（连续 3 次 3/3 为达标）
python3 evals/run.py --tag guard

# 运行全部评估用例
python3 evals/run.py --all
```

## 项目文档

- 业务目标、授权边界与验收标准：[docs/PRD.md](docs/PRD.md)
- 实现唯一依据与前后端契约：[docs/spec.md](docs/spec.md)
- 模块职责与影响范围：[docs/模块地图.md](docs/模块地图.md)
- 三栏工作台与 OpenUI 组件交互设计：[docs/UI设计.md](docs/UI设计.md)
- 版本化提示词模板：[prompts/](prompts/)
- 细粒度功能完成清单：[feature_list.json](feature_list.json)
- 当前状态与接手点：[项目记忆/当前状态.md](项目记忆/当前状态.md)
