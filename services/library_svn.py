"""独立公共库。只读目录索引、按修订下载，不检出工程、不加载外部定义。"""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile
from urllib.parse import quote
import xml.etree.ElementTree as ET

LIBRARY = "https://192.168.2.115/svn/JY18_嵌入式软件/01_分项计量/05_数据中心/20_AmbAI/Library"


def ident(name, revision):
    return sha256(f"{name}\0{revision}".encode()).hexdigest()


def digest(file):
    with file.open("rb") as reader:
        from hashlib import file_digest
        return file_digest(reader, "sha256").hexdigest()


def run(args):
    root = Path(args["root"]).resolve(strict=True)
    # 进程退出即释放。下载和索引一起串行，避免两个窗口各自覆盖对方的 cached。
    with (root / "library.lock").open("a+b") as lock:
        lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise ValueError("公共库正在同步，请稍后重试") from exc
        return _locked(args, root)


def _locked(args, root):
    index = root / "library.json"
    saved = json.loads(index.read_text("utf8")) if index.exists() else {}
    if saved.get("url") != LIBRARY:
        saved = dict(url=LIBRARY, revision=0, files=[], cached={})
    action = args["action"]

    def call(command, *params, output=None):
        r = subprocess.run([args["exe"], command, "--non-interactive", "--no-auth-cache", *params],
                           cwd=root, timeout=150, stdin=subprocess.DEVNULL,
                           stdout=output or subprocess.PIPE, stderr=subprocess.PIPE,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if r.returncode:
            raise ValueError("未能读取公共 SVN，请检查网络、证书和目录权限。本地副本保留。")
        return r.stdout

    if action == "sync":
        revision = int(call("info", "--show-item", "revision", LIBRARY))
        tree = ET.fromstring(call("list", "-R", "--xml", "-r", str(revision), f"{LIBRARY}@{revision}"))
        rows = []
        for item in tree.findall("./list/entry[@kind='file']"):
            name = item.findtext("name")
            changed = int(item.find("commit").get("revision"))
            rows.append(dict(name=name, id=ident(name, changed), revision=changed, bytes=int(item.findtext("size"))))
        saved.update(revision=revision, files=rows)
    elif action in ("fetch", "verify"):
        row = next((f for f in saved["files"] if f["id"] == args["id"]), None)
        if not row or row["id"] != ident(row["name"], row["revision"]):
            raise ValueError("目录已更新，请重新选择公共资料")
        name = row["name"]
        if any(part in ("", ".", "..") for part in name.split("/")) or "\\" in name or ":" in name:
            raise ValueError("公共资料路径无效")
        target = root / row["id"]
        if target.is_symlink() or target.resolve().parent != root:
            raise ValueError("缓存目录异常")
        target.mkdir(exist_ok=True)
        doc = target / "content.bin"
        if doc.exists() or doc.is_symlink():
            if doc.is_symlink() or digest(doc) != saved["cached"].get(row["id"]):
                raise ValueError("缓存已变更，保留原文件，请核对")
        elif action == "verify":
            raise ValueError("本机未找到该版本")
        else:
            rev = str(saved["revision"])
            with NamedTemporaryFile(dir=target, delete=False) as pending:
                temp = Path(pending.name)
            try:
                with temp.open("wb") as output:
                    call("cat", "-r", rev, LIBRARY+"/"+quote(name)+"@"+rev, output=output)
                if temp.stat().st_size != row["bytes"]:
                    raise ValueError("公共资料长度不一致")
                saved["cached"][row["id"]] = digest(temp)
                os.link(temp, doc)
            finally:
                temp.unlink(missing_ok=True)
    elif action != "list":
        raise ValueError("未知公共资源操作")
    if action in ("sync", "fetch"):
        with NamedTemporaryFile(dir=root, delete=False, mode="w", encoding="utf8") as out:
            json.dump(saved, out, ensure_ascii=False)
        os.replace(out.name, index)
    return dict(revision=saved["revision"], files=[
        dict(row, local=row["id"] in saved["cached"] and (root/row["id"]/"content.bin").is_file())
        for row in saved["files"]])
