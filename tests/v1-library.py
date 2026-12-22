"""只在二次副本旁的 file:// 临时 SVN 验证公共目录，无服务器依赖。"""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"services"))
import library_svn as library

base=Path(sys.argv[1]).resolve(strict=True)
assert all((base/f"{code}.json").is_file() for code in ("4660","4545"))
work=Path(tempfile.mkdtemp(dir=base,prefix="library-"))
cache=work/"cache"
cache.mkdir()
repo=work/"repo"
subprocess.run([shutil.which("svnadmin"),"create",repo],check=True)
library.LIBRARY=repo.as_uri()+"/Library"
assert library.LIBRARY.startswith("file:///")
args={"root":str(cache),"exe":shutil.which("svn")}
def run(action,**extra):
    return library.run(dict(args,action=action,**extra))
for revision,code in enumerate(("4660","4545"),1):
    source=next(p for p in (base/code).rglob("*.xlsx") if "协议点表" in p.name or "地址表" in p.name)
    folder=work/code
    folder.mkdir()
    shutil.copyfile(source,folder/source.name)
    subprocess.run([args["exe"],"import","--non-interactive","-m","isolated "+code,folder,
                    library.LIBRARY+"/"+code],check=True,stdout=subprocess.DEVNULL)
    result=run("sync")
    assert result["revision"]==revision
    row=next(r for r in result["files"] if r["name"].startswith(code+"/"))
    assert not row["local"]
    run("fetch",id=row["id"])
    doc=cache/row["id"]/"content.bin"
    assert doc.read_bytes()==source.read_bytes()
    print("PASS",code,"SVN resource revision",revision)
from unittest.mock import patch
def concurrent(*_):
    try:
        run("sync")
    except ValueError as exc:
        assert "正在同步" in str(exc)
    else:
        raise AssertionError("concurrent writer accepted")
with patch.object(library,"_locked",side_effect=concurrent) as guard:
    run("sync")
    assert guard.call_count==1
print("PASS concurrent refresh excluded")
args["exe"]=""
assert all(r["local"] for r in run("list")["files"])
run("verify",id=row["id"])
doc.write_bytes(b"local draft")
try:
    run("fetch",id=row["id"])
except ValueError:
    assert doc.read_bytes()==b"local draft"
else:
    raise AssertionError("must keep local conflict")
print("PASS offline cache and changed content preserved")