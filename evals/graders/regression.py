"""Integration failures from F12–F26, checked at the boundary where they occurred."""

import json
import os
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import patch

from .workbench import completion


def registry(api, data, expected):
    from backend.app.routers import repos
    from backend.app.services.repo_registry import RepoRegistry

    assert repos.get_repo_registry().db_path == api.root / "mounts.db"
    injected = RepoRegistry(api.root / "injected.db")
    api.client.app.dependency_overrides[repos.get_repo_registry] = lambda: injected
    repo = api.mount(data["files"])
    assert not repos.get_repo_registry().list_repos() and injected.get(repo).role == "reference"
    url = f"/api/repos/{repo}"
    tree = api.client.get(url + "/tree").raise_for_status().json()
    assert tree["hidden_glue_count"] == expected["hidden_glue_count"]
    (folder,) = tree["nodes"]
    (child,) = folder["children"]
    assert folder["kind"] == "dir" and child["kind"] == expected["kind"]
    path = expected["path"]
    assert child["path"] == path
    content = api.client.get(url + "/file", params={"path": path}).raise_for_status().json()
    assert content["content"].strip() == data["files"][path].strip()
    return {"kind": child["kind"], "hidden": tree["hidden_glue_count"]}


def loopback(api, data, expected):
    from backend.app.agent import DeepSeekClient

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            api.requests.append(
                (self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            )
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(completion("local reply")).encode())

    with HTTPServer(("127.0.0.1", 0), Handler) as server, socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        proxy = f"http://127.0.0.1:{unused.getsockname()[1]}"
        env = {
            "HTTP_PROXY": proxy,
            "http_proxy": proxy,
            "NO_PROXY": "",
            "no_proxy": "",
            "DEEPSEEK_BASE_URL": f"http://127.0.0.1:{server.server_port}",
        }
        worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        messages = [{"role": "user", "content": data["question"]}]
        try:
            with patch.dict(os.environ, env):
                answer = DeepSeekClient(timeout=2).complete(messages)
        finally:
            server.shutdown()
            worker.join()
    ((path, body),) = api.requests
    assert path == expected["path"] and body["messages"] == messages
    assert answer.message.content == expected["content"]
    return {"path": path, "proxy_bypassed": True}


def sandbox_deny(api, data, expected):
    for language, snippet in data.items():
        for force in (False, True):
            response = api.client.post(
                "/api/sandbox/trace",
                json={
                    "language": language,
                    "snippet": snippet,
                    "allow_sim_fallback": True,
                    "force_simulated": force,
                },
            )
            assert response.status_code == expected["status"]
            error = response.json()["error"]
            assert error["code"] == expected["code"] and "X-Simulation-Notice" not in response.headers
            record = api.trace(error["trace_id"], outcome="fail")
            (call,) = record["tool_calls"]
            assert call["status"] == "error" and call["name"] in {"run_python_trace", "run_ts_trace"}
            assert record["error"]["code"] == expected["code"]
    assert len(api.requests) == expected["upstream_calls"]
    return {"denials": len(api.traces)}


CHECKS = {"registry": registry, "loopback": loopback, "sandbox_deny": sandbox_deny}
