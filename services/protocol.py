"""Modbus 03 分帧和只读台架。回放模型不声称代表板上固件。"""

import time
from datetime import datetime, timezone


def crc(data):
    reg = 0xFFFF
    for b in data:
        reg ^= b
        for _ in range(8):
            reg = (reg >> 1) ^ (0xA001 if reg & 1 else 0)
    return reg.to_bytes(2, "little")


def frame(data):
    return data + crc(data)


def hexline(data):
    return data.hex(" ").upper()


class DemoSlave:
    """仅建模站号 1 的 0x501A–0x501D 预留区，按 03 固定帧长处理。"""

    def __init__(self):
        self.buffer = bytearray()

    def feed(self, data):
        if data is None:
            self.buffer.clear()
            return []
        self.buffer.extend(data)
        replies = []
        while len(self.buffer) >= 8:
            req = bytes(self.buffer[:8])
            del self.buffer[:8]
            if req[0:2] != b"\x01\x03" or crc(req[:6]) != req[6:]:
                continue
            start, count = int.from_bytes(req[2:4], "big"), int.from_bytes(req[4:6], "big")
            if start >= 0x501A and 1 <= count <= 4 and start + count <= 0x501E:
                replies.append(frame(bytes([1, 3, 2 * count]) + bytes(2 * count)))
        return replies


def replay(req):
    first = "01 03 50 1A 00 01 B4 CD"
    reply = "01 03 02 00 00 B8 44"
    all4 = "01 03 50 1A 00 04 74 CE"
    four = "01 03 08 00 00 00 00 00 00 00 00 95 D7"
    tests = [
        ("单寄存器读取", [first], [reply]),
        ("连续四个预留字", [all4], [four]),
        ("CRC 错误丢弃", [first[:-2] + "CC"], []),
        ("分段到达", ["01 03", "50 1A 00", "01 B4 CD"], [reply]),
        ("连续两帧", [first + " " + all4], [reply, four]),
        ("其他站号", ["02 03 50 1A 00 01 B4 FE"], []),
        ("半帧超时后恢复", ["01 03 50", None, first], [reply]),
        ("错误帧后恢复", [first[:-2] + "CC", first], [reply]),
    ]
    if req.get("negative"):
        tests.append(("反例 · 故意将预期值设为 1", [first], ["01 03 02 00 01 79 84"]))
    result = []
    for name, chunks, expected in tests:
        slave = DemoSlave()
        responses = [
            hexline(reply)
            for chunk in chunks
            for reply in slave.feed(bytes.fromhex(chunk) if chunk else None)
        ]
        result.append(
            dict(
                name=name,
                input=" | ".join(part or "超时" for part in chunks),
                expected=" | ".join(expected) or "无应答",
                actual=" | ".join(responses) or "无应答",
                ok=expected == responses,
            )
        )
    return dict(
        type="replay",
        scope="AMB300M 预留区 · Modbus RTU 03 软件模型 · 未连接设备",
        plan="AMB300M-R03-v1",
        cases=result,
        passed=all(row["ok"] for row in result),
    )


class SimPort:
    """内存端口只处理 03 请求。应答来自固定寄存器表，不能用预期值生成。"""

    def __init__(self, injection):
        self.registers = {0x501A: 0, 0x501B: 1234, 0x501C: 65535, 0x501D: 42}
        self.injection = injection
        self.timeout = 0
        self.waited = 0
        self.seq = 0
        self.buffer = b""
        self.closed = False

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.closed = True
        self.buffer = b""

    @property
    def fault(self):
        return self.injection["fault"] if self.injection["at"] == self.seq + 1 else "normal"

    @property
    def in_waiting(self):
        return len(self.buffer) or int(self.fault == "stale")

    def write(self, data):
        if self.closed:
            raise OSError("模拟端口已关闭")
        if len(data) != 8 or data[1] != 3 or data[4:6] != b"\x00\x01" or crc(data[:-2]) != data[-2:]:
            raise ValueError("只接受单寄存器 03 请求")
        self.current = self.fault
        self.seq += 1
        if self.current == "partial":
            return 3
        address = int.from_bytes(data[2:4], "big")
        if self.current == "timeout" or data[0] != 1:
            self.buffer = b""
        elif self.current == "exception" or address not in self.registers:
            self.buffer = frame(b"\x01\x83\x02")
        else:
            # 这里仅接受单寄存器读取，直接返回站号、功能码、字节数及大端数据。
            self.buffer = frame(b"\x01\x03\x02" + self.registers[address].to_bytes(2, "big"))
            if self.current == "crc":
                self.buffer = self.buffer[:-1] + bytes([self.buffer[-1] ^ 1])
            elif self.current == "wrongUnit":
                self.buffer = frame(b"\x02" + self.buffer[1:-2])
            elif self.current == "short":
                self.buffer = self.buffer[:4]
        self.delay = self.injection["delayMs"] / 1000
        return len(data)

    def flush(self):
        pass

    def read(self, count):
        if self.current == "disconnect":
            raise OSError("模拟端口已断开")
        if not self.buffer or self.delay >= self.timeout:
            time.sleep(self.timeout)
            self.waited += self.timeout
            return b""
        if self.delay:
            time.sleep(self.delay)
            self.waited += self.delay
            self.delay = 0
        if self.current == "split":
            count = min(2, count)
        result, self.buffer = self.buffer[:count], self.buffer[count:]
        return result


def simulate(params, progress=None, pending=None):
    if params["port"] != "SIM-RTU":
        raise ValueError("模拟测试仅允许内存端口 SIM-RTU")
    config = params["injection"]
    if (
        config["fault"]
        not in (
            "normal",
            "crc",
            "short",
            "disconnect",
            "wrongUnit",
            "timeout",
            "stale",
            "partial",
            "exception",
            "split",
        )
        or not 0 <= config["delayMs"] <= 5000
        or not 1 <= config["at"] <= 100
    ):
        raise ValueError("模拟条件无效")
    return _run(params, lambda *args, **kwargs: SimPort(config), progress, True, pending)


def bench(params, factory=None, progress=None, pending=None):
    """实物通道不能带模拟参数。模拟入口不导入串口依赖。"""
    import re

    if not re.fullmatch(r"COM[1-9][0-9]{0,2}", params["port"]) or "injection" in params:
        raise ValueError("请选择本机串口，实物测试不支持故障注入")
    if factory is None:
        import serial

        factory = serial.Serial
    return _run(params, factory, progress, False, pending)


def _run(params, factory, progress, simulated, pending):
    port, baud, unit = params["port"], params["baud"], params["unit"]
    steps = [params, *params.get("additional", [])]
    count = sum(step["times"] for step in steps)
    if not 1 <= unit <= 247 or baud not in [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200]:
        raise ValueError("通信参数不在范围内")
    if count > 100 or (simulated and params["injection"]["at"] > count):
        raise ValueError("请求总数或注入序号超出范围")
    for step in steps:
        if not (
            1 <= step["times"] <= 100
            and 50 <= step["timeout"] <= 5000
            and all(0 <= n <= 65535 for n in [step["address"], step["expected"], step.get("tolerance", 0)])
        ):
            raise ValueError("测试参数不在范围内")

    rows = []
    with factory(port, baudrate=baud, timeout=params["timeout"] / 1000, write_timeout=1) as bus:
        for index, step in enumerate(steps, 1):
            for attempt in range(1, step["times"] + 1):
                if rows:
                    time.sleep(max(0.01, 40 / baud))
                # 模拟通道按注入的延时判定超时，主机调度开销单独记录。实物通道始终使用单调时钟。
                if simulated:
                    bus.waited = 0
                clock = (lambda: bus.waited) if simulated else time.monotonic
                row = _read_one(bus, unit, index, step, attempt, pending, clock)
                if simulated:
                    row["simulatedMs"] = round(bus.waited * 1000, 1)
                rows.append(row)
                if progress:
                    progress(row)
                if not row["ok"]:
                    break
            if not rows[-1]["ok"]:
                break
    success = len(rows) == count and all(row["ok"] for row in rows)
    observed = success and any(row["observed"] for row in rows)
    return dict(
        type="simulation" if simulated else "bench",
        scope=(
            f"{port} · {baud} 8N1 · 站号 {unit} · "
            + ("软件模拟，未连接设备" if simulated else "板上固件未核验")
        ),
        plan="RTU-03-v2",
        cases=rows,
        passed=success and not observed,
        status="observed" if observed else "pass" if success else "fail",
        notRun=count - len(rows),
    )


def _read_one(bus, unit, index, step, attempt, pending, clock):
    address, expected = step["address"], step["expected"]
    tolerance = step.get("tolerance", 0)
    observe = step.get("observe", False)
    tx = frame(bytes([unit, 3]) + address.to_bytes(2, "big") + b"\0\1")
    answer, issue, value = b"", "", None
    started = datetime.now(timezone.utc).isoformat()
    start = time.monotonic()
    written = 0
    identity = dict(
        name=f"用例 {index} · 第 {attempt} 次",
        input=f"0x{address:04X}",
        expected="仅观察" if observe else f"{expected} ± {tolerance}",
        step=index,
        attempt=attempt,
        observed=observe,
        startedAt=started,
    )

    # 进程因取消或中断而退出时，主进程仍能区分正在收发的请求和未开始的请求。
    def mark(stage):
        if pending:
            pending(dict(**identity, actual=stage, ok=False, tx=hexline(tx[:written]), rx=hexline(answer)))

    try:
        if bus.in_waiting:
            raise ValueError("存在未消费数据，停止以免误配响应")
        mark("正在发送")
        sent = bus.write(tx)
        written = len(tx) if sent is None else sent
        if written != len(tx):
            raise ValueError("请求未完整发出")
        mark("等待响应")
        bus.flush()
        # 分段接收共用同一截止时间，不能每次读取都重新计时。
        deadline = clock() + step["timeout"] / 1000
        target = 7
        while len(answer) < target:
            left = deadline - clock()
            if left <= 0:
                break
            bus.timeout = left
            chunk = bus.read(2 if not answer else target - len(answer))
            if not chunk:
                break
            answer += chunk
            if clock() >= deadline:
                raise ValueError("响应超过截止时间")
            if len(answer) >= 2 and answer[1] == 0x83:
                target = 5
            if len(answer) < target:
                mark("已收到部分响应")
        if not answer:
            raise ValueError("超时")
        if len(answer) != target:
            raise ValueError("帧不完整")
        if crc(answer[:-2]) != answer[-2:]:
            raise ValueError("CRC 校验错误")
        if answer[0] != unit:
            raise ValueError("站号错误")
        if answer[1] == 0x83:
            raise ValueError("异常响应 " + str(answer[2]))
        if answer[1:3] != b"\x03\x02":
            raise ValueError("功能码或字节数不正确")
        value = int.from_bytes(answer[3:5], "big")
        if not observe and abs(value - expected) > tolerance:
            raise ValueError("超出容差")
    except (OSError, ValueError) as exc:
        issue = str(exc)
    return dict(
        **identity,
        actual=" · ".join(x for x in (str(value) if value is not None else "", issue) if x),
        ok=not issue,
        value=value,
        issue=issue,
        tx=hexline(tx[:written]),
        rx=hexline(answer),
        **({"receivedAt": datetime.now(timezone.utc).isoformat()} if answer else {}),
        elapsedMs=round((time.monotonic() - start) * 1000, 1),
    )
