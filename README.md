# code-assisant

面向 Python / TypeScript 项目的本地代码导读与架构理解工具：提供原生 macOS SwiftUI 客户端（Module 1：原生应用壳 + 交互式代码地图）与本地 Web 工作台，后端复用统一的 Python FastAPI 服务与本机 SQLite 学习记忆。

## 原生 macOS 客户端（推荐）

需要 macOS 14+ 与 Xcode / Swift 工具链（Swift 5.9+）。在仓库根目录执行一键构建并打开：

```bash
bash scripts/open_macos_app.sh
```

也可以单独构建标准可双击运行的 `macos/build/CodeAssistant.app` 与运行核心单测：

```bash
bash scripts/build_macos_app.sh
(cd macos && swift test)
```

启动后客户端会自动探测运行中的本地后端（按 `CODE_ASSISANT_BACKEND_URL` → `127.0.0.1:8001` → `127.0.0.1:8000` 顺序）；若本地尚无运行中的服务，会自动拉起项目 Python/Uvicorn 绑定空闲端口（默认自 `18001` 起），并在 App 退出时仅优雅回收自身拉起的子进程。

## Web 工作台一键启动

在 macOS 或 Linux 上准备 Python 3.11+（含 venv、pip）、Node.js 20.19+（20.x）或 ≥22.12 及 npm。在仓库根目录执行

```bash
bash init.sh --start
```

首次运行会检查 Python 包和前端依赖，缺少时自动安装到 `.venv/` 和 `frontend/node_modules/`，需要联网。脚本会先检查 [health](http://127.0.0.1:8000/api/health)、功能清单和契约，并执行冒烟评估。只做自检可运行 `bash init.sh`。

打开 [工作台](http://127.0.0.1:5173)，确认顶部为 **Live 模式**，点击「挂载仓库」，填写本机仓库绝对路径并选择角色。浏览器会记住上次手动切换的模式。按 Ctrl+C 同时关闭前后端。

两个服务只监听本机回环 `127.0.0.1`（`http://127.0.0.1:<端口>` 与 `http://localhost:<端口>` 均可访问）。若默认端口 `8000` 或 `5173` 已被本机其他服务占用，`bash init.sh --start` 会自动切换到下一个空闲端口并在终端打印实际访问地址；如需固定端口，可用 `BACKEND_PORT=18000 FRONTEND_PORT=15173 bash init.sh --start`。若系统默认 Python 过旧，可在命令前加 `PYTHON=python3.13` 指定已安装的解释器。

## 配置 DeepSeek

骨架、真实步进、记忆与 IDE 联动可离线使用。导读、心智模型、双仓分析和模拟推演需要模型服务，会向配置的上游发送必要的代码片段。请在启动服务的同一终端中执行以下命令，输入密钥并回车。输入时不回显。

```bash
read -rs DEEPSEEK_API_KEY
export DEEPSEEK_API_KEY
bash init.sh --start
```

后端从环境变量读取配置。默认 `DEEPSEEK_BASE_URL=https://api.deepseek.com`、`DEEPSEEK_MODEL=deepseek-chat`。修改后重启，在健康接口中确认 `api_key_configured` 为 `true`。这个字段只表示已配置。请勿把密钥写进仓库或 `VITE_*` 变量。

## 快捷键发送当前选区

先用 Live 模式挂载选区所在仓库。以下配置中的 `/path/to/code-assisant` 换成工作台的绝对路径，Python 使用本机解释器。脚本将选区、文件绝对路径和行号编码为 JSON，发送到 `http://127.0.0.1:8000/api/ide/context`。若改过后端端口，在 IDE 进程环境中也设置同一个 `BACKEND_PORT`。

### PyCharm

1. 在 Settings → Tools → External Tools 点 **+**，命名为 `Send to code-assisant`，按下表填写。[External Tools 文档](https://www.jetbrains.com/help/pycharm/configuring-third-party-tools.html)和[内置宏](https://www.jetbrains.com/help/pycharm/built-in-macros.html)可供核对。

   | 字段 | 值 |
   | --- | --- |
   | Program | Python 3 解释器的绝对路径，可用 `command -v python3` 查询 |
   | Arguments | `"/path/to/code-assisant/scripts/send_selection.py" pycharm "$FilePath$" "$SelectionStartLine$" "$SelectedText$"` |
   | Working directory | `$ProjectFileDir$` |

2. 在 Settings → Keymap 搜索刚才的名称，选择 **Add Keyboard Shortcut**，绑定空闲快捷键，例如 Ctrl+Alt+G。

### VS Code

在待阅读项目的 `.vscode/tasks.json` 中添加以下 [process 任务](https://code.visualstudio.com/docs/debugtest/tasks)，使用[编辑器变量](https://code.visualstudio.com/docs/reference/variables-reference)传递选区和光标行。已有配置时只合并数组条目。

```json
{
  "version": "2.0.0",
  "tasks": [{
    "label": "Send to code-assisant",
    "type": "process",
    "command": "python3",
    "args": ["/path/to/code-assisant/scripts/send_selection.py", "vscode", "${file}", "${lineNumber}", "${selectedText}"],
    "problemMatcher": []
  }]
}
```

执行 **Preferences: Open Keyboard Shortcuts (JSON)**，将下面的对象加入 `keybindings.json` 数组。

```json
{
  "key": "ctrl+alt+g",
  "command": "workbench.action.tasks.runTask",
  "args": "Send to code-assisant",
  "when": "editorTextFocus && editorHasSelection"
}
```

在编辑器中框选代码后按快捷键，工作台应在下一轮轮询（约 3 秒）定位到对应文件和行。若未跳转，检查顶部 IDE 面板的轮询与自动定位开关。

## 测试与评估

在仓库根目录使用 Python 3.11+，首次运行先安装测试依赖和 Chromium。若已有项目虚拟环境，跳过创建步骤。

```bash
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -e './backend[dev]'
python3 -m playwright install chromium --only-shell
bash init.sh

pytest backend/tests -q
pytest tests/e2e/test_f26_live_e2e.py
(cd frontend && npm run typecheck && npm run build && npm test)

python3 evals/run.py --tag smoke
python3 evals/run.py --tag guard --runs 3
python3 evals/run.py --tag core
python3 evals/run.py --tag regression
python3 evals/run.py --all
```

可用 `--feature F12`、`--case core-real-typescript-001` 单独排查。每次运行的 `summary.json` 和 `traces.jsonl` 位于 `evals/results/<run_id>/`。全量按用例 ID 计数，契约用例同时属于 smoke 和 guard。

默认评估使用临时仓库和本地固定模型响应。Live 回归启动真实 FastAPI、Vite 和 Chromium，无需生产密钥。确定性路径要求全过，guard 每条连续 3/3，非确定性模型路径要求每条至少 4/5。全量须达到 90% 且不低于上次基线。固定响应不评判真实模型的回答质量。

## 项目文档

[需求与验收](docs/PRD.md) · [技术规格](docs/spec.md) · [模块地图](docs/模块地图.md) · [UI 设计](docs/UI设计.md) · [提示词](prompts/) · [功能清单](feature_list.json) · [当前状态](项目记忆/当前状态.md)
