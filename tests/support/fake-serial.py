"""集成测试只接收字符串 COM997，实际数据在内存传递。"""

import os
from pathlib import Path

log = Path(__file__).with_name("port.log")


def note(s):
    with log.open("a", encoding="ascii") as f:
        print(s, file=f)


class Serial:
    def __init__(self, name, **config):
        assert name == "COM997" and config["baudrate"] == 9600
        self.in_waiting = 0
        self.data = b""
        note("open")

    def __enter__(self):
        return self

    def __exit__(self, *_):
        note("close")

    def write(self, data):
        assert data == bytes.fromhex("01 03 50 1A 00 01 B4 CD")
        note(data.hex())
        self.data = bytes.fromhex("01 03 02 00 00 b8 44")
        return len(data)

    def flush(self):
        pass

    def read(self, n):
        if log.with_name("interrupt-on-read").is_file():
            note("interrupted")
            os._exit(74)
        out, self.data = self.data[:n], self.data[n:]
        return out
