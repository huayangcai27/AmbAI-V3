"""UVSOCK 协议帧编解码（32 字节小端头 + 数据区）。

参考 mdk_agent_mcp `mdkdebug/uvsock.py` L7-19/L29-90 的帧结构与命令码：
头部 = m_nTotalLen(4) / m_eCmd(4) / m_nBufLen(4) / cycles(8) / tStamp(8) / m_Id(4)。
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

HEADER = struct.Struct("<IIIQdI")
HEADER_SIZE = HEADER.size  # 32

# 命令码（仅列驱动最小命令集）。
UV_GEN_GET_VERSION = 0x0001
UV_PRJ_GET_CUR_TARGET = 0x1017
UV_DBG_STATUS = 0x2004
UV_DBG_ENTER = 0x2000
UV_DBG_EXIT = 0x2001
UV_DBG_START_EXECUTION = 0x2002
UV_DBG_STOP_EXECUTION = 0x2003
UV_DBG_RESET = 0x2005
UV_DBG_STEP_HLL = 0x2006
UV_DBG_STEP_INTO = 0x2007
UV_DBG_STEP_INSTRUCTION = 0x2008
UV_DBG_STEP_OUT = 0x2009
UV_DBG_CALC_EXPRESSION = 0x200A
UV_DBG_MEM_READ = 0x200B
UV_DBG_EXEC_CMD = 0x2020
UV_CMD_RESPONSE = 0x3000
UV_ASYNC_MSG = 0x4000
UV_DBG_CMD_OUTPUT = 0x5020

# 窗口级校验可能出现的错误编号（参考 docs/PITFALLS.md L107-120）。
BP_ERR_REDEFINITION = 145
BP_ERR_INVALID_ITEM = 72
BP_ERR_ODD_ADDRESS = 57

CMD_NAMES: dict[int, str] = {
    value: name
    for name, value in list(globals().items())
    if name.startswith("UV_") and isinstance(value, int)
}


@dataclass(frozen=True)
class Packet:
    cmd: int
    id: int
    payload: bytes
    total_len: int
    cycles: int = 0
    tstamp: float = 0
    status: int = 0

    def header(self) -> dict[str, int]:
        return {
            "total_len": self.total_len,
            "cmd": self.cmd,
            "buf_len": len(self.payload),
            "cycles": self.cycles,
            "tstamp": self.tstamp,
            "id": self.id,
        }


def pack(cmd: int, payload: bytes = b"", *, id: int = 0, cycles: int = 0, tstamp: int = 0) -> bytes:
    if not 0 <= cmd <= 0xFFFFFFFF:
        raise ValueError("UVSOCK 命令码超出 uint32")
    data = bytes(payload)
    total_len = HEADER_SIZE + len(data)
    return HEADER.pack(total_len, cmd, len(data), cycles, tstamp, id) + data


def unpack_header(raw: bytes) -> tuple[int, int, int, int, int, int]:
    if len(raw) < HEADER_SIZE:
        raise ValueError("UVSOCK 头部不足 32 字节")
    return HEADER.unpack(raw[:HEADER_SIZE])


def unpack_packet(raw: bytes) -> Packet:
    total_len, cmd, buf_len, cycles, tstamp, ident = unpack_header(raw)
    if total_len < HEADER_SIZE or total_len != HEADER_SIZE + buf_len:
        raise ValueError(f"UVSOCK 帧长度不一致: total={total_len} buf={buf_len}")
    if len(raw) < total_len:
        raise ValueError("UVSOCK 帧数据不完整")
    payload = bytes(raw[HEADER_SIZE:total_len])
    return Packet(cmd=cmd, id=ident, payload=payload, total_len=total_len, cycles=cycles, tstamp=tstamp)


def take_packet(buffer: bytearray) -> Packet | None:
    """从流式缓冲取出一个完整帧并消费；不足一帧返回 None。"""
    if len(buffer) < HEADER_SIZE:
        return None
    total_len, cmd, buf_len, cycles, tstamp, ident = unpack_header(bytes(buffer[:HEADER_SIZE]))
    if total_len < HEADER_SIZE or total_len > 4 * 1024 * 1024 or total_len != HEADER_SIZE + buf_len:
        raise ValueError(f"UVSOCK 帧长度不一致: total={total_len} buf={buf_len}")
    if len(buffer) < total_len:
        return None
    payload = bytes(buffer[HEADER_SIZE:total_len])
    del buffer[:total_len]
    return Packet(cmd=cmd, id=ident, payload=payload, total_len=total_len, cycles=cycles, tstamp=tstamp)


def response(packet: Packet) -> Packet:
    """响应数据区先带原请求号和状态码，m_Id 是保留字段，不能用它配对。"""
    if packet.cmd != UV_CMD_RESPONSE or len(packet.payload) < 8:
        raise ValueError("无效的 UVSOCK 响应")
    command, status = struct.unpack_from("<II", packet.payload)
    return Packet(command, packet.id, packet.payload[8:], packet.total_len, packet.cycles, packet.tstamp, status)


def sstr(payload: bytes) -> str:
    if len(payload) < 4:
        raise ValueError("缺少 SSTR 长度")
    length = struct.unpack_from("<I", payload)[0]
    if length > len(payload) - 4:
        raise ValueError("SSTR 数据不完整")
    data = payload[4 : 4 + length].rstrip(b"\0")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("gbk")


def expression_payload(expression: str) -> bytes:
    name = expression.encode("utf-8")
    return struct.pack("<IQI", 0, 0, len(name)) + name


def scalar(payload: bytes) -> int | float:
    # VSET: 类型号后为八字节数值槽，复合对象无可信的标量表示。
    if len(payload) < 12:
        raise ValueError("VSET 数据不完整")
    kind = struct.unpack_from("<I", payload)[0]
    fmt = {1: "I", 2: "b", 3: "B", 4: "i", 5: "I", 6: "h", 7: "H", 8: "i",
           9: "I", 10: "f", 11: "d", 12: "I", 19: "q", 20: "Q"}.get(kind)
    if not fmt:
        raise ValueError(f"无法按标量读取 VSET 类型 {kind}")
    return struct.unpack_from("<" + fmt, payload, 4)[0]
