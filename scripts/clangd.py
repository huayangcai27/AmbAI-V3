"""Extract the locked binary wheel into the private runtime. No PATH change."""

import base64
import csv
import hashlib
import sys
from pathlib import Path
from zipfile import ZipFile

pin = "88f3a1b28cba6a714e97cf74ae749eb2f965bfd24e69fa17e8f0b6dba67cfee6"
wheel = Path(sys.argv[1])
if hashlib.sha256(wheel.read_bytes()).hexdigest() != pin:
    raise SystemExit("clangd-22.1.1 win_amd64 hash mismatch")
destination = Path(__file__).resolve().parents[1] / "runtime/tools/clangd_22.1.1"
with ZipFile(wheel) as arch:
    index = arch.read("clangd-22.1.1.dist-info/RECORD").decode().splitlines()
    for filename, checksum, size in csv.reader(index):
        if filename.startswith("clangd/data/"):
            relative = filename[len("clangd/data/") :]
        elif filename.endswith("/licenses/LICENSE.md"):
            relative = "LICENSE.md"
        else:
            continue
        data = arch.read(filename)
        actual = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
        if checksum != "sha256=" + actual or len(data) != int(size):
            raise SystemExit("wheel record mismatch")
        path = (destination / relative).resolve()
        if not path.is_relative_to(destination.resolve()):
            raise SystemExit("invalid path")
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.read_bytes() != data:
            raise SystemExit("different binary already present")
        if not path.exists():
            path.write_bytes(data)
print(destination / "bin/clangd.exe")
