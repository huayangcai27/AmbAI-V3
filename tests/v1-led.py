"""在 4660 验证副本上逐项对照旧 RUN、COM 判据，防止第一个差异掩盖第二个。"""
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root / "services"), str(root / "runtime/python")]
from replay4660 import Firmware, software

base = Path(sys.argv[1]).resolve(strict=True)
if not __debug__ or not (base / "4660.json").is_file():
    raise RuntimeError("须开启断言并提供含 4660 验证清单的副本目录")
output = base / "4660/.ambai/build/app/keil/output"
f = Firmware((output / "4660_AMB500_AT32F423RCT7_234S.axf").read_bytes())


def check(**options):
    f.reset()
    software.test_status_leds(f, software.prepare_ports, software.feed_com, software.rtu_frame, **options)


check()
print("PASS 4660 当前 RUN 1000 ms 和连续通信闪烁")
for mode, expected in (("legacy", "500 ms RUN 应为 1，实测 0"), ("legacy_com", "1199 ms 旧判据要求新通信续亮 100 ms，实测已灭灯")):
    try:
        check(**{mode: True})
    except AssertionError as error:
        if str(error) != expected:
            raise
        print("历史判据差异", error)
    else:
        raise AssertionError("旧判据与当前实现未呈现预期差异，请核对输入")
