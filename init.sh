#!/usr/bin/env bash
# bash init.sh          检查环境，按需安装依赖，验证 health、清单、契约及 smoke 后退出。
# bash init.sh --start  自检后启动本地 FastAPI + Live Vite，Ctrl+C 同时停止。
# 可选环境变量 PYTHON、BACKEND_PORT（8000）、FRONTEND_PORT（5173）。
# 推理需要在启动前导出 DEEPSEEK_API_KEY，离线自检不需要密钥。
set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "[init] $*" >&2; exit 1; }
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --start ) ]]; then
  echo "用法: bash init.sh [--start]" >&2
  exit 2
fi

# macOS 的系统 python3 可能过旧，优先尊重显式选择和已有项目环境。
if [[ -n "${PYTHON:-}" ]]; then
  candidates=("$PYTHON")
else
  candidates=(.venv/bin/python python3 python3.13 python3.12 python3.11 python3.14 python3.15)
fi
python_bin=""
for candidate in "${candidates[@]}"; do
  if "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
    python_bin="$candidate"
    break
  fi
done
[[ -n "$python_bin" ]] || fail "需要 Python 3.11+，可用 PYTHON 指定解释器。"
command -v node >/dev/null && command -v npm >/dev/null || fail "需要 Node.js 和 npm。"
node -e 'const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit((major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22 ? 0 : 1)' \
  || fail "Vite 8 需要 Node.js 20.19+ (20.x) 或 22.12+。"

# 直接读取项目声明的版本约束。只向项目 .venv 安装，不修改系统 Python。
check_backend() {
  "$python_bin" - <<'PY'
import sys
import tomllib
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

try:
    from packaging.requirements import Requirement
    project = tomllib.loads(Path("backend/pyproject.toml").read_text())["project"]
    for item in project["dependencies"]:
        req = Requirement(item)
        if version(req.name) not in req.specifier:
            sys.exit(f"[init] 需要 {req}")
    import fastapi, httpx, pydantic, uvicorn
except (ImportError, PackageNotFoundError) as exc:
    sys.exit(f"[init] 缺少依赖 {exc.name}")
PY
}
if ! check_backend; then
  echo "[init] 在 .venv 安装后端运行依赖"
  if [[ ! -x .venv/bin/python ]]; then
    "$python_bin" -m venv .venv
  fi
  python_bin=".venv/bin/python"
  "$python_bin" -m pip install packaging -e ./backend
  check_backend
fi
echo "[init] $("$python_bin" -V) ($python_bin) / Node $(node --version) / npm $(npm --version)"
if [[ ! -x frontend/node_modules/.bin/vite ]] || ! npm --prefix frontend ls --depth=0 >/dev/null 2>&1; then
  echo "[init] 前端缺少依赖或版本不符，按 package-lock.json 安装"
  npm --prefix frontend ci --include=dev --no-audit --no-fund
fi

# 使用临时 SQLite 自检，避免读取或改变用户的挂载与学习记录。
"$python_bin" - <<'PY'
import asyncio
import json
import os
import tempfile
from pathlib import Path

import httpx


async def probe(app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
        return (await client.get("/api/health")).raise_for_status().json()


items = json.loads(Path("feature_list.json").read_text(encoding="utf-8"))
if not items or not isinstance(items, list):
    raise SystemExit("[init] feature_list.json 必须为非空数组")
print(f"[init] feature_list.json {sum(item.get('passes') is True for item in items)}/{len(items)} 已通过")
with tempfile.TemporaryDirectory() as temp:
    os.environ.update(CODE_ASSISANT_MEMORY_DB=f"{temp}/memory.db",
                      CODE_ASSISANT_DB_PATH=f"{temp}/repos.db", CODE_ASSISANT_TRACE_DIR=f"{temp}/traces")
    from backend.app.main import app
    health = asyncio.run(probe(app))
    if health.get("status") != "ok" or not health.get("db_ready"):
        raise SystemExit("[init] /api/health 探针失败")
    print("[init] GET /api/health 200 OK")
    if not health["api_key_configured"]:
        print("[init] 未设置 DEEPSEEK_API_KEY，模型推理暂不可用。")
PY

echo "[init] 校验功能依赖、规格锚点、共享契约正反例与冒烟用例"
"$python_bin" evals/run.py --tag smoke
echo "[init] 自检通过"
if [[ "${1:-}" == --start ]]; then
  exec "$python_bin" scripts/start.py
fi
