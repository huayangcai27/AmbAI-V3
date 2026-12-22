import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
from project import inspect, decode, checked, fingerprint
from protocol import replay, bench, crc, frame, simulate

BASE = Path(__file__).resolve().parents[1]


def test_system_viewer_inheritance(tmp_path):
    import svd

    file = tmp_path / "sample.svd"
    file.write_text(
        """<device><name>test</name><size>32</size><peripherals>
      <peripheral><name>P0</name><baseAddress>0x4000</baseAddress><registers>
        <register><name>ID</name><addressOffset>0x08</addressOffset><fields><field>
          <name>T</name><bitRange>[7:4]</bitRange></field></fields></register>
      </registers></peripheral>
      <peripheral derivedFrom="P0"><name>P1</name><baseAddress>0x5000</baseAddress></peripheral>
    </peripherals></device>""",
        encoding="utf8",
    )
    device = svd.inspect({"root": str(tmp_path), "file": file.name})
    r = device["peripherals"][1]["registers"][0]
    assert r["address"] == "0x00005008"
    assert (r["fields"][0]["low"], r["fields"][0]["high"]) == (4, 7)
    file.write_text("<!DOCTYPE device><device/>", encoding="utf8")
    with pytest.raises(ValueError, match="DOCTYPE"):
        svd.parse(file)
    with pytest.raises(ValueError):
        svd.locate("../../foo", "test")


def test_svd_rejects_field_reads_with_side_effects(tmp_path):
    import svd

    source = tmp_path / "readonly.svd"
    source.write_text(
        """<device><name>test</name><size>32</size><access>read-only</access><peripherals>
    <peripheral><name>IO</name><baseAddress>0x40000000</baseAddress><registers>
      <register><name>STA</name><addressOffset>0</addressOffset><fields>
        <field><name>IRQ</name><bitRange>[2:0]</bitRange><readAction>clear</readAction></field>
      </fields></register>
      <register><name>CMD</name><addressOffset>4</addressOffset><fields>
        <field><name>REQ</name><bitRange>[1:0]</bitRange><access>write-only</access></field>
      </fields></register>
    </registers></peripheral></peripherals></device>""",
        encoding="utf8",
    )
    registers = svd.parse(source)["peripherals"][0]["registers"]
    assert registers[0]["readAction"] == "clear"
    assert "只写" in registers[1]["restricted"]


def test_dual_readonly():
    folder = BASE / "samples/DualTarget"
    start = fingerprint({"root": folder})
    info = inspect({"entry": folder / "Demo.uvprojx"})
    assert {x["backend"] for x in info["targets"]} == {"GCC", "AC6"}
    assert len({t["id"] for t in info["targets"]}) == 2
    assert all("main.c" in t["groups"][0]["files"] for t in info["targets"])
    assert start == fingerprint({"root": folder})


def test_no_escape(tmp_path):
    with pytest.raises(ValueError):
        checked(tmp_path, "../other/file.c")


def test_encoding():
    assert decode("串口".encode("cp936")) == ("串口", "GBK")
    assert decode(b"\xef\xbb\xbftest") == ("test", "UTF-8 BOM")
    with pytest.raises(UnicodeDecodeError):
        decode(b"\x81")


def test_crc_and_replay():
    assert crc(b"123456789") == b"\x37\x4b"
    assert replay({})["passed"]
    assert not replay({"negative": True})["passed"]


@pytest.mark.parametrize("address,reply", [
    (0x501A, "0103020000"), (0x501B, "01030204D2"),
    (0x501C, "010302FFFF"), (0x501D, "010302002A"), (0x501E, "018302")
])
def test_sim_port_fixed_modbus_registers(address, reply):
    from protocol import SimPort

    with SimPort({"fault": "normal", "at": 1, "delayMs": 0}) as bus:
        bus.timeout = .05
        request = frame(b"\x01\x03" + address.to_bytes(2, "big") + b"\x00\x01")
        assert bus.write(request) == 8
        assert bus.read(2) + bus.read(5) == frame(bytes.fromhex(reply))
        assert bus.in_waiting == 0
    assert bus.closed
    with pytest.raises(OSError):
        bus.write(request)


class Bus:
    def __init__(self, reply):
        self.reply = reply
        self.closed = False
        self.writes = []
        self.in_waiting = 0

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.closed = True

    def write(self, data):
        self.writes.append(data)

    def read(self, n):
        return self.reply

    def flush(self):
        pass


@pytest.mark.parametrize(
    "response,ok",
    [
        (frame(bytes.fromhex("0103020000")), True),
        (b"", False),
        (bytes.fromhex("01030200000000"), False),
        (frame(bytes.fromhex("018302")), False),
        (frame(bytes.fromhex("0203020000")), False),
    ],
)
def test_bench_double(response, ok):
    bus = Bus(response)
    params = dict(port="COM2", unit=1, address=0x501A, expected=0, times=2, timeout=200, baud=9600)
    r = bench(params, lambda *a, **kw: bus)
    assert r["passed"] == ok
    assert bus.closed and bus.writes[0] == bytes.fromhex("0103501A0001B4CD")
    assert r["notRun"] == (0 if ok else 1)


@pytest.mark.parametrize(
    "failure,detail,attempts",
    [
        ("stale", "未消费数据", 0),
        ("partial", "未完整发出", 1),
        ("disconnect", "disconnected", 1),
    ],
)
def test_bench_stops_without_reusing_reply(failure, detail, attempts):
    class Broken(Bus):
        def write(self, data):
            super().write(data)
            return 1 if failure == "partial" else len(data)

        def read(self, n):
            if failure == "disconnect":
                raise OSError("disconnected")
            return super().read(n)

    bus = Broken(frame(bytes.fromhex("0103020000")))
    bus.in_waiting = int(failure == "stale")
    rows = []
    params = dict(port="COM999", unit=1, address=0x501A, expected=0, times=3, timeout=200, baud=9600)
    result = bench(params, lambda *a, **kw: bus, rows.append)
    assert not result["passed"] and result["notRun"] == 2
    assert result["cases"] == rows and detail in rows[0]["actual"]
    assert len(bus.writes) == attempts and bus.closed


def simulation(fault="normal"):
    return dict(
        port="SIM-RTU",
        unit=1,
        baud=9600,
        address=0x501A,
        expected=0,
        times=1,
        timeout=50,
        additional=[dict(address=0x501B, expected=1230, tolerance=4, times=2, timeout=50)],
        injection=dict(at=2, delayMs=0, fault=fault),
    )


@pytest.mark.parametrize(
    "fault,detail",
    [
        ("stale", "未消费"),
        ("partial", "未完整发出"),
        ("disconnect", "断开"),
        ("timeout", "超时"),
        ("crc", "CRC"),
        ("exception", "异常响应 2"),
        ("wrongUnit", "站号错误"),
        ("short", "帧不完整"),
    ],
)
def test_simulated_second_failure_stops(fault, detail, monkeypatch):
    monkeypatch.setitem(sys.modules, "serial", None)
    rows = []
    result = simulate(simulation(fault), rows.append)
    assert result["scope"].endswith("未连接设备") and result["type"] == "simulation"
    assert result["cases"] == rows and not result["passed"] and result["notRun"] == 1
    assert rows[0]["ok"] and rows[0]["value"] == 0
    assert rows[0]["tx"] == "01 03 50 1A 00 01 B4 CD" and rows[0]["rx"] == "01 03 02 00 00 B8 44"
    assert detail in rows[1]["actual"] and rows[1]["step"] == 2 and not rows[1]["ok"]
    if fault == "stale":
        assert not rows[1]["tx"]
    assert simulate(simulation())["passed"]


def test_simulated_timeout_uses_declared_delay_and_bench_keeps_real_deadline(monkeypatch):
    from types import SimpleNamespace
    import protocol

    now = 0

    def slow_host(seconds):
        nonlocal now
        now += seconds + 0.08

    monkeypatch.setattr(protocol, "time", SimpleNamespace(monotonic=lambda: now, sleep=slow_host))
    plan = simulation("split")
    plan["injection"]["delayMs"] = 49
    result = simulate(plan)
    assert result["passed"] and result["cases"][1]["simulatedMs"] == 49
    assert result["cases"][1]["elapsedMs"] >= 128
    plan["injection"]["delayMs"] = 50
    late = simulate(plan)
    assert not late["passed"] and late["cases"][0]["issue"] == "超时" and late["notRun"] == 2

    class SlowBus(Bus):
        def read(self, n):
            slow_host(0)
            return super().read(n)

    bus = SlowBus(frame(bytes.fromhex("0103020000")))
    actual = bench(
        dict(port="COM998", unit=1, baud=9600, address=0x501A, expected=0, times=2, timeout=50),
        lambda *args, **kwargs: bus,
    )
    assert actual["cases"][0]["issue"] == "响应超过截止时间"
    assert "simulatedMs" not in actual["cases"][0] and len(bus.writes) == 1 and bus.closed


def test_port_modes_and_expected_values_are_independent():
    data = simulation("split")
    assert simulate(data)["passed"]
    data["additional"][0]["tolerance"] = 3
    failed = simulate(data)
    assert not failed["passed"] and failed["cases"][-1]["value"] == 1234
    data["additional"][0]["observe"] = True
    observation = simulate(data)
    assert observation["status"] == "observed" and not observation["passed"]
    with pytest.raises(ValueError):
        bench(data)
    data["port"] = "COM999"
    with pytest.raises(ValueError):
        simulate(data)
    with pytest.raises(ValueError):
        bench(data)
    with pytest.raises(ValueError):
        simulate(dict(simulation(), times=100))
