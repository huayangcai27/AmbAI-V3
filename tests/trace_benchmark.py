"""使用离线样例，在相同子进程边界比较 Python 与 Rust 的统计结果。"""

from pathlib import Path
import ctypes
from ctypes import wintypes
import hashlib
import json
import statistics
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
from protocol import crc

base = Path(__file__).resolve().parents[1]


def reference(path):
    total = bad_crc = exceptions = invalid = other = 0
    samples = []
    with path.open() as f:
        assert f.readline().strip() == "time_us,frame"
        for row in f:
            ts, value = row.split(",")
            data = bytes.fromhex(value)
            total += 1
            if len(data) < 5:
                invalid += 1
            elif data[0] != 1:
                other += 1
            elif crc(data[:-2]) != data[-2:]:
                bad_crc += 1
            elif len(data) == 5 and data[1] == 0x83:
                exceptions += 1
            elif len(data) == 7 and data[1:3] == b"\x03\x02":
                samples.append((int(ts), int.from_bytes(data[3:5], "big")))
            else:
                invalid += 1
    vals = [n for _, n in samples]
    indices = {0, len(samples) - 1}
    step = (len(samples) + 799) // 800
    for start in range(0, len(samples), step):
        block = vals[start : start + step]
        indices.add(start + block.index(min(block)))
        indices.add(start + block.index(max(block)))
    return dict(
        version=1,
        unit=1,
        total=total,
        valid=len(vals),
        badCrc=bad_crc,
        exception=exceptions,
        invalid=invalid,
        other=other,
        min=min(vals),
        max=max(vals),
        sum=sum(vals),
        points=[samples[i] for i in sorted(indices)],
    )


class Memory(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
        (name, ctypes.c_size_t)
        for name in ("peak", "working", "quota", "cur", "nonpag", "usage", "pagefile", "peakpage")
    ]


def run(args):
    start = time.perf_counter()
    child = subprocess.Popen(
        args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW
    )
    out, err = child.communicate(timeout=60)
    elapsed = time.perf_counter() - start
    if child.returncode:
        raise RuntimeError(err.decode("utf-8", errors="replace"))
    h = wintypes.HANDLE(int(child._handle))
    times = [ctypes.c_uint64() for _ in range(4)]
    if not ctypes.windll.kernel32.GetProcessTimes(h, *[ctypes.byref(x) for x in times]):
        raise ctypes.WinError()
    mem = Memory()
    mem.cb = ctypes.sizeof(mem)
    ok = ctypes.windll.psapi.GetProcessMemoryInfo(h, ctypes.byref(mem), mem.cb)
    return json.loads(out), dict(
        wallMs=round(elapsed * 1000, 2),
        cpuMs=round((times[2].value + times[3].value) / 10000, 2),
        peakMiB=round(mem.peak / 1048576, 2) if ok and mem.peak else None,
    )


def benchmark(folder):
    folder.mkdir(parents=True, exist_ok=True)
    raw = (base / "samples/Trace/RTU03.csv").read_text().splitlines()[1:]
    path = folder / "trace.csv"
    packet = [x.split(",")[1] for x in raw]
    with path.open("w", encoding="ascii") as f:
        f.write("time_us,frame\n")
        for i in range(240_000):
            f.write(f"{i * 20000},{packet[i % len(packet)]}\n")
    exe = base / "runtime/tools/ambai-trace.exe"
    commands = dict(python=[sys.executable, "-I", "-B", __file__, "reference", path], rust=[exe, path, "1"])
    stats = {name: [] for name in commands}
    reference_stats = None
    for i in range(3):
        for key in ["python", "rust"] if i % 2 else ["rust", "python"]:
            record, metrics = run(commands[key])
            if reference_stats is None:
                reference_stats = record
            assert record == reference_stats
            assert record["total"] == 240_000 and record["valid"] == 160_000
            assert (record["min"], record["max"]) == (200, 274)
            assert max(p[1] for p in record["points"]) == 274 and min(p[1] for p in record["points"]) == 200
            stats[key].append(metrics)
    points = len(reference_stats.pop("points"))
    summary = {
        "unit": 1,
        "scope": "offline Modbus 03 synthetic CSV, includes process start",
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "counts": reference_stats,
        "identicalPoints": points,
        "measurements": stats,
        "resultsMatch": True,
    }
    for name, values in stats.items():
        summary[name + "MedianMs"] = statistics.median(x["wallMs"] for x in values)
    (folder / "trace-report.json").write_text(json.dumps(summary, indent=2), encoding="utf8")
    print(json.dumps(summary))


if __name__ == "__main__":
    if sys.argv[1] == "reference":
        print(json.dumps(reference(Path(sys.argv[2]))))
    else:
        benchmark(Path(sys.argv[1]))
