"""阶段 1 测试：UVSOCK 帧、驱动方法分发、断点/寄存器/内存解析、统一封套。"""

from __future__ import annotations

import io
import json
import socket
import struct
import sys
from pathlib import Path

import pytest

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE / "services"))

from keil_driver import builder, contract, identity, uvsock  # noqa: E402
from keil_driver.client import UVClient, validate_expression  # noqa: E402
from keil_driver.errors import DriverError  # noqa: E402
from keil_driver.main import KeilDriver, METHOD_RISK, serve  # noqa: E402


@pytest.mark.parametrize("failure,code", [(ConnectionRefusedError, "PORT_CLOSED"), (socket.timeout, "UVSOCK_DISABLED")])
def test_uvsock_only_at_connection(monkeypatch, failure, code):
    calls = []

    def unavailable(address, timeout):
        calls.append(address)
        raise failure()

    monkeypatch.setattr(socket, "create_connection", unavailable)
    monkeypatch.setattr(builder, "list_uvision_instances", lambda: [])
    driver = KeilDriver()
    assert driver.dispatch("status", {})["ok"]
    assert not calls
    result = driver.dispatch("connect", {})
    contract.validate_envelope(result)
    assert calls == [("127.0.0.1", 4823)]
    assert result["error_code"] == code
    assert "UVSOCK Enabled" in result["message"] and "4823" in result["message"]
    assert result["state"] == "disconnected"


# ---------- UVSOCK 帧 ----------


def test_uvsock_pack_unpack_and_stream():
    raw = uvsock.pack(uvsock.UV_DBG_ENTER, b"abc", id=7, tstamp=9)
    assert len(raw) == 32 + 3
    packet = uvsock.unpack_packet(raw)
    assert packet.cmd == uvsock.UV_DBG_ENTER
    assert packet.id == 7 and packet.tstamp == 9
    assert packet.payload == b"abc"
    assert uvsock.HEADER_SIZE == 32

    buf = bytearray(raw[:10])
    assert uvsock.take_packet(buf) is None
    buf.extend(raw[10:])
    taken = uvsock.take_packet(buf)
    assert taken is not None and taken.payload == b"abc"
    assert len(buf) == 0

    bad = bytearray(uvsock.pack(uvsock.UV_DBG_CALC_EXPRESSION, b"x"))
    bad[0:4] = (999).to_bytes(4, "little")
    with pytest.raises(ValueError):
        uvsock.take_packet(bad)


# ---------- 表达式白名单与断点解析 ----------


def test_validate_expression_whitelist():
    assert validate_expression(" g_var ") == "g_var"
    assert validate_expression("p->rx.count") == "p->rx.count"
    assert validate_expression("arr[2]") == "arr[2]"
    assert validate_expression("(uint32_t)value") == "(uint32_t)value"
    for bad in ["x = 1", "foo()", "a;b", "a,b", "'c'", "", "x" * 121, "a\nb"]:
        with pytest.raises(DriverError) as err:
            validate_expression(bad)
        assert err.value.error_code == "INVALID_PARAM"


def test_parse_breakpoint_table_and_errors():
    client = UVClient()
    rows = client.parse_breakpoint_table(
        "0: (E 0x08003320) 'uart_poll', CNT=1, enabled\n1: (D 0x20000000) 'g_buf', CNT=0, disabled\n"
    )
    assert rows[0] == {
        "number": 0,
        "type": "execute",
        "address": "0x08003320",
        "location": "uart_poll",
        "cntRaw": 1,
        "enabled": True,
        "raw": "0: (E 0x08003320) 'uart_poll', CNT=1, enabled",
    }
    assert rows[1]["type"] == "data" and rows[1]["enabled"] is False
    with pytest.raises(DriverError) as err:
        client.parse_breakpoint_table("0: ??? unknown format")
    assert err.value.error_code == "BP_PARSE_OR_REJECTED"
    assert err.value.next_actions


def test_window_errors_detect_codes():
    client = UVClient()
    errors = client._window_errors("BS foo\n*** error 145: Redefinition: item already exists\n*** error 72: invalid item number")
    assert [e["number"] for e in errors] == [145, 72]


# ---------- 假客户端 + 驱动分发 ----------


class FakeClient:
    def __init__(self, host="127.0.0.1", port=4823):
        self.host = host
        self.port = port
        self.calls: list[tuple] = []
        self.breakpoints = [{"number": 0, "type": "execute", "address": "0x08000100", "location": "main", "cntRaw": 1, "enabled": True, "raw": "0: (E 0x08000100) 'main', CNT=1, enabled"}]
        self.closed = False
        self.status = "inactive"
        self.connection = "mock-1"

    def verify_target(self, project, target, connection_id):
        if target != "APP" or connection_id not in (None, self.connection):
            raise DriverError("STATE_CONFLICT", "目标或连接不符")
        return self.connection

    def get_status(self):
        return self.status

    def get_version(self):
        self.calls.append(("get_version",))
        return "0x01020304"

    def enter_debug(self):
        self.status = "paused"
        self.calls.append(("enter_debug",))

    def wait_debugging(self, timeout=6.0):
        self.calls.append(("wait_debugging", timeout))
        return self.status

    def exit_debug(self):
        self.status = "inactive"
        self.calls.append(("exit_debug",))

    def run(self):
        self.status = "running"
        self.calls.append(("run",))

    def pause(self):
        self.status = "paused"
        self.calls.append(("pause",))

    def reset_target(self):
        self.calls.append(("reset_target",))

    def step(self, kind="instruction"):
        self.calls.append(("step", kind))

    def set_breakpoint(self, location, hardware=False):
        self.calls.append(("set_breakpoint", location, hardware))
        return {"number": 1, "type": "execute", "address": "0x08000200", "location": location, "cntRaw": 0, "enabled": True, "raw": ""}

    def clear_breakpoint(self, identifier):
        self.calls.append(("clear_breakpoint", identifier))
        return {"cleared": str(identifier), "breakpoints": []}

    def list_breakpoints(self):
        self.calls.append(("list_breakpoints",))
        return list(self.breakpoints)

    def read_variable(self, expression):
        self.calls.append(("read_variable", expression))
        return {"expression": expression, "value": "42"}

    def read_memory(self, address, length):
        self.calls.append(("read_memory", address, length))
        return {"address": f"0x{address:08X}", "length": length, "bytes": "00" * length}

    def read_registers(self):
        self.calls.append(("read_registers",))
        return {"registers": [{"name": "R0", "value": "0x00000001"}]}

    def close(self):
        self.closed = True


def make_driver(monkeypatch, fake=None):
    client = fake or FakeClient()
    driver = KeilDriver(uv4="UV4.exe", client_factory=lambda **_: client)
    return driver, client


def test_driver_flow_envelopes(monkeypatch, tmp_path):
    driver, client = make_driver(monkeypatch)
    result = driver.dispatch("startup", {})
    contract.validate_envelope(result)
    assert result["ok"] is True and result["data"]["protocol"] == 1

    # 未启用 UVSOCK 时，UV4 仍应可用，且不会因为编译伪造连接状态。
    with monkeypatch.context() as offline:
        offline.setattr(builder, "build_project", lambda *a, **kw: {"exitCode": 0})
        result = driver.dispatch("build", {"project": "x.uvprojx", "target": "APP"})
        contract.validate_envelope(result)
        assert result["ok"] and result["state"] == "disconnected" and not client.calls

    connected = driver.dispatch("connect", {})
    contract.validate_envelope(connected)
    assert connected["ok"] is True and connected["data"]["uvsockVersionHex"] == "0x01020304"
    assert driver.sm.state == "ready"

    log_file = tmp_path / "build.uv4"
    log_file.write_text("main.c(3): warning:  #177-D: unused\n", encoding="utf-8")
    monkeypatch.setattr(
        builder,
        "build_project",
        lambda *a, **k: {
            "exitCode": 0,
            "timedOut": False,
            "logPath": str(log_file),
            "target": "APP",
            "flag": "-b",
            "elapsedSeconds": 0.1,
            "diagnostics": builder.parse_diagnostics(log_file.read_text(encoding="utf-8")),
            "warnings": 1,
            "errors": 0,
            "logTail": "warn",
        },
    )
    built = driver.dispatch("build", {"project": str(tmp_path / "Demo.uvprojx"), "target": "APP"})
    contract.validate_envelope(built)
    assert built["ok"] is True and built["risk"] == "project_write" and built["state"] == "ready"
    log = driver.dispatch("readBuildLog", {})
    contract.validate_envelope(log)
    assert log["ok"] is True and "unused" in log["data"]["text"]

    # 构建失败 → UV4_BUILD_FAILED + next_actions。
    monkeypatch.setattr(
        builder,
        "build_project",
        lambda *a, **k: {"exitCode": 2, "timedOut": False, "logPath": str(log_file), "target": "APP", "flag": "-b", "elapsedSeconds": 0.1, "diagnostics": [], "warnings": 0, "errors": 1, "logTail": ""},
    )
    failed = driver.dispatch("build", {"project": "Demo.uvprojx", "target": "APP", "action": "rebuild"})
    contract.validate_envelope(failed)
    assert failed["ok"] is False and failed["error_code"] == "UV4_BUILD_FAILED"
    assert failed["risk"] == "project_write" and failed["next_actions"]

    # 烧录超时 → UV4_TIMEOUT，状态进入 error。
    monkeypatch.setattr(
        builder,
        "flash_download",
        lambda *a, **k: {"exitCode": -1, "timedOut": True, "logPath": str(log_file), "target": "APP", "flag": "-f", "elapsedSeconds": 1.0, "diagnostics": [], "warnings": 0, "errors": 0, "logTail": ""},
    )
    flash_failed = driver.dispatch("flash", {"project": "Demo.uvprojx", "target": "APP"})
    contract.validate_envelope(flash_failed)
    assert flash_failed["ok"] is False and flash_failed["error_code"] == "UV4_TIMEOUT"
    assert flash_failed["state"] == "error"
    driver.dispatch("connect", {})

    binding = {"project": str(tmp_path / "Demo.uvprojx"), "target": "APP", "connectionId": "mock-1"}
    assert not driver.dispatch("enterDebug", {})["ok"]
    assert not driver.dispatch("enterDebug", {**binding, "target": "IAP"})["ok"]
    assert ("enter_debug",) not in client.calls
    entered = driver.dispatch("enterDebug", binding)
    contract.validate_envelope(entered)
    assert entered["ok"] is True and entered["state"] == "debugging"
    assert driver.sm.substate == "paused"

    var = driver.dispatch("readVariable", {"expression": "g_count"})
    contract.validate_envelope(var)
    assert var["ok"] is True and var["data"]["value"] == "42"
    mem = driver.dispatch("readMemory", {"address": "0x20000000", "length": 4})
    contract.validate_envelope(mem)
    assert mem["ok"] is True and mem["risk"] == "read_only"

    bp = driver.dispatch("setBreakpoint", {"location": "main"})
    contract.validate_envelope(bp)
    assert bp["ok"] is True and bp["data"]["breakpoint"]["location"] == "main"
    listed = driver.dispatch("listBreakpoints", {})
    contract.validate_envelope(listed)
    assert listed["ok"] is True and listed["data"]["breakpoints"]
    cleared = driver.dispatch("clearBreakpoint", {"identifier": 1})
    assert cleared["ok"] is True

    ran = driver.dispatch("run", {})
    assert ran["ok"] is True and driver.sm.substate == "running"
    paused_read = driver.dispatch("readVariable", {"expression": "g_count"})
    contract.validate_envelope(paused_read)
    assert paused_read["ok"] is False and paused_read["error_code"] == "STATE_CONFLICT"
    assert driver.dispatch("pause", {})["ok"] is True

    exited = driver.dispatch("exitDebug", {})
    assert exited["ok"] is True and driver.sm.state == "ready"

    unknown = driver.dispatch("execCommand", {"command": "anything"})
    contract.validate_envelope(unknown)
    assert unknown["ok"] is False and unknown["error_code"] == "INVALID_PARAM"
    assert not hasattr(driver, "_m_execCommand")
    assert client.calls


def test_serve_json_lines_and_invalid_request(monkeypatch):
    driver, _ = make_driver(monkeypatch)
    lines = "\n".join(
        [
            json.dumps({"id": 1, "method": "startup", "params": {}}),
            "not json",
            json.dumps({"id": 2, "method": "status"}),
            json.dumps({"id": 3, "method": "shutdown"}),
        ]
    )
    out = io.StringIO()
    serve(io.StringIO(lines), out, driver)
    rows = [json.loads(line) for line in out.getvalue().splitlines()]
    assert [row["id"] for row in rows] == [1, None, 2, 3]
    for row in rows:
        request_id = row.pop("id")
        assert request_id in (1, 2, 3, None)
        contract.validate_envelope(row)
    assert rows[0]["ok"] is True
    assert rows[1]["ok"] is False and rows[1]["error_code"] == "INVALID_PARAM"
    assert rows[2]["ok"] is True
    assert rows[3]["ok"] is True and rows[3]["data"]["shutdown"] is True
    assert driver._shutdown is True


def test_no_write_memory_or_arbitrary_command_methods():
    forbidden = {"writeMemory", "writeRegister", "writeVariable", "execCommand", "command"}
    assert forbidden.isdisjoint(set(METHOD_RISK))
    assert METHOD_RISK["build"][0] == "project_write"
    assert METHOD_RISK["flash"][0] == "hardware_write"
    assert METHOD_RISK["enterDebug"][1] == "keil.enter_debug"
    assert METHOD_RISK["readVariable"][0] == "read_only"


def test_target_revalidation_and_real_stop_status(monkeypatch, tmp_path):
    driver, client = make_driver(monkeypatch)
    binding = {"project": str(tmp_path / "Board.uvprojx"), "target": "APP"}
    conn = driver.dispatch("connect", binding)
    assert conn["ok"] and conn["data"]["connectionId"] == "mock-1"
    assert driver.dispatch("enterDebug", {**binding, "connectionId": "mock-1"})["ok"]
    assert driver.dispatch("run", {})["ok"]
    client.status = "paused"
    assert driver.dispatch("status", {})["data"]["keil"]["substate"] == "paused"
    client.connection = "mock-2"
    denied = driver.dispatch("readVariable", {"expression": "counter"})
    assert not denied["ok"] and ("read_variable", "counter") not in client.calls
    assert driver.sm.state == "error"


class Wire:
    """受控帧序列，禁止任何真实 TCP 连接。"""
    def __init__(self, frames):
        self.frames = iter(frames)
        self.sent = []

    def settimeout(self, _):
        pass

    def sendall(self, data):
        self.sent.append(uvsock.unpack_packet(data))

    def recv(self, _):
        frame = next(self.frames, None)
        if frame is None:
            raise socket.timeout()
        return frame

    def close(self):
        pass


def reply(cmd, payload=b"", status=0):
    return uvsock.pack(0x3000, struct.pack("<II", cmd, status) + payload)


def test_tcp_frame_routing_and_values(monkeypatch):
    frames = [
        reply(1, b"stale") + reply(0x2004, b"\x01"),
        reply(0x2004, b"\0"),
        reply(0x2004, b"\x01", 6),
        reply(0x2004, b"\x09"),
        reply(0x200A, struct.pack("<IQI", 5, 42, 0)),
        reply(0x200B, struct.pack("<QIQI", 0x20000000, 4, 0, 0) + b"\x45\x23\x00\x00"),
        reply(0x200B, struct.pack("<QIQI", 0x20000004, 4, 0, 0) + b"\0" * 4),
        reply(0x1017, struct.pack("<I", 4) + b"APP\0"),
    ]
    client = UVClient(idle_timeout=0)
    client._sock = wire = Wire(frames)
    client.connection_id = "first"
    assert client.get_status() == "running"
    assert wire.sent[0].cmd == 0x2004
    assert client.get_status() == "paused"
    assert client.get_status() == "inactive"
    with pytest.raises(DriverError, match="未知"):
        client.get_status()
    assert client.read_variable("counter")["value"] == "42"
    assert wire.sent[-1].payload == struct.pack("<IQI", 0, 0, 7) + b"counter"
    assert client.read_memory(0x20000000, 4)["bytes"] == "45230000"
    assert wire.sent[-1].payload == struct.pack("<QI", 0x20000000, 4)
    with pytest.raises(DriverError, match="内存响应"):
        client.read_memory(0x20000000, 4)
    monkeypatch.setattr("keil_driver.identity.check_project", lambda sock, project: None)
    assert client.verify_target("test.uvprojx", "APP", "first") == "first"
    with pytest.raises(DriverError, match="连接已更换"):
        client.verify_target("test.uvprojx", "APP", "second")


def test_wire_breakpoint_command(monkeypatch):
    client = UVClient()
    encoded = client._exec_payload("BL")
    assert len(encoded) == 292 and encoded[32:39] == b"\x03\0\0\0BL\0"
    commands = []

    def invoke(command, **_):
        commands.append(command)
        return r"0: (E 0x08003320) '..\main.c\77', CNT=1, enabled" if command == "BL" else ""

    monkeypatch.setattr(client, "exec_command_checked", invoke)
    assert client.set_breakpoint("main:77")["address"] == "0x08003320"
    assert commands == [r"BS \main\77", "BL"]
    with pytest.raises(DriverError, match="清除后"):
        client.clear_breakpoint(0)
    with pytest.raises(DriverError):
        validate_expression("counter--")


def test_wire_async_output_and_ownership():
    def console(line):
        return uvsock.pack(0x5020, struct.pack("<I", len(line)) + line)

    first = b"0: (E 0x08003320) '(..\\main.c)\\77', CNT=1, enabled"
    second = b"3: (A WR 0x20000000 len=1) '0x20000000', CNT=1, enabled"
    client = UVClient(idle_timeout=0)
    # BS 报重复后，即使首次 BL 未见该行，后续也不可把它当作自建断点。
    client._sock = wire = Wire([
        reply(0x2020, status=19), None,
        console(first) + reply(0x2020) + console(second), None,
        reply(0x2020) + uvsock.pack(0x4000, struct.pack("<II", 0x2020, 0) + b"*** error 72: invalid item"), None,
    ])
    assert client.set_breakpoint("main:77")["alreadyExists"] is True
    assert wire.sent[0].payload[36:].rstrip(b"\0") == b"BS \\main\\77"
    assert wire.sent[1].payload[36:].rstrip(b"\0") == b"BL"
    with pytest.raises(DriverError, match="error 72"):
        client.clear_breakpoint(3)
    with pytest.raises(DriverError, match="无法解析"):
        client.parse_breakpoint_table(first.decode() + "\n1: ???")


def test_wire_session_roundtrip_without_network(monkeypatch, tmp_path):
    version = reply(1, b"\1\2\3\4")
    target = reply(0x1017, struct.pack("<I", 4) + b"APP\0")
    halt, running = reply(0x2004, b"\0"), reply(0x2004, b"\1")
    registers = [reply(0x200A, struct.pack("<IQI", 5, n, 0)) for n in (0x08000201, 0x0800300, 0x20002000)]
    wire = Wire([
        version, target,
        target, reply(0x2000), halt, halt, target,
        target, halt, reply(0x2002, status=11), target, running,
        target, halt,
        target, halt, *registers, halt,
        target, halt, reply(0x200A, struct.pack("<Ii4xI", 4, -8, 0)), target, halt,
        target, halt, reply(0x200A, struct.pack("<IQI", 5, 99, 0)), target, running,
        target, running, reply(0x2001), reply(0x2004, status=6),
        version, target,
    ])
    monkeypatch.setattr("keil_driver.client.socket.create_connection", lambda *a, **k: wire)
    monkeypatch.setattr(identity, "check_project", lambda sock, project: None)
    driver = KeilDriver()
    args = {"project": str(tmp_path / "Board.uvprojx"), "target": "APP"}
    connection_id = driver.dispatch("connect", args)["data"]["connectionId"]
    assert driver.dispatch("enterDebug", {**args, "connectionId": connection_id})["ok"]
    assert driver.dispatch("run", {})["data"]["keil"]["substate"] == "running"
    assert driver.dispatch("status", {})["data"]["keil"]["substate"] == "paused"
    assert driver.dispatch("readRegisters", {})["data"]["registers"][0]["value"] == "0x08000201"
    assert driver.dispatch("readVariable", {"expression": "count"})["data"]["value"] == "-8"
    # 模拟读取变量期间被手动恢复运行，拒绝把混合快照交给模型。
    assert driver.dispatch("readVariable", {"expression": "count"})["error_code"] == "STATE_CONFLICT"
    assert driver.dispatch("exitDebug", {})["ok"]
    assert driver.client.connection_id == connection_id
    driver.client.reset_connection()
    assert driver.dispatch("connect", args)["data"]["connectionId"] != connection_id


def test_wire_stop_and_step_wait_for_actual_halt():
    client = UVClient(idle_timeout=0)
    client._sock = wire = Wire([
        reply(0x2003, status=11), reply(0x2004, b"\1"), reply(0x2004, b"\0"),
        reply(0x2008, status=12), reply(0x2004, b"\0"),
    ])
    client.pause()
    client.step()
    assert [packet.cmd for packet in wire.sent] == [0x2003, 0x2004, 0x2004, 0x2008, 0x2004]


def test_server_identity_uses_both_ports(monkeypatch):
    from types import SimpleNamespace
    addr = socket.inet_aton("127.0.0.1")

    def entry(peer, pid):
        return struct.pack("<I4sI4sII", 5, addr, socket.htons(4823), addr, socket.htons(peer), pid)

    data = struct.pack("<I", 2) + entry(3000, 100) + entry(3001, 101)

    def table(buffer, size, *args):
        assert args == (False, socket.AF_INET, 4, 0)
        size._obj.value = len(data)
        if buffer is None:
            return 122
        buffer.raw = data
        return 0

    sock = SimpleNamespace(getpeername=lambda: ("127.0.0.1", 4823), getsockname=lambda: ("127.0.0.1", 3001))
    monkeypatch.setattr(identity.ctypes, "windll", SimpleNamespace(iphlpapi=SimpleNamespace(GetExtendedTcpTable=table)), raising=False)
    assert identity._process_id(sock) == 101
    sock.getsockname = lambda: ("127.0.0.1", 3002)
    with pytest.raises(ValueError, match="无法识别"):
        identity._process_id(sock)


def test_diagnostics_override_success_return_code():
    assert builder.uv4_outcome("build", {"exitCode": 1, "warnings": 1, "errors": 0}) == (True, None)
    assert builder.uv4_outcome("build", {"exitCode": 0, "errors": 1}) == (False, "UV4_BUILD_FAILED")
    assert builder.uv4_outcome("flash", {"exitCode": 1, "errors": 1}) == (False, "UV4_FLASH_FAILED")
