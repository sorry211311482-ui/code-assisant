"""Supervise two local servers without leaving an orphan if either exits."""

import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Collection
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
DEFAULT_BACKEND_PORT = 8000
DEFAULT_FRONTEND_PORT = 5173


def is_port_available(host: str, port_num: int) -> bool:
    """Return True only when no local IPv4/IPv6 listener holds the port and it can bind."""
    for family, addr in ((socket.AF_INET, (host, port_num)), (socket.AF_INET6, ("::1", port_num))):
        try:
            with socket.socket(family, socket.SOCK_STREAM) as probe:
                probe.settimeout(0.2)
                if probe.connect_ex(addr) == 0:
                    return False
        except OSError:
            continue

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((host, port_num))
        except OSError:
            return False
    return True


def _pick_fallback_port(host: str, default: int, reserved: set[int]) -> int:
    candidates: list[int] = [p for p in range(default + 1, min(default + 51, 65536)) if p not in reserved]
    alt_base = default + 10000
    if alt_base <= 65535:
        candidates.extend(
            p for p in range(alt_base, min(alt_base + 51, 65536)) if p not in reserved and p not in candidates
        )
    for candidate in candidates:
        if is_port_available(host, candidate):
            return candidate

    for _ in range(32):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind((host, 0))
            ephemeral = int(probe.getsockname()[1])
        if ephemeral not in reserved and is_port_available(host, ephemeral):
            return ephemeral

    raise SystemExit(f"[init] 无法在 {host} 找到可用回落端口（默认端口 {default} 已被占用）")


def resolve_port(name: str, default: int, *, reserved: Collection[int] = ()) -> tuple[str, bool]:
    """Resolve an explicit or default port. Auto-falls back only when env var is unset."""
    reserved_set = set(reserved)
    explicit_raw = os.environ.get(name)
    if explicit_raw is not None and explicit_raw.strip() != "":
        value = explicit_raw.strip()
        if not value.isdecimal() or not 1 <= int(value) <= 65535:
            raise SystemExit(f"[init] {name} 需要 1–65535 的端口号")
        port_num = int(value)
        if port_num in reserved_set:
            raise SystemExit(f"[init] {name}={port_num} 与另一服务端口冲突，请修改后重试")
        if not is_port_available(HOST, port_num):
            raise SystemExit(
                f"[init] 指定的 {name}={port_num} ({HOST}:{port_num}) 已被占用，"
                f"请更换 {name} 或停止占用该端口的进程后重试"
            )
        return str(port_num), False

    if default not in reserved_set and is_port_available(HOST, default):
        return str(default), False

    picked = _pick_fallback_port(HOST, default, reserved_set)
    return str(picked), True


def build_vite_env(
    base_env: dict[str, str],
    api_url: str,
    frontend_port: str,
    *,
    frontend_switched: bool,
) -> dict[str, str]:
    """Build Vite child environment without exposing secrets and isolating fallback caches."""
    vite_env = dict(
        base_env,
        VITE_USE_MOCK="false",
        VITE_API_BASE_URL=api_url,
        VITE_API_PROXY_TARGET=api_url,
    )
    vite_env.pop("DEEPSEEK_API_KEY", None)
    if frontend_switched and not vite_env.get("CODE_ASSISANT_VITE_CACHE_DIR"):
        vite_env["CODE_ASSISANT_VITE_CACHE_DIR"] = str(
            ROOT / "frontend" / "node_modules" / f".vite-port-{frontend_port}"
        )
    return vite_env


def _terminate_child(child: subprocess.Popen) -> None:
    if child.poll() is not None:
        return
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    except OSError:
        child.terminate()


def _kill_child(child: subprocess.Popen) -> None:
    if child.poll() is not None:
        return
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        return
    except OSError:
        child.kill()


def main():
    backend, backend_switched = resolve_port("BACKEND_PORT", DEFAULT_BACKEND_PORT)
    if backend_switched:
        print(
            f"[init] 默认端口 {HOST}:{DEFAULT_BACKEND_PORT} 已被占用，自动切换 BACKEND_PORT={backend}",
            flush=True,
        )

    frontend, frontend_switched = resolve_port(
        "FRONTEND_PORT", DEFAULT_FRONTEND_PORT, reserved={int(backend)}
    )
    if frontend_switched:
        print(
            f"[init] 默认端口 {HOST}:{DEFAULT_FRONTEND_PORT} 已被占用，自动切换 FRONTEND_PORT={frontend}",
            flush=True,
        )

    if frontend == backend:
        raise SystemExit("[init] BACKEND_PORT 与 FRONTEND_PORT 不能相同")

    api = f"http://{HOST}:{backend}"
    ui = f"http://{HOST}:{frontend}"
    ui_localhost = f"http://localhost:{frontend}"
    vite_env = build_vite_env(dict(os.environ), api, frontend, frontend_switched=frontend_switched)

    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, stop)

    children: list[subprocess.Popen] = []
    try:
        children.append(
            subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "backend.app.main:app",
                    "--host",
                    HOST,
                    "--port",
                    backend,
                ],
                cwd=ROOT,
                start_new_session=True,
            )
        )
        children.append(
            subprocess.Popen(
                [
                    "node",
                    "node_modules/vite/bin/vite.js",
                    "--host",
                    HOST,
                    "--port",
                    frontend,
                    "--strictPort",
                ],
                cwd=ROOT / "frontend",
                env=vite_env,
                start_new_session=True,
            )
        )
        deadline = time.monotonic() + 30
        ready = False
        with httpx.Client(trust_env=False, timeout=1) as client:
            while not stopping:
                if any(child.poll() is not None for child in children):
                    raise SystemExit("[init] 服务异常退出，请检查上方日志。")
                if not ready:
                    if time.monotonic() > deadline:
                        raise SystemExit("[init] 等待前后端就绪超时")
                    try:
                        health = client.get(api + "/api/health")
                        ui_resp = client.get(ui)
                        proxy_health = client.get(ui + "/api/health")
                        ready = (
                            health.is_success
                            and health.json().get("status") == "ok"
                            and ui_resp.is_success
                            and proxy_health.is_success
                            and proxy_health.json().get("status") == "ok"
                        )
                    except (httpx.TransportError, ValueError):
                        pass
                    if ready:
                        print(
                            f"[init] Live 工作台 {ui} (或 {ui_localhost})  后端 {api}  Ctrl+C 停止",
                            flush=True,
                        )
                        if backend_switched:
                            print(
                                f"[init] 提示：若使用 IDE 快捷键脚本 send_selection.py，请设置 BACKEND_PORT={backend}",
                                flush=True,
                            )
                time.sleep(0.25)
    finally:
        for child in children:
            _terminate_child(child)
        for child in children:
            try:
                child.wait(timeout=4)
            except subprocess.TimeoutExpired:
                _kill_child(child)
                child.wait()


if __name__ == "__main__":
    main()
