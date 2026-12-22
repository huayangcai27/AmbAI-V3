"""仅接受带输入清单的两个历史副本，迁移和恢复都写入独立的新目录。"""
from pathlib import Path
import hashlib
import json
import shutil
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"services"))
import migration_session as session
import project
import protection

base=Path(sys.argv[1]).resolve(strict=True)
assert all((base/f"{code}.json").is_file() for code in ("4660","4545"))
fixture=base.parent/"p4"
def inventory(root):
    files={}
    for f in root.rglob("*"):
        assert f.resolve()==f
        if f.is_file():
            files[f.relative_to(root).as_posix()]=hashlib.sha256(f.read_bytes()).hexdigest()
    return files

def reject(action,req):
    try:
        session.run(action,req)
    except ValueError:
        return
    raise AssertionError(action+" 误接受失效预览")

for code,name,model,chip,description in [
    ("4660","3_AMB500_510_2S-4S","AMB500","AT32F423RCT7","234S"),
    ("4545","4545_AMB100-TX_AT32F423CCT7_PDU测温_T1xx","AMB100-TX","AT32F423CCT7","PDU测温")]:
    src=fixture/"golden"/code
    expected=json.loads((fixture/(code+"-inputs.json")).read_bytes())
    assert inventory(src)==expected
    work=Path(tempfile.mkdtemp(dir=base,prefix="m"+code+"-"))
    root=shutil.copytree(src,work/name)
    assert inventory(root)==expected
    uid=project.inspect({"entry":str(root)})["uid"]
    req=dict(root=str(root),uid=uid,folder=str(work/"backup"))
    save=protection.create(dict(req,digest=protection.preview(req)["digest"]))
    req.update(id=save["id"],backupDigest=save["digest"])
    restore=dict(req,destination=str(work/"restore"))
    recovery=session.run("copyRecover",restore)
    reject("copyRecover",dict(restore,confirm="0"*64))
    assert not (work/"restore").exists()
    session.run("copyRecover",dict(restore,confirm=recovery["token"]))
    assert inventory(work/"restore")==expected
    reject("copyRecover",dict(restore,confirm=recovery["token"]))
    print(code,"PASS verified backup, expired confirmation, restore to new folder and overwrite rejection",len(expected))
    req.update(destination=str(work/"next"),options=dict(name="AMB500_510_2S-4S" if code=="4660" else model,model=model,chip=chip,description=description))
    preview=session.run("migrationPreview",req)
    assert preview["paths"]==json.loads((fixture/(code+"-paths.json")).read_bytes())
    assert not (work/"next").exists()
    reject("migrationApply",dict(req,confirm="0"*64))
    assert not (work/"next").exists()
    result=session.run("migrationApply",dict(req,confirm=preview["digest"]))
    p=session.run("migrationInspect",dict(result,root=str(root),uid=uid))
    assert p["uid"]==uid and not p["issues"] and {b["role"] for b in p["product"]["bindings"]}=={"app","iap"}
    assert inventory(src)==inventory(root)==inventory(work/"restore")==expected
    print(code,"PASS migration and identity",preview["moves"],len(preview["adapted"]),result["files"])
