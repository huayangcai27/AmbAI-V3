"""AmbAI 离线说明 MCP。只解析已核对版本的静态声明，绝不加载原服务。"""

from __future__ import annotations

import ast
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tomllib

PROTOCOL = "2025-06-18"
ENTRY_SHA = "789d9200cbbc9f29b63e06b0337415cbf3956fa4dba19870cae16bd03bc6e312"
SERVER_SHA = "eda26a6553e36fb4b3cd77ac9528761bf274b1e084faacd5c5c7484e51579906"
NAME = r"^[A-Za-z0-9_]{0,64}$"
TOOL = {
    "name": "mdk_guide",
    "description": "仅查本机已核对版本的静态工具说明。名称留空列出工具。不会运行原服务或连接设备。",
    "annotations": {"readOnlyHint": True, "openWorldHint": False},
    "inputSchema": {
        "type": "object",
        "properties": {"topic": {"type": "string", "enum": ["tool"]}, "name": {"type": "string", "pattern": NAME}},
        "required": ["topic", "name"],
        "additionalProperties": False,
    },
}


def checked_file(path: Path, limit: int, *, optional: bool = False) -> bytes:
    # 从盘符逐层核对，拒绝 UNC、链接、目录联接和多硬链接文件，避免误读别处的资料。
    if not path.is_absolute() or not re.fullmatch(r"[a-zA-Z]:", path.drive) or ".." in path.parts:
        raise ValueError()
    for part in [*reversed(path.parents), path]:
        try:
            st = part.lstat()
        except FileNotFoundError:
            if optional and part in (path.parent, path):
                return b""
            raise
        if st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > limit:
        raise ValueError()
    return path.read_bytes()


def approved_source(project: Path) -> bytes:
    # 只认可本机用户安装信息；项目配置不能把同名服务换成另一个命令。
    home = Path.home()
    codex = home / ".codex"
    if Path(os.environ.get("CODEX_HOME") or codex) != codex:
        raise ValueError()
    local = checked_file(project / ".codex/config.toml", 4 << 20, optional=True)
    settings = tomllib.loads(local.decode("utf-8-sig"))
    for layer in (settings, *settings.get("profiles", {}).values()):
        if any(name.casefold() == "mdkdebug" for name in layer.get("mcp_servers", {})):
            raise ValueError()
    config = tomllib.loads(checked_file(codex / "config.toml", 4 << 20).decode("utf-8-sig"))
    if config.get("profile"):
        raise ValueError()
    server = config["mcp_servers"]["mdkdebug"]
    tools = home / "Desktop/Dev_tools"
    root = tools / "mdk_agnet_mcp"
    entry = root / "run_server.py"
    args = server["args"]
    if not (
        server.get("enabled", True) is True
        and not server.get("url")
        and Path(server["command"]) == tools / "mdkdebug-env/Scripts/python.exe"
        and Path(server["cwd"]) == root
        and isinstance(args, list)
        and len(args) == 9
        and args[:2] == ["-X", "utf8"]
        and Path(args[2]) == entry
        and args[3:8] == ["--host", "127.0.0.1", "--port", "4823", "--uv4-path"]
        and Path(args[8]).name.lower() == "uv4.exe"
        and "mdk_guide" in server.get("enabled_tools", ["mdk_guide"])
        and "mdk_guide" not in server.get("disabled_tools", [])
    ):
        raise ValueError()
    if hashlib.sha256(checked_file(entry, 4096)).hexdigest() != ENTRY_SHA:
        raise ValueError()
    source = checked_file(root / "mdkdebug/server.py", 1 << 20)
    if hashlib.sha256(source).hexdigest() != SERVER_SHA:
        raise ValueError()
    return source


def descriptions(source: bytes) -> dict[str, tuple[str, str, int]]:
    tree = ast.parse(source.decode("utf-8-sig"))
    factory = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "create_server")
    result = {}
    for fn in factory.body:
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for dec in fn.decorator_list:
            if not (isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute)
                    and dec.func.attr == "tool" and isinstance(dec.func.value, ast.Name)
                    and dec.func.value.id == "server"):
                continue
            # 只接受常量。函数调用、格式化字符串、别名和运行时注入的说明均不求值。
            fields = {k.arg: k.value.value for k in dec.keywords
                      if isinstance(k.value, ast.Constant) and isinstance(k.value.value, str)}
            name, text = fields.get("name"), fields.get("description")
            if name and text and re.fullmatch(NAME, name):
                result[name] = (fields.get("title") or "", text, dec.lineno)
    if "mdk_guide" not in result:
        raise ValueError()
    return result


def guide(source: bytes, name: str) -> str:
    rows = descriptions(source)
    lines = ["mdkdebug · 离线说明", "仅查静态资料，未启动原服务或 Keil，未连接设备。"]
    if not name:
        lines += [f"共 {len(rows)} 项。输入 /mdk_guide 工具名 查看说明，例如 /mdk_guide get_status。", ""]
        lines.extend((key + "  " + title).rstrip() for key, (title, _, _) in sorted(rows.items()))
        lines.append(f"\n来源 mdkdebug/server.py · {SERVER_SHA[:12]}，未收录运行时生成的说明。")
    else:
        title, text, line = rows[name]
        lines += ["", (name + "  " + title).rstrip(), text, f"\n来源 mdkdebug/server.py:{line} · {SERVER_SHA[:12]}"]
    answer = "\n".join(lines)
    if len(answer) > 16000:
        raise ValueError()
    return answer


def respond(request_id, **fields):
    print(json.dumps({"jsonrpc": "2.0", "id": request_id, **fields}, ensure_ascii=False), flush=True)


def serve(project: Path):
    source = approved_source(project)
    initialized = False
    ready = False
    while raw := sys.stdin.buffer.readline(8193):
        if len(raw) > 8192:
            return 2
        try:
            req = json.loads(raw)
        except (ValueError, RecursionError):
            respond(None, error={"code": -32700, "message": "无效的 JSON"})
            continue
        if not isinstance(req, dict) or req.get("jsonrpc") != "2.0" or not isinstance(req.get("method"), str):
            respond(None, error={"code": -32600, "message": "请求格式错误"})
            continue
        method, rid, params = req["method"], req.get("id"), req.get("params", {})
        if method == "notifications/initialized" and initialized and rid is None:
            ready = True
            continue
        if rid is None:
            continue
        if method == "initialize" and not initialized:
            initialized = True
            respond(rid, result={"protocolVersion": PROTOCOL, "capabilities": {"tools": {"listChanged": False}},
                                 "serverInfo": {"name": "ambai-mdk-guide", "version": "1.0.0"}})
        elif method == "ping":
            respond(rid, result={})
        elif ready and method == "tools/list" and params == {}:
            respond(rid, result={"tools": [TOOL]})
        elif ready and method == "tools/call":
            args = params.get("arguments") if isinstance(params, dict) else None
            if not (isinstance(args, dict) and set(params) == {"name", "arguments"} and params["name"] == "mdk_guide"
                    and set(args) == {"topic", "name"} and args["topic"] == "tool"
                    and isinstance(args["name"], str) and re.fullmatch(NAME, args["name"])):
                respond(rid, error={"code": -32602, "message": "仅支持查询工具静态说明"})
                continue
            try:
                text = guide(source, args["name"])
            except KeyError:
                respond(rid, result={"isError": True, "content": [{"type": "text", "text": "未收录此工具。"}]})
                continue
            respond(rid, result={"isError": False, "content": [{"type": "text", "text": text}]})
        else:
            respond(rid, error={"code": -32601, "message": "未开放该操作"})
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.platform != "win32":
        sys.exit(2)
    try:
        sys.exit(serve(Path(sys.argv[1])))
    except (OSError, KeyError, ValueError, TypeError, StopIteration, AttributeError, SyntaxError):
        sys.exit(3)
