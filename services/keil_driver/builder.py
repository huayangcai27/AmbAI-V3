"""UV4.exe 命令行封装：编译/重建/清理/Flash Download、退出码、日志诊断与通道健康检查。"""

from __future__ import annotations

import os
import re
import socket
import subprocess
import tempfile
import time
from typing import Any

from .errors import DriverError

# 0 成功、1 成功有警告、2 有错误、>=3 构建不完整（参考 docs/build-flash-debug-guide.md L114）。
BUILD_FLAGS = {"build": "-b", "rebuild": "-r", "clean": "-c", "clean_rebuild": "-cr"}
FLASH_FLAG = "-f"
FLASH_FAILURE = re.compile(
    r"(?:flash\s+download|programming|erasing|verify|verification|erase|download)\s+(?:has\s+)?(?:failed|error|aborted)"
    r"|(?:failed|unable)\s+to\s+(?:erase|program|verify|download|connect)"
    r"|(?:\*{3}\s*)?error\s*:\s*(?:flash|cannot|failed|no\s+(?:algorithm|device))"
    r"|(?:烧录|下载|擦除|校验|验证)失败", re.IGNORECASE)

DIAG_PATTERNS = (
    re.compile(r"^(?P<file>.+?)\((?P<line>\d+)\):\s*(?P<sev>error|warning)\s*:\s*(?P<code>#\d+-[A-Z]:\s*)?(?P<msg>.*)$", re.IGNORECASE),
    re.compile(r"^(?P<file>.+?):(?P<line>\d+):(?P<col>\d+):\s*(?P<sev>error|warning):\s*(?P<msg>.*)$", re.IGNORECASE),
)


def parse_diagnostics(log_text: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for raw in log_text.splitlines():
        line = raw.strip()
        for pattern in DIAG_PATTERNS:
            match = pattern.match(line)
            if match:
                sev = match.group("sev").lower()
                item: dict[str, Any] = {
                    "severity": sev,
                    "file": match.group("file").strip(),
                    "line": int(match.group("line")),
                    "message": match.group("msg").strip(),
                }
                code = match.groupdict().get("code")
                if code:
                    item["code"] = code.strip()
                rows.append(item)
                break
    return rows


def read_log(path: str) -> str:
    try:
        data = open(path, "rb").read()
    except OSError:
        return ""
    for encoding in ("utf-8-sig", "gbk", "latin-1"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def sanitized_env(python_dir: str | None = None) -> dict[str, str]:
    env = dict(os.environ)
    env.pop("PYTHONHOME", None)
    if python_dir:
        current = env.get("PATH", "")
        env["PATH"] = python_dir + (os.pathsep + current if current else "")
    return env


def _popen_kwargs() -> dict[str, Any]:
    kwargs: dict[str, Any] = {}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        startup = subprocess.STARTUPINFO()
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startup.wShowWindow = 0  # SW_HIDE
        kwargs["startupinfo"] = startup
    return kwargs


def run_uv4(
    uv4: str,
    project: str,
    flag: str,
    target: str,
    *,
    timeout: float,
    log_path: str | None = None,
    cwd: str | None = None,
    python_dir: str | None = None,
) -> dict[str, Any]:
    if flag not in {*BUILD_FLAGS.values(), FLASH_FLAG}:
        raise DriverError("INVALID_PARAM", f"不支持的 UV4 参数: {flag!r}", risk="project_write")
    if not uv4 or not os.path.isfile(uv4):
        raise DriverError(
            "KEIL_NOT_RUNNING",
            f"未找到 UV4.exe：{uv4!r}",
            risk="project_write",
            next_actions=[{"code": "configure_uv4", "label": "在设置中配置 UV4.exe 路径", "tool": "settings"}],
        )
    if not project or not os.path.isfile(project):
        raise DriverError(
            "INVALID_PARAM",
            f"工程文件不存在：{project!r}",
            risk="project_write",
            next_actions=[{"code": "open_project", "label": "选择已存在的 .uvprojx 工程", "tool": None}],
        )
    if not target:
        raise DriverError("INVALID_PARAM", "缺少 Keil 目标名", risk="project_write")
    own_log = log_path is None
    if log_path is None:
        fd, log_path = tempfile.mkstemp(prefix="ambai-keil-", suffix=".uv4")
        os.close(fd)
    args = [uv4, flag, project, f"-t{target}", "-j0", "-o", log_path]
    started_at = time.monotonic()
    proc: subprocess.Popen[bytes] | None = None
    timed_out = False
    exit_code = -1
    try:
        proc = subprocess.Popen(
            args,
            cwd=cwd or os.path.dirname(os.path.abspath(project)),
            env=sanitized_env(python_dir),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            **_popen_kwargs(),
        )
        try:
            exit_code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            proc.kill()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            exit_code = -1
    finally:
        elapsed = max(0.0, time.monotonic() - started_at)
    log_text = read_log(log_path)
    diagnostics = parse_diagnostics(log_text)
    if flag == FLASH_FLAG and FLASH_FAILURE.search(log_text):
        diagnostics.append({"severity": "error", "message": "UV4 日志报告下载或校验失败"})
    result: dict[str, Any] = {
        "exitCode": exit_code,
        "timedOut": timed_out,
        "logPath": log_path,
        "ownLog": own_log,
        "target": target,
        "flag": flag,
        "elapsedSeconds": round(elapsed, 3),
        "diagnostics": diagnostics,
        "warnings": sum(1 for item in diagnostics if item["severity"] == "warning"),
        "errors": sum(1 for item in diagnostics if item["severity"] == "error"),
        "logTail": log_text[-4000:],
    }
    return result


def uv4_outcome(kind: str, result: dict[str, Any]) -> tuple[bool, str | None]:
    """kind: build|flash。返回 (ok, error_code)。"""
    if result.get("timedOut"):
        return False, "UV4_TIMEOUT"
    code = result.get("exitCode")
    if kind == "flash" and FLASH_FAILURE.search(result.get("logTail") or ""):
        return False, "UV4_FLASH_FAILED"
    if code in (0, 1) and not result.get("errors"):
        return True, None
    return False, "UV4_BUILD_FAILED" if kind == "build" else "UV4_FLASH_FAILED"


def build_project(
    uv4: str,
    project: str,
    target: str,
    *,
    action: str = "build",
    timeout: float = 600.0,
    python_dir: str | None = None,
    log_path: str | None = None,
) -> dict[str, Any]:
    if action not in BUILD_FLAGS:
        raise DriverError("INVALID_PARAM", f"未知构建动作: {action!r}", risk="project_write")
    return run_uv4(uv4, project, BUILD_FLAGS[action], target, timeout=timeout, log_path=log_path, python_dir=python_dir)


def clean_project(uv4: str, project: str, target: str, *, timeout: float = 60.0) -> dict[str, Any]:
    return run_uv4(uv4, project, BUILD_FLAGS["clean"], target, timeout=timeout)


def rebuild_project(uv4: str, project: str, target: str, *, timeout: float = 900.0) -> dict[str, Any]:
    return run_uv4(uv4, project, BUILD_FLAGS["rebuild"], target, timeout=timeout)


def flash_download(
    uv4: str,
    project: str,
    target: str,
    *,
    timeout: float = 120.0,
    python_dir: str | None = None,
    log_path: str | None = None,
) -> dict[str, Any]:
    return run_uv4(uv4, project, FLASH_FLAG, target, timeout=timeout, log_path=log_path, python_dir=python_dir)


def port_open(host: str = "127.0.0.1", port: int = 4823, timeout: float = 0.5) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def channel_health(host: str = "127.0.0.1", port: int = 4823) -> dict[str, Any]:
    return {"host": host, "port": port, "portListening": port_open(host, port)}


def should_recover_channel(before_healthy: bool, after_healthy: bool) -> bool:
    return bool(before_healthy and not after_healthy)


def list_uvision_instances() -> list[dict[str, Any]]:
    """原型：通过 tasklist 枚举 UV4.exe PID（不关闭、不修改用户实例）。"""
    if os.name != "nt":
        return []
    try:
        proc = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq UV4.exe", "/FO", "CSV", "/NH"],
            capture_output=True,
            timeout=5,
            **_popen_kwargs(),
        )
    except (OSError, subprocess.SubprocessError):
        return []
    text = proc.stdout.decode("gbk", errors="replace")
    rows: list[dict[str, Any]] = []
    for line in text.splitlines():
        parts = [part.strip('"') for part in line.split('","')]
        if len(parts) >= 2 and parts[0].lower() == "uv4.exe":
            try:
                rows.append({"pid": int(parts[1]), "name": parts[0]})
            except ValueError:
                continue
    return rows
