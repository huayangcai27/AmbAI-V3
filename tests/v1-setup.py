"""用两份极小测试载荷验证真实安装器状态切换，不注册桌面快捷方式。"""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from hashlib import sha256
import subprocess
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from scripts.distribution import compile_exe

base=Path(sys.argv[1]).resolve(strict=True)
assert all((base/(c+".json")).is_file() for c in ("4545","4660"))
with TemporaryDirectory(dir=base,prefix="setup-probe-") as work:
    temp=Path(work)
    root=temp/"target"
    def build(key):
        package=temp/(key+".zip")
        manifest=(sha256(key.encode()).hexdigest()+" probe.txt\n").encode()
        identity=sha256(manifest).hexdigest()
        (temp/"identity").write_text(identity,encoding="ascii")
        with ZipFile(package,"w") as zip:
            zip.writestr("files.sha256",manifest)
            zip.writestr("probe.txt",key)
        exe=temp/(key+".exe")
        compile_exe(exe,"/resource:"+str(package)+",payload","/resource:"+str(temp/"identity")+",identity",
                    "/resource:"+str(temp/"stub")+",launcher")
        return exe,identity

    def action(exe,op,ok=True):
        result=subprocess.run([exe,"--"+op,"--root",root],capture_output=True,timeout=30)
        assert (result.returncode==0)==ok,(op,result.returncode,result.stderr)
    (temp/"stub").write_bytes(b"not executable")
    first,a=build("first")
    second,b=build("second")
    action(first,"install")
    action(first,"check")
    prefs=root/"profile.txt"
    prefs.write_text("personal")
    action(second,"install")
    action(second,"check")
    state=root/"active.txt"
    assert state.read_text().splitlines()==["AmbAI-1",b,a]
    action(second,"rollback")
    assert state.read_text().splitlines()==["AmbAI-1",a,b]
    other=root/"versions"/b[:16]/"probe.txt"
    other.write_text("broken")
    action(first,"rollback",False)
    assert state.read_text().splitlines()==["AmbAI-1",a,b]
    assert prefs.read_text()=="personal"
    action(first,"check")
    print("PASS Setup.cs isolated install, update, rollback, damaged backup refused, user data preserved")
