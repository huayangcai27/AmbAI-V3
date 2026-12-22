"""隔离验收用的最小 GDB 远端。只监听 127.0.0.1，只使用副本中的 HEX。无串口、探针或目标设备入口。"""

import json
import os
import socket
import struct
import sys
import time
from pathlib import Path

root = Path(os.environ["AMBAI_RSP_DIR"])
config = json.loads((root / "case.json").read_text("utf8"))
fault = config["fault"]
args = sys.argv[1:]


def option(name):
    return args[args.index(name) + 1]


def log(msg):
    with (root / "rsp.log").open("a", encoding="utf8") as out:
        print(msg, file=out)


def load_hex(name):
    flash = {}
    base = 0
    for line in Path(name).read_text("ascii").splitlines():
        raw = bytes.fromhex(line[1:])
        assert sum(raw) % 256 == 0
        if raw[3] in (2, 4):
            base = int.from_bytes(raw[4:6], "big") << (16 if raw[3] == 4 else 4)
        if raw[3] == 0:
            pos = base + int.from_bytes(raw[1:3], "big")
            for idx, value in enumerate(raw[4:-1]):
                flash[pos + idx] = value
    return flash


def registers():
    regs = [0] * 16
    regs[7] = 0x20001FF0
    regs[13] = 0x20001FF0
    regs[14] = 0xFFFFFFFF
    if fault == "steps" and 0x08000008 <= pc <= 0x0800002E:
        regs[14] = 0x08000047
        if pc >= 0x0800000A:
            regs[13] = 0x20001FEC
        if pc >= 0x0800000C:
            regs[7] = regs[13]
    regs[15] = pc
    return struct.pack("<17I", *regs, 0x01000000).hex()


def pack(data):
    payload = data.encode("ascii")
    return b"$" + payload + b"#%02x" % (sum(payload) % 256)


reg_names = [f"r{i}" for i in range(13)] + ["sp", "lr", "pc", "xpsr"]
xml = '<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd"><target><architecture>arm</architecture><feature name="org.gnu.gdb.arm.m-profile">'
for index, name in enumerate(reg_names):
    kind = "code_ptr" if name == "pc" else "data_ptr" if name == "sp" else "uint32"
    xml += f'<reg name="{name}" bitsize="32" type="{kind}" regnum="{index}"/>'
xml += "</feature></target>"
regions = (
    '<?xml version="1.0"?><!DOCTYPE memory-map SYSTEM "memory-map.dtd"><memory-map>'
    '<memory type="flash" start="0x08000000" length="0x40000"><property name="blocksize">1024</property></memory>'
    '<memory type="ram" start="0x20000000" length="0xc000"/>'
    '<memory type="ram" start="0x1ffff7e0" length="0x14"/>'
    '<memory type="ram" start="0xe0042000" length="4"/>'
    '<memory type="ram" start="0x40020010" length="4"/></memory-map>'
)


def reply(cmd):
    global pc, configured
    log(cmd[:156])
    if cmd.startswith("qSupported"):
        return "PacketSize=1000;qXfer:features:read+;qXfer:memory-map:read+;hwbreak+"
    if cmd.startswith("qXfer:"):
        value = xml if "features" in cmd else regions
        pos, count = (int(n, 16) for n in cmd.rsplit(":", 1)[1].split(","))
        return ("l" if pos + count >= len(value) else "m") + value[pos : pos + count]
    if cmd.startswith("qRcmd,"):
        message = bytes.fromhex(cmd[6:]).decode()
        log("monitor " + message)
        if message == "reset" and configured and config.get("allow_reset") and not points:
            pc = int(config["pc"], 16)
            conn.sendall(pack("O" + b"Resetting target\n".hex()))
            return "OK"
        if message != "flash breakpoints = 0":
            log("UNSAFE monitor")
            return "E01"
        configured = True
        if fault == "unsupported":
            return "OK"
        conn.sendall(pack("O" + b"Flash breakpoints disabled\n".hex()))
        return "OK"
    if cmd == "qAttached":
        return "1"
    if cmd == "qC":
        return "QC1"
    if cmd in ("qfThreadInfo", "qsThreadInfo"):
        return "m1" if cmd[1] == "f" else "l"
    if cmd.startswith(("H", "T", "!")):
        return "OK"
    if cmd == "?":
        return "T05thread:1;"
    if cmd == "g":
        return registers()
    if cmd.startswith("p"):
        start = int(cmd[1:], 16) * 8
        return registers()[start : start + 8]
    if cmd.startswith("m"):
        addr, count = (int(n, 16) for n in cmd[1:].split(","))
        if addr == 0xe0042000 and count == 4:
            return struct.pack("<I", 0x700a3243 if device == "AT32F423RCT7" else 0x700a3249).hex()
        if addr == 0x1ffff7e0 and count == 2:
            return "0001"
        if addr == 0x1ffff7e8 and count == 12:
            return "ab"*12
        if addr == 0x40020010 and count == 4:
            return "05000000"
        if 0x20000000 <= addr < 0x20008000:
            if fault == "ram":
                return "E01"
            if fault == "steps":
                stack = dict(enumerate(struct.pack("<III", 0x20001FF0, 0x20001FF8, 0x08000055), 0x20001FEC))
                return bytes(stack.get(addr + i, 0) for i in range(count)).hex()
            return "00" * count
        if 0x08000000 <= addr < 0x08040000:
            if fault == "incomplete" and addr < 0x0800000D <= addr + count and configured:
                return "E01"
            return bytes(flash.get(addr + i, 0xFF) for i in range(count)).hex()
        return "E01"
    if cmd.startswith(("M", "X", "P", "G", "Z0", "vFlash", "R", "k")):
        log("UNSAFE " + cmd[:32])
        return "E01"
    if cmd.startswith(("Z1", "z1")):
        assert configured
        value = int(cmd.split(",")[1], 16)
        if cmd.startswith("Z"):
            if fault == "exhausted":
                return "E01"
            points.add(value)
        else:
            points.discard(value)
        return "OK"
    if cmd == "vCont?":
        return "vCont;c;s"
    if cmd.startswith(("c", "s", "vCont;")):
        assert configured
        if fault == "lost":
            raise ConnectionAbortedError()
        if cmd.startswith(("s", "vCont;s")):
            # GCC 示例的调用与返回地址，供真实 GDB 的源码级单步测试使用。
            pc = {0x08000042: 0x08000008, 0x08000046: 0x08000042, 0x0800002E: 0x08000046}.get(pc, pc + 2)
            return "T05thread:1;"
        if points:
            pc = min(points)
            return "T05hwbreak:;thread:1;"
        return None
    if cmd.startswith("D"):
        return "OK"
    return ""


def serve():
    while True:
        start = conn.recv(1)
        if not start:
            return
        if start == b"\x03":
            log("interrupt")
            conn.sendall(pack("T02thread:1;"))
        if start != b"$":
            continue
        payload = bytearray()
        while True:
            c = conn.recv(1)
            if not c:
                return
            if c == b"#":
                break
            payload.extend(c)
        assert conn.recv(1) + conn.recv(1) == b"%02x" % (sum(payload) % 256)
        conn.sendall(b"+")
        result = reply(payload.decode("latin1"))
        if result is not None:
            conn.sendall(pack(result))


assert option("-USB") == "876512349" and option("-localhostonly") == "1"
assert all(flag in args for flag in ["-noreset", "-noir", "-strict", "-singlerun"])
device = config.get("device", "AT32F423CCT7")
assert option("-if") == "SWD" and option("-device") == device
flash = load_hex(config["hex"])
if config.get("iap"):
    flash.update(load_hex(config["iap"]))
if fault == "mismatch":
    flash[0x0800000D] ^= 1
configured = False
pc = int(config["pc"], 16)
points = set()
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
    server.bind(("127.0.0.1", int(option("-port"))))
    server.settimeout(10)
    server.listen(1)
    log("READY " + fault)
    if fault == "slow":
        time.sleep(9)
    print("Waiting for GDB ", end="", flush=True)
    time.sleep(0.025)
    print("connection", flush=True)
    conn, peer = server.accept()
    with conn:
        conn.settimeout(40)
        conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        try:
            serve()
        except (ConnectionAbortedError, ConnectionResetError):
            pass
    log("END")
