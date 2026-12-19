"""Unit tests for scripts/start.py port detection, auto-fallback, and Vite env."""

from __future__ import annotations

import socket
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from scripts import start as start_script  # noqa: E402


def _bind_listener(host: str = "127.0.0.1") -> tuple[socket.socket, int]:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((host, 0))
    sock.listen(1)
    return sock, int(sock.getsockname()[1])


def test_is_port_available_detects_loopback_and_wildcard_listeners() -> None:
    sock_local, local_port = _bind_listener("127.0.0.1")
    sock_any, any_port = _bind_listener("0.0.0.0")
    try:
        assert start_script.is_port_available("127.0.0.1", local_port) is False
        assert start_script.is_port_available("127.0.0.1", any_port) is False
    finally:
        sock_local.close()
        sock_any.close()


def test_resolve_port_auto_falls_back_when_default_occupied(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("BACKEND_PORT", raising=False)
    busy, busy_port = _bind_listener("127.0.0.1")
    try:
        picked, switched = start_script.resolve_port("BACKEND_PORT", busy_port)
        assert switched is True
        assert int(picked) != busy_port
        assert 1 <= int(picked) <= 65535
        assert start_script.is_port_available("127.0.0.1", int(picked)) is True
    finally:
        busy.close()


def test_resolve_port_fails_fast_when_explicit_port_occupied(monkeypatch: pytest.MonkeyPatch) -> None:
    busy, busy_port = _bind_listener("127.0.0.1")
    monkeypatch.setenv("BACKEND_PORT", str(busy_port))
    try:
        with pytest.raises(SystemExit) as exc:
            start_script.resolve_port("BACKEND_PORT", 8000)
        assert "BACKEND_PORT" in str(exc.value)
        assert str(busy_port) in str(exc.value)
    finally:
        busy.close()


def test_resolve_port_rejects_invalid_values(monkeypatch: pytest.MonkeyPatch) -> None:
    for bad in ("0", "70000", "abc", "-1"):
        monkeypatch.setenv("FRONTEND_PORT", bad)
        with pytest.raises(SystemExit):
            start_script.resolve_port("FRONTEND_PORT", 5173)


def test_resolve_port_avoids_reserved_ports(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FRONTEND_PORT", raising=False)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        candidate = int(probe.getsockname()[1])
    picked, switched = start_script.resolve_port("FRONTEND_PORT", candidate, reserved={candidate})
    assert switched is True
    assert int(picked) != candidate


def test_build_vite_env_isolates_cache_only_for_fallback_frontend_port() -> None:
    base = {"PATH": "/usr/bin", "DEEPSEEK_API_KEY": "sk-secret-must-strip"}
    default_env = start_script.build_vite_env(base, "http://127.0.0.1:8001", "5173", frontend_switched=False)
    assert "DEEPSEEK_API_KEY" not in default_env
    assert default_env["VITE_USE_MOCK"] == "false"
    assert default_env["VITE_API_BASE_URL"] == "http://127.0.0.1:8001"
    assert default_env["VITE_API_PROXY_TARGET"] == "http://127.0.0.1:8001"
    assert "CODE_ASSISANT_VITE_CACHE_DIR" not in default_env

    fallback_env = start_script.build_vite_env(base, "http://127.0.0.1:8001", "5174", frontend_switched=True)
    assert fallback_env["CODE_ASSISANT_VITE_CACHE_DIR"].endswith(".vite-port-5174")

    explicit_cache = dict(base, CODE_ASSISANT_VITE_CACHE_DIR="/tmp/custom-vite-cache")
    kept_env = start_script.build_vite_env(explicit_cache, "http://127.0.0.1:8001", "5174", frontend_switched=True)
    assert kept_env["CODE_ASSISANT_VITE_CACHE_DIR"] == "/tmp/custom-vite-cache"
