#!/usr/bin/env bash
# =============================================================================
# code-assisant 一键环境自检、骨架校验与冒烟评估脚本
#
# 用法:
#   bash init.sh
#
# 当前阶段（立项骨架）职责:
#   1. 检查 Python 3.11+（必选）与 Node.js 20+（前端阶段提示）运行环境；
#   2. 检查核心目录、docs/ 契约文档、prompts/ 与 feature_list.json 合法性；
#   3. 运行冒烟评估（python3 evals/run.py --tag smoke）确认基线健康。
#
# 后续阶段（F02/F16/F27 落地后）将在此扩展后端依赖安装、前端构建与服务健康检查。
# =============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${ROOT_DIR}"

echo "[init] 工作目录: ${ROOT_DIR}"

# 1. 运行环境检查
if ! command -v python3 >/dev/null 2>&1; then
  echo "[init] ERROR: 未找到 python3，请先安装 Python 3.11+。" >&2
  exit 1
fi

PY_VERSION="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")')"
python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' || {
  echo "[init] ERROR: 当前 Python 版本为 ${PY_VERSION}，需要 Python 3.11+。" >&2
  exit 1
}
echo "[init] Python 环境 OK: ${PY_VERSION}"

if command -v node >/dev/null 2>&1; then
  NODE_VERSION="$(node --version)"
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "${NODE_MAJOR}" -lt 20 ]; then
    echo "[init] WARN: 当前 Node.js 版本为 ${NODE_VERSION}，前端阶段（F16+）建议升级至 Node.js 20+。"
  else
    echo "[init] Node.js 环境 OK: ${NODE_VERSION}"
  fi
else
  echo "[init] WARN: 未检测到 node，立项与后端检查不受影响；前端开发阶段（F16+）需安装 Node.js 20+。"
fi

# 2. 核心目录与 feature_list.json 快速校验
for dir in docs prompts evals "项目记忆"; do
  if [ ! -d "${dir}" ]; then
    echo "[init] ERROR: 缺少核心目录: ${dir}" >&2
    exit 1
  fi
done

if [ ! -f "feature_list.json" ]; then
  echo "[init] ERROR: 缺少 feature_list.json" >&2
  exit 1
fi

python3 - <<'PY'
import json
from collections import Counter
from pathlib import Path

items = json.loads(Path("feature_list.json").read_text(encoding="utf-8"))
assert isinstance(items, list) and len(items) > 0, "feature_list.json 不能为空"
owners = Counter(item["owner"] for item in items)
passed = sum(1 for item in items if item.get("passes") is True)
owner_summary = ", ".join(f"{k}={v}" for k, v in sorted(owners.items()))
print(f"[init] feature_list.json OK: {passed}/{len(items)} 已通过 ({owner_summary})")
PY

# 3. 检查环境变量提醒（不输出密钥内容）
if [ -z "${DEEPSEEK_API_KEY:-}" ]; then
  echo "[init] INFO: 未在当前 shell 检测到 DEEPSEEK_API_KEY（立项与离线冒烟无需密钥；运行 DeepSeek 推理接口前请在本地 .env 配置）。"
fi

# 4. 运行冒烟评估
echo "[init] 运行冒烟评估: python3 evals/run.py --tag smoke"
python3 evals/run.py --tag smoke

echo "[init] 全部立项基线检查通过。"
