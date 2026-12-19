"""Send an IDE selection as data, without interpolating source into a shell or JSON."""

import json
import os
import sys
from http.client import HTTPConnection, HTTPException


def main():
    if len(sys.argv) != 5 or sys.argv[1] not in {"pycharm", "vscode"}:
        raise SystemExit("用法: send_selection.py pycharm|vscode 文件绝对路径 行号 选区")
    _, editor, path, line, selection = sys.argv
    if not line.isdecimal() or int(line) < 1:
        raise SystemExit("请在编辑器内选择代码并传入有效行号。")
    body = {"editor": editor, "file_path": path, "line": int(line), "selection": selection}
    connection = HTTPConnection("127.0.0.1", int(os.environ.get("BACKEND_PORT", "8000")), timeout=4)
    try:
        connection.request(
            "POST", "/api/ide/context", json.dumps(body), {"Content-Type": "application/json"}
        )
        response = connection.getresponse()
        if response.status != 200 or not json.load(response).get("accepted"):
            raise SystemExit(f"选区未被接受 (HTTP {response.status})，请确认文件所在仓库已挂载。")
    except (OSError, HTTPException, ValueError):
        raise SystemExit("无法连接工作台，请检查后端服务和 BACKEND_PORT。") from None
    finally:
        connection.close()


if __name__ == "__main__":
    main()
