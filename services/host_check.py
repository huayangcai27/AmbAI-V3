"""Host test for the pinned, reviewed AMB300M user BSP. No board connection."""

import ctypes
import hashlib
import os
from pathlib import Path
import random
import subprocess
import tempfile
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import protocol

BSP = "App工程/bsp/src/Bsp_User.c"
REVIEWED = "b242620c6112f8e64ba7910f71902c48604daa5d8a5cc1dc0f9fb649e47c9642"


def command(argv, folder):
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper() not in {"CL", "_CL_", "LINK", "_LINK_", "INCLUDE", "LIB", "LIBPATH"}
    }
    out = subprocess.run(
        [str(arg) for arg in argv],
        cwd=folder,
        env=env,
        creationflags=subprocess.CREATE_NO_WINDOW,
        capture_output=True,
        timeout=20,
        check=False,
    )
    if out.returncode:
        raise RuntimeError((out.stdout + out.stderr).decode("cp936", "replace")[-600:])
    return out.stdout


def compiler(folder):
    vswhere = (
        Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)"))
        / "Microsoft Visual Studio/Installer/vswhere.exe"
    )
    if not vswhere.is_file():
        return None
    raw = command(
        [
            vswhere,
            "-utf8",
            "-latest",
            "-products",
            "*",
            "-requires",
            "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
            "-property",
            "installationPath",
        ],
        folder,
    )
    if not raw.strip():
        return None
    root = Path(raw.decode("utf-8-sig").strip()) / "VC/Tools/MSVC"
    return next(iter(sorted(root.glob("*/bin/Hostx64/x64/cl.exe"), reverse=True)), None)


def exercise(library):
    lib = ctypes.CDLL(str(library))
    fn = lib.CalCrc16
    fn.argtypes = [ctypes.c_char_p, ctypes.c_uint16]
    fn.restype = ctypes.c_uint16
    rng = random.Random(423)
    fixed = [
        b"123456789",
        bytes.fromhex("0103501A0001"),
        bytes.fromhex("0103501A0001B4CD"),
        bytes.fromhex("0103501A0001B4CC"),
    ]
    vectors = fixed + [rng.randbytes(n) for n in range(257)]
    failed = []
    for data in vectors:
        expected = protocol.crc(data)
        actual = fn(data, len(data)).to_bytes(2, "little")
        if expected != actual:
            failed.append((data, expected, actual))
    if failed:
        data, expected, actual = failed[0]
        return dict(
            name="固件源码 · CalCrc16",
            input=protocol.hexline(data),
            expected=protocol.hexline(expected),
            actual=protocol.hexline(actual),
            ok=False,
        )
    return dict(
        name="固件源码 · CalCrc16",
        input="4 个固定向量与 0–256 字节确定性样本",
        expected=f"{len(vectors)} 项与独立 CRC 模型相符",
        actual=f"{len(vectors)} 项相符",
        ok=True,
    )


def check(params):
    root = Path(params["root"]).resolve(strict=True)
    source = (root / BSP).resolve(strict=True)
    if not source.is_relative_to(root):
        raise ValueError("工程范围无效")
    data = source.read_bytes()
    identity = hashlib.sha256(data).hexdigest()
    report = {"path": BSP, "sha256": identity, "method": "MSVC x64 · source · CalCrc16"}
    if identity != REVIEWED:
        return {**report, "blocked": "BSP 与已审阅的主机测试样本不一致，未编译执行"}
    if os.name != "nt":
        return {**report, "blocked": "此项需要 Windows x64"}
    with tempfile.TemporaryDirectory(prefix="ambai-crc-") as work:
        folder = Path(work)
        cl = compiler(folder)
        if not cl:
            return {**report, "blocked": "未找到 MSVC x64"}
        report["compiler"] = cl.parents[3].name
        src = folder / "Bsp_User.c"
        src.write_bytes(data)
        include = Path(__file__).resolve().parent / "host_amb300m"
        command(
            [
                cl,
                "/nologo",
                "/TC",
                "/O2",
                "/Gy",
                "/GS-",
                "/Zl",
                "/c",
                "/source-charset:.936",
                "/I" + str(include),
                src,
            ],
            folder,
        )
        dll = folder / "crc.dll"
        command(
            [
                cl.with_name("link.exe"),
                "/nologo",
                "/nodefaultlib",
                "/dll",
                "/noentry",
                "/opt:ref",
                "/export:CalCrc16",
                "/out:crc.dll",
                "Bsp_User.obj",
            ],
            folder,
        )
        # Windows keeps the DLL loaded until the subprocess exits.
        import sys
        import json

        raw = command([sys.executable, "-I", "-B", "-X", "utf8", Path(__file__).resolve(), dll], folder)
        return {**report, "case": json.loads(raw)}


if __name__ == "__main__":
    import sys
    import json

    print(json.dumps(exercise(sys.argv[1]), ensure_ascii=True))
