"""只读核对本机 UVSOCK 的服务进程和当前工程，不根据工程名猜测目录。"""

import ctypes
import os
import re
import socket
import struct
from ctypes import wintypes

from .errors import DriverError


def _process_id(sock: socket.socket) -> int:
    """使用已建立连接的服务端四元组，避免误选同机的另一个 UV4。"""
    server, port = sock.getpeername()
    local, local_port = sock.getsockname()
    if server != "127.0.0.1" or local != "127.0.0.1":
        raise ValueError("仅支持本机 IPv4 连接")
    size = wintypes.DWORD()
    table = ctypes.windll.iphlpapi.GetExtendedTcpTable
    # TCP_TABLE_OWNER_PID_CONNECTIONS (4) → MIB_TCPTABLE_OWNER_PID
    table(None, ctypes.byref(size), False, socket.AF_INET, 4, 0)
    buf = ctypes.create_string_buffer(size.value)
    if table(buf, ctypes.byref(size), False, socket.AF_INET, 4, 0):
        raise OSError("无法读取 TCP 连接表")
    for i in range(struct.unpack_from("<I", buf)[0]):
        state, addr, server_port, peer, client_port, pid = struct.unpack_from("<I4sI4sII", buf, 4 + i * 24)
        if (state == 5 and addr == socket.inet_aton(server) and peer == socket.inet_aton(local)
                and socket.ntohs(server_port & 65535) == port and socket.ntohs(client_port & 65535) == local_port):
            return pid
    raise ValueError("无法识别已连接的 UVSOCK 服务")


def _project_windows(pid: int) -> set[str]:
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = wintypes.HANDLE
    handle = kernel.OpenProcess(0x1000, False, pid)
    if not handle:
        raise OSError("无法查询调试进程")
    try:
        exe = ctypes.create_unicode_buffer(32768)
        length = wintypes.DWORD(len(exe))
        if (not kernel.QueryFullProcessImageNameW(wintypes.HANDLE(handle), 0, exe, ctypes.byref(length))
                or os.path.basename(exe.value).lower() != "uv4.exe"):
            raise ValueError("端口所属进程与 UV4.exe 不符")
    finally:
        kernel.CloseHandle(wintypes.HANDLE(handle))

    user = ctypes.windll.user32
    paths: set[str] = set()

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def inspect(hwnd, _):
        owner = wintypes.DWORD()
        window = wintypes.HWND(hwnd)
        user.GetWindowThreadProcessId(window, ctypes.byref(owner))
        if owner.value == pid:
            title = ctypes.create_unicode_buffer(32768)
            user.GetWindowTextW(window, title, len(title))
            match = re.match(r"^(.+?\.uvprojx?)\s*(?:\*|\s+-|$)", title.value, re.IGNORECASE)
            if match and os.path.isabs(match[1]):
                paths.add(os.path.normcase(os.path.realpath(match[1])))
        return True

    if not user.EnumWindows(inspect, 0):
        raise OSError("无法读取工程窗口")
    return paths


def check_project(sock: socket.socket, project: str) -> None:
    try:
        if os.name != "nt" or not os.path.isabs(project) or not os.path.isfile(project):
            raise ValueError("需要 Windows 下已存在的工程绝对路径")
        if _project_windows(_process_id(sock)) != {os.path.normcase(os.path.realpath(project))}:
            raise ValueError("Keil 窗口当前工程与所选工程不一致，或无法唯一识别工程路径")
    except (ValueError, OSError, struct.error) as err:
        raise DriverError("STATE_CONFLICT", f"无法确认 Keil 工程：{err}", risk="read_only") from err
