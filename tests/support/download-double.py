"""只检查隔离副本生成的参数与命令文本，不加载或调用 SEGGER 软件。"""

from pathlib import Path
import os
import sys
import hashlib

directory = Path(os.environ["AMBAI_GATES_DIR"])
assert Path.cwd().is_relative_to(directory / "profile")
opts = dict(zip(sys.argv[1::2], sys.argv[2::2], strict=True))
assert opts["-Device"] == "AT32F423CCT7" and opts["-USB"] == "876512349"
assert opts["-CommandFile"] == "program.jlink" and opts["-If"] == "SWD"
assert Path("program.jlink").read_text().splitlines() == ["ExitOnError 1", "LoadFile firmware.hex", "Exit"]
sha = hashlib.sha256(Path("firmware.hex").read_bytes()).hexdigest()
with (directory / "commands.txt").open("a") as log:
    print("software-only " + sha, file=log)
print("SOFTWARE TEST DOUBLE ONLY")
if (directory / "error").exists():
    print("Downloading file firmware.hex ... error: deliberately failed")
    sys.exit(1)
print("Downloading file firmware.hex ... O.K.")
