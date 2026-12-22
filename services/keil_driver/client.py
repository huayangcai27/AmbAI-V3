"""UVSOCK 客户端：懒连接、命令串行、断线复位、断点/内存/寄存器的结构化读取。

本原型不提供任意命令窗口命令、写内存或写寄存器入口；命令窗口仅由驱动内部用于
BS/BK/BL 断点操作，并执行引用文档要求的窗口级校验（PITFALLS L42-48、L92-120）。
"""

from __future__ import annotations

import re
import socket
import struct
import threading
import time
import uuid
from typing import Any

from . import identity, uvsock
from .contract import action
from .errors import DriverError

_CMD_OUTPUT_LIMIT = 200


def validate_expression(expr: str) -> str:
    """只读变量/表达式白名单：标识符、成员/指针访问、下标、常量、少量运算符。"""
    if not isinstance(expr, str):
        raise DriverError("INVALID_PARAM", "表达式必须是字符串", risk="read_only")
    text = expr.strip()
    if not text or len(text) > 120:
        raise DriverError("INVALID_PARAM", "表达式长度必须在 1..120 之间", risk="read_only")
    if any(ch in text for ch in ";=,{}\"'`#\n\r\t"):
        raise DriverError("INVALID_PARAM", "表达式含不允许的字符", risk="read_only", data={"expression": text})
    if not re.fullmatch(r"[A-Za-z0-9_$.\->\[\]\(\)\*&\s]+", text):
        raise DriverError("INVALID_PARAM", "表达式含不允许的符号", risk="read_only", data={"expression": text})
    if "--" in text or re.search(r"[\w\]\)]\s*\(", text):
        raise DriverError("INVALID_PARAM", "表达式不允许函数调用", risk="read_only", data={"expression": text})
    return text


class UVClient:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 4823,
        *,
        timeout: float = 15.0,
        connect_timeout: float = 2.0,
        idle_timeout: float = 120.0,
    ) -> None:
        self.host = host
        self.port = port
        self.timeout = timeout
        self.connect_timeout = connect_timeout
        self.idle_timeout = idle_timeout
        self._sock: socket.socket | None = None
        self._buffer = bytearray()
        self._lock = threading.RLock()
        self._last_used = 0.0
        self.connection_id = ""
        self.console: list[str] = []
        self._command_status: int | None = None

    # ---- 连接管理 ----

    def _connect(self) -> socket.socket:
        if self.host != "127.0.0.1":
            raise DriverError("INVALID_PARAM", "仅允许连接本机 Keil", risk="read_only")
        try:
            sock = socket.create_connection((self.host, self.port), timeout=self.connect_timeout)
        except ConnectionRefusedError as exc:
            raise DriverError(
                "PORT_CLOSED",
                f"无法连接 UVSOCK（{self.host}:{self.port}）：端口未监听",
                risk="debug_control",
                next_actions=[action("enable_uvsock", "在 Keil 开启 UVSOCK 并重启 Keil")],
                state="disconnected",
            ) from exc
        except (socket.timeout, TimeoutError) as exc:
            raise DriverError(
                "UVSOCK_DISABLED",
                f"连接 UVSOCK（{self.host}:{self.port}）超时：Keil 可能未开启 UVSOCK 或未启动",
                risk="debug_control",
                next_actions=[action("enable_uvsock", "Edit → Configuration → Other：勾选 UVSOCK Enabled，端口 4823，重启 Keil")],
                state="disconnected",
            ) from exc
        except OSError as exc:
            raise DriverError(
                "KEIL_NOT_RUNNING",
                f"无法连接 Keil：{exc}",
                risk="debug_control",
                next_actions=[action("start_keil", "启动 Keil 并打开目标工程")],
                state="disconnected",
            ) from exc
        sock.settimeout(self.timeout)
        self._sock = sock
        self.connection_id = uuid.uuid4().hex
        self._buffer.clear()
        self._last_used = time.monotonic()
        return sock

    def _ensure_connected(self) -> socket.socket:
        now = time.monotonic()
        if self._sock is not None and self.idle_timeout > 0 and now - self._last_used > self.idle_timeout:
            self.reset_connection()
            raise DriverError("KEIL_LOST", "原调试连接已过期，需重新确认目标", risk="read_only",
                              next_actions=[action("reconnect", "重新连接 Keil")], state="disconnected")
        if self._sock is None:
            return self._connect()
        return self._sock

    def reset_connection(self) -> None:
        with self._lock:
            if self._sock is not None:
                try:
                    self._sock.close()
                except OSError:
                    pass
            self._sock = None
            self.connection_id = ""
            self._buffer.clear()

    close = reset_connection

    def _recv_packet(self, timeout: float) -> uvsock.Packet:
        sock = self._ensure_connected()
        deadline = time.monotonic() + timeout
        while True:
            packet = uvsock.take_packet(self._buffer)
            if packet is not None:
                return packet
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise socket.timeout("UVSOCK 响应超时")
            sock.settimeout(remaining)
            chunk = sock.recv(65536)
            if not chunk:
                raise ConnectionResetError("UVSOCK 连接被关闭")
            self._buffer.extend(chunk)

    def _request(
        self,
        cmd: int,
        payload: bytes = b"",
        *,
        timeout: float | None = None,
        accept: tuple[int, ...] = (0,),
    ) -> uvsock.Packet:
        wait = self.timeout if timeout is None else timeout
        with self._lock:
            try:
                sock = self._ensure_connected()
                sock.settimeout(wait)
                sock.sendall(uvsock.pack(cmd, payload))
                deadline = time.monotonic() + wait
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise socket.timeout("等待命令响应超时")
                    packet = self._recv_packet(remaining)
                    if packet.cmd != uvsock.UV_CMD_RESPONSE:
                        self._record_async(packet)
                        continue
                    response = uvsock.response(packet)
                    if response.cmd != cmd:
                        continue
                    self._last_used = time.monotonic()
                    if response.status not in accept:
                        raise DriverError("STATE_CONFLICT", f"Keil 拒绝命令 0x{cmd:04X}，状态 {response.status}",
                                          risk="debug_control", diagnostics={"status": response.status})
                    return response
            except DriverError:
                raise
            except ValueError as exc:
                self.reset_connection()
                raise DriverError("PARSE_FAILED", str(exc), risk="read_only") from exc
            except (socket.timeout, TimeoutError) as exc:
                diagnostics = self._timeout_diagnostics(cmd)
                self.reset_connection()
                raise DriverError(
                    "UVSOCK_TIMEOUT",
                    f"UVSOCK 命令 0x{cmd:04X} 超时（{wait:.1f}s）",
                    risk="debug_control",
                    next_actions=[
                        action("reset_connection", "复位 UVSOCK 连接后重试"),
                        action("check_keil_dialog", "查看并关闭 Keil 模态对话框"),
                    ],
                    diagnostics=diagnostics,
                    state="error",
                ) from exc
            except (ConnectionResetError, BrokenPipeError, OSError) as exc:
                self.reset_connection()
                raise DriverError(
                    "KEIL_LOST",
                    f"UVSOCK 连接中断：{exc}",
                    risk="debug_control",
                    next_actions=[action("reconnect", "重新连接 Keil（确认 Keil 仍在运行）")],
                    state="disconnected",
                ) from exc

    def _timeout_diagnostics(self, cmd: int) -> dict[str, Any]:
        return {
            "cmd": f"0x{cmd:04X}",
            "cmdName": uvsock.CMD_NAMES.get(cmd, "UNKNOWN"),
            "host": self.host,
            "port": self.port,
        }

    def _append_console(self, text: str) -> None:
        if not text:
            return
        self.console.extend(text.splitlines())
        if len(self.console) > _CMD_OUTPUT_LIMIT:
            # 截掉开头可能漏掉原有断点或命令错误，不能再据此判断是否可清理。
            self.reset_connection()
            self.clear_console()
            raise DriverError("BP_PARSE_OR_REJECTED", "命令窗口输出过多，无法确定完整断点列表", risk="debug_control",
                              next_actions=[action("check_breakpoints", "请在 Keil 核对断点列表和目标状态")])

    def _record_async(self, packet: uvsock.Packet) -> None:
        if packet.cmd == uvsock.UV_DBG_CMD_OUTPUT:
            self._append_console(uvsock.sstr(packet.payload))
        elif packet.cmd == uvsock.UV_ASYNC_MSG and len(packet.payload) >= 8:
            # 普通异步通知不作为停止原因，也不混入 BL 表，仅保留明确的窗口错误。
            text = packet.payload[8:].decode("utf-8", errors="replace").replace("\0", "")
            if self._window_errors(text):
                self._append_console(text)

    def read_console_output(self) -> list[str]:
        return list(self.console)

    def clear_console(self) -> None:
        self.console.clear()

    # ---- 基础查询 ----

    def get_version(self, *, timeout: float | None = None) -> str:
        packet = self._request(uvsock.UV_GEN_GET_VERSION, timeout=timeout)
        if len(packet.payload) >= 4:
            value = struct.unpack("<I", packet.payload[:4])[0]
            return f"0x{value:08X}"
        if not packet.payload:
            raise DriverError("PARSE_FAILED", "Keil 返回空版本信息", risk="read_only")
        return packet.payload.hex()

    def verify_target(self, project: str, target: str, connection_id: str | None) -> str:
        sock = self._ensure_connected()
        if connection_id is not None and connection_id != self.connection_id:
            raise DriverError("STATE_CONFLICT", "Keil 连接已更换，请重新确认授权", risk="read_only")
        identity.check_project(sock, project)
        packet = self._request(uvsock.UV_PRJ_GET_CUR_TARGET)
        try:
            current = uvsock.sstr(packet.payload)
        except ValueError as exc:
            raise DriverError("PARSE_FAILED", "无法识别 Keil 当前目标", risk="read_only") from exc
        if not target or current != target:
            raise DriverError("STATE_CONFLICT", f"Keil 当前目标 {current!r} 与所选目标 {target!r} 不一致", risk="read_only")
        return self.connection_id

    def get_status(self, timeout: float | None = None) -> str:
        # UV_DBG_STATUS 的成功响应在载荷低字节返回 0/1，不能把非空载荷当成暂停。
        packet = self._request(uvsock.UV_DBG_STATUS, timeout=timeout, accept=(0, 6, 11, 12))
        if packet.status:
            return {6: "inactive", 11: "running", 12: "paused"}[packet.status]
        if not packet.payload or packet.payload[0] not in (0, 1):
            raise DriverError("PARSE_FAILED", "Keil 返回未知的执行状态", risk="read_only")
        return "running" if packet.payload[0] else "paused"

    # ---- 调试会话与运行控制 ----

    def enter_debug(self) -> None:
        self._request(uvsock.UV_DBG_ENTER, timeout=max(self.timeout, 30.0))

    def wait_debugging(self, timeout: float = 6.0) -> str | None:
        deadline = time.monotonic() + timeout
        seen = False
        while time.monotonic() < deadline:
            status = self.get_status(max(0.01, deadline - time.monotonic()))
            if seen and status in ("running", "paused"):
                return status
            seen = status in ("running", "paused")
            time.sleep(0.1)
        return None

    def exit_debug(self) -> None:
        self._request(uvsock.UV_DBG_EXIT)
        self._wait_status("inactive")

    def _wait_status(self, expected: str) -> None:
        # 暂停和单步会异步生效。状态 11 只表示命令已接收且目标仍在运行。
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            if self.get_status(max(0.01, deadline - time.monotonic())) == expected:
                return
            time.sleep(0.05)
        raise DriverError("STATE_CONFLICT", "Keil 未确认完成操作，请检查目标当前状态", risk="debug_control")

    def run(self) -> None:
        self._request(uvsock.UV_DBG_START_EXECUTION, accept=(0, 11))

    def pause(self) -> None:
        self._request(uvsock.UV_DBG_STOP_EXECUTION, accept=(0, 11, 12))
        self._wait_status("paused")

    def reset_target(self) -> None:
        self._request(uvsock.UV_DBG_RESET)

    def step(self, kind: str = "instruction") -> None:
        mapping = {
            "hll": uvsock.UV_DBG_STEP_HLL,
            "into": uvsock.UV_DBG_STEP_INTO,
            "instruction": uvsock.UV_DBG_STEP_INSTRUCTION,
            "out": uvsock.UV_DBG_STEP_OUT,
        }
        if kind not in mapping:
            raise DriverError("INVALID_PARAM", f"未知单步类型: {kind!r}", risk="debug_control")
        self._request(mapping[kind], accept=(0, 11, 12))
        self._wait_status("paused")

    # ---- 命令窗口（仅内部断点操作）与断点 ----

    def _exec_payload(self, command: str) -> bytes:
        raw = command.encode("utf-8") + b"\0"
        if len(raw) > 256:
            raise DriverError("INVALID_PARAM", "命令窗口命令过长", risk="debug_control")
        # EXECCMD 先留 flags 和 7 个保留字，再写含终止符的 SSTR。
        return struct.pack("<32xI256s", len(raw), raw)

    def _drain_output(self, seconds: float) -> None:
        # 命令行和窗口级错误可能晚于主响应到达，保留半帧等待下次读取。
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                packet = self._recv_packet(max(0.001, deadline - time.monotonic()))
                self._record_async(packet)
            except socket.timeout:
                return
            except (ValueError, OSError) as exc:
                self.reset_connection()
                raise DriverError("KEIL_LOST", "读取命令输出时连接异常", risk="debug_control",
                                  next_actions=[action("reconnect", "重新确认 Keil 会话")]) from exc

    def exec_command(self, command: str, *, timeout: float | None = None) -> str:
        if not re.fullmatch(r"(BS|BK|BL)(\s+[^\r\n]{0,180})?", command):
            raise DriverError("INVALID_PARAM", "驱动内部只允许 BS/BK/BL 断点命令", risk="debug_control")
        self.clear_console()
        packet = self._request(
            uvsock.UV_DBG_EXEC_CMD,
            self._exec_payload(command),
            timeout=timeout,
            accept=(0, 19, 22) if command.startswith("BS ") else (0, 23) if command.startswith("BK ") else (0,),
        )
        self._drain_output(0.18)
        direct = packet.payload.rstrip(b"\x00").decode("utf-8", errors="replace").strip()
        # BS 成功可能携带二进制结构，禁止将其当作命令输出或断点表。
        if not all(line.isprintable() for line in direct.splitlines()) and not direct.startswith("***"):
            direct = ""
        self._command_status = packet.status
        return "\n".join([direct, *self.console]).strip()

    def _window_errors(self, text: str) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        for match in re.finditer(r"\*{3}\s*error\s+(\d+)\s*:?\s*([^\r\n]*)", text, re.IGNORECASE):
            found.append({"number": int(match.group(1)), "text": match.group(2).strip()})
        return found

    def exec_command_checked(self, command: str, *, allow_codes: set[int] | None = None) -> str:
        allow = allow_codes or set()
        text = self.exec_command(command)
        errors = self._window_errors(text)
        remaining = [item for item in errors if item["number"] not in allow]
        if remaining:
            raise DriverError(
                "BP_PARSE_OR_REJECTED",
                "Keil 命令窗口拒绝了断点操作：" + "；".join(f"error {e['number']}: {e['text']}" for e in remaining),
                risk="debug_control",
                next_actions=[action("list_breakpoints", "查看当前断点或观察点列表")],
                diagnostics={"console": self.console[-20:], "errors": errors, "command": command},
                state="debugging",
            )
        return text

    def parse_breakpoint_table(self, text: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        pattern = re.compile(
            r"^\s*(\d+)\s*:\s*\((E|D|A(?:\s+[RW]+)?)\s+(?:[A-Za-z]:\s*)?(0x[0-9A-Fa-f]+)[^)]*\)\s*'([^']*)'"
            r"(?:,\s*CNT=(\d+))?(?:,\s*(enabled|disabled))?",
            re.IGNORECASE,
        )
        unparsed = False
        for line in text.replace("\x00", "").splitlines():
            stripped = line.strip()
            if (not stripped or stripped.startswith("***") or stripped.lower().startswith("error")
                    or stripped.lstrip("> ").lower() == "bl"):
                continue
            match = pattern.match(line)
            if match:
                rows.append(
                    {
                        "number": int(match.group(1)),
                        "type": "execute" if match.group(2).upper() == "E" else "data",
                        "address": match.group(3).lower(),
                        "location": match.group(4),
                        "cntRaw": int(match.group(5)) if match.group(5) is not None else None,
                        "enabled": (match.group(6) or "enabled").lower() != "disabled",
                        "raw": stripped,
                    }
                )
            else:
                unparsed = True
        if unparsed:
            raise DriverError(
                "BP_PARSE_OR_REJECTED",
                "无法解析 Keil 命令窗口的断点输出",
                risk="debug_control",
                next_actions=[action("list_breakpoints", "重新读取断点列表")],
                diagnostics={"console": self.console[-20:]},
                state="debugging",
            )
        return rows

    def list_breakpoints(self) -> list[dict[str, Any]]:
        text = self.exec_command_checked("BL")
        return self.parse_breakpoint_table(text)

    def set_breakpoint(self, location: str, *, hardware: bool = False) -> dict[str, Any]:
        if not isinstance(location, str) or not re.fullmatch(r"(0x[0-9A-Fa-f]+|[A-Za-z_]\w*(?::\d+)?)", location.strip()):
            raise DriverError("INVALID_PARAM", "断点位置必须是函数名、文件:行或十六进制地址", risk="debug_control")
        target = location.strip()
        # µVision 的模块行号是 \module\line；对外工具仍接收 module:line。
        name, sep, line = target.partition(":")
        symbol = f"\\{name}\\{line}" if sep else target
        command = f"BS {symbol}"
        output = self.exec_command_checked(command, allow_codes={uvsock.BP_ERR_REDEFINITION})
        already_exists = self._command_status == 19 or any(
            e["number"] == uvsock.BP_ERR_REDEFINITION for e in self._window_errors(output))
        rows = self.list_breakpoints()
        for row in rows:
            item = row["location"]
            by_line = False
            if sep and item.endswith("\\" + line):
                path = item.rsplit("\\", 1)[0].strip("()").replace("/", "\\")
                by_line = path.split("\\")[-1].split(".")[0].casefold() == name.casefold()
            if (row["type"] == "execute" and row["enabled"] and
                    (item == target or by_line or (target.startswith("0x") and int(row["address"], 16) == int(target, 16)))):
                if already_exists:
                    row["alreadyExists"] = True
                return row
        raise DriverError(
            "BP_PARSE_OR_REJECTED",
            f"Keil 未在断点列表中返回 {target}",
            risk="debug_control",
            next_actions=[action("list_breakpoints", "查看当前断点列表")],
            diagnostics={"console": self.console[-20:]},
            state="debugging",
        )

    def clear_breakpoint(self, identifier: int | str) -> dict[str, Any]:
        if isinstance(identifier, int):
            if identifier < 0:
                raise DriverError("INVALID_PARAM", "断点编号不能为负", risk="debug_control")
            arg = str(identifier)
        elif isinstance(identifier, str) and re.fullmatch(r"0x[0-9A-Fa-f]+", identifier):
            arg = identifier
        else:
            raise DriverError("INVALID_PARAM", "清除断点需要 Keil 编号（整数）或十六进制地址", risk="debug_control")
        text = self.exec_command_checked(f"BK {arg}", allow_codes={uvsock.BP_ERR_INVALID_ITEM})
        errors = self._window_errors(text)
        if any(item["number"] == uvsock.BP_ERR_INVALID_ITEM for item in errors):
            raise DriverError(
                "BP_NOT_FOUND",
                "Keil 返回 error 72：断点/观察点编号无效",
                risk="debug_control",
                next_actions=[action("list_breakpoints", "刷新断点列表后重试")],
                diagnostics={"console": self.console[-20:]},
                state="debugging",
            )
        rows = self.list_breakpoints()
        if any(row["number"] == identifier or (arg.startswith("0x") and int(row["address"], 16) == int(arg, 16)) for row in rows):
            raise DriverError("BP_PARSE_OR_REJECTED", "清除后 Keil 仍列出该断点", risk="debug_control",
                              next_actions=[action("list_breakpoints", "请在 Keil 核对断点")])
        return {"cleared": arg, "breakpoints": rows}

    # ---- 只读调试数据 ----

    def read_variable(self, expression: str) -> dict[str, Any]:
        expr = validate_expression(expression)
        packet = self._request(uvsock.UV_DBG_CALC_EXPRESSION, uvsock.expression_payload(expr))
        try:
            return {"expression": expr, "value": str(uvsock.scalar(packet.payload))}
        except ValueError as exc:
            raise DriverError("PARSE_FAILED", f"无法读取 {expr}：{exc}", risk="read_only", state="debugging") from exc

    def read_memory(self, address: int, length: int) -> dict[str, Any]:
        if not isinstance(address, int) or address < 0 or address > 0xFFFFFFFF:
            raise DriverError("INVALID_PARAM", "内存地址必须是 0..0xFFFFFFFF 的整数", risk="read_only")
        if not isinstance(length, int) or not 1 <= length <= 65536:
            raise DriverError("INVALID_PARAM", "读取长度必须在 1..65536 字节之间", risk="read_only")
        if address + length - 1 > 0xFFFFFFFF:
            raise DriverError("INVALID_PARAM", "读取范围越过地址空间上限", risk="read_only")
        data = bytearray()
        offset = 0
        while offset < length:
            chunk = min(16384, length - offset)
            packet = self._request(
                uvsock.UV_DBG_MEM_READ,
                struct.pack("<QI", address + offset, chunk),
            )
            raw = packet.payload
            if len(raw) < 24:
                raise DriverError("PARSE_FAILED", "Keil 返回的 AMEM 头不完整", risk="read_only")
            received, count, _, errors = struct.unpack_from("<QIQI", raw)
            if received != address + offset or errors or count != chunk or len(raw) < 24 + chunk:
                raise DriverError(
                    "PARSE_FAILED",
                    "Keil 内存响应地址、长度或错误标志异常",
                    risk="read_only",
                    next_actions=[action("retry_read", "暂停后减小读取长度重试")],
                    diagnostics={"address": f"0x{address + offset:08X}", "expected": chunk, "actual": len(raw)},
                    state="debugging",
                )
            data.extend(raw[24:24 + chunk])
            offset += chunk
        return {"address": f"0x{address:08X}", "length": length, "bytes": data.hex()}

    def read_registers(self) -> dict[str, Any]:
        # 核心寄存器用只读标量表达式，避免把二进制寄存器表误当文本。
        registers: list[dict[str, Any]] = []
        for name, alias in (("PC", "R15"), ("LR", "R14"), ("SP", "R13")):
            for expr in (name, alias):
                try:
                    value = int(self.read_variable(expr)["value"])
                except DriverError as err:
                    if err.error_code not in ("STATE_CONFLICT", "PARSE_FAILED"):
                        raise
                    continue
                except ValueError:
                    continue
                registers.append({"name": name, "value": f"0x{value & 0xFFFFFFFF:08X}"})
                break
        if not registers or self.get_status() != "paused":
            raise DriverError("PARSE_FAILED", "无法取得已暂停目标的核心寄存器", risk="read_only", state="debugging")
        return {"registers": registers}
