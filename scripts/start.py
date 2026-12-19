"""Supervise two local servers without leaving an orphan if either exits."""

import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"


def port(name, default):
    value = os.environ.get(name, str(default))
    if not value.isdecimal() or not 1 <= int(value) <= 65535:
        raise SystemExit(f"[init] {name} 需要 1–65535 的端口号")
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((HOST, int(value)))
        except OSError as exc:
            raise SystemExit(f"[init] {HOST}:{value} 不可用，请设置 {name} 后重试 ({exc})") from None
    return str(int(value))


def main():
    backend = port("BACKEND_PORT", 8000)
    frontend = port("FRONTEND_PORT", 5173)
    if frontend == backend:
        raise SystemExit("[init] BACKEND_PORT 与 FRONTEND_PORT 不能相同")
    api = f"http://{HOST}:{backend}"
    ui = f"http://{HOST}:{frontend}"
    vite_env = dict(os.environ, VITE_USE_MOCK="false", VITE_API_BASE_URL=api, VITE_API_PROXY_TARGET=api)
    vite_env.pop("DEEPSEEK_API_KEY", None)

    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, stop)

    children = []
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
                        ready = (
                            health.is_success
                            and health.json()["status"] == "ok"
                            and client.get(ui).is_success
                        )
                    except httpx.TransportError:
                        pass
                    if ready:
                        print(f"[init] Live 工作台 {ui}  后端 {api}  Ctrl+C 停止", flush=True)
                time.sleep(0.25)
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()
        for child in children:
            try:
                child.wait(timeout=4)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


if __name__ == "__main__":
    main()
