"""Native Subversion working copies. Only the CLI owns working copy metadata."""

from pathlib import Path
from urllib.parse import quote, urlsplit
import hashlib
import json
import subprocess
import xml.etree.ElementTree as ET


def _text(data):
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            pass
    raise ValueError("文件编码无法识别，请用对应的编辑器检查")


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _url(value):
    u = urlsplit(value)
    if u.scheme not in {"svn", "https", "http"} or not u.hostname or u.username or u.password or u.query or u.fragment:
        raise ValueError("请核对工作副本服务器地址，不支持本地库或带账号的地址")
    return value


def _path(root, name):
    rel = Path(name)
    if rel.anchor or ".." in rel.parts or ".svn" in [s.lower() for s in rel.parts]:
        raise ValueError("工作副本路径超出工程范围")
    file = root / rel
    if file.resolve() != file or file.is_symlink() or (file.is_file() and file.stat().st_nlink != 1):
        raise ValueError("请先处理工作副本中的链接 " + name)
    return file


class Client:
    def __init__(self, args):
        self.exe = args["exe"]
        self.root = Path(args["root"]).resolve(strict=True)
        if not self.root.is_dir() or self.root != Path(args["root"]):
            raise ValueError("工程目录已变化")

    def call(self, action, *args):
        r = subprocess.run([self.exe, action, "--non-interactive", "--no-auth-cache", *args],
                           cwd=self.root, capture_output=True, timeout=180,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if r.returncode:
            raise ValueError("SVN " + action + " 失败，请刷新工作副本状态。\n" + _text(r.stderr)[-1200:])
        return r.stdout

    def xml(self, action, *args):
        return ET.fromstring(self.call(action, "--xml", *args))

    def identity(self):
        if not (self.root / ".svn").is_dir():
            raise ValueError("当前目录不是 SVN 工作副本根目录。可从「选择项目」检出工程。")
        info = self.xml("info", ".").find("entry")
        if Path(info.findtext("wc-info/wcroot-abspath")) != self.root:
            raise ValueError("请选择 SVN 工作副本的根目录")
        return dict(url=_url(info.findtext("url")), uuid=info.findtext("repository/uuid"),
                    base=int(info.get("revision")))

    def scan(self):
        info = self.identity()
        target = self.xml("status", "--verbose", "--show-updates", "--no-ignore",
                          "--ignore-externals", ".").find("target")
        head = int(target.find("against").get("revision"))
        rows, state, blocked = [], [], []
        for entry in target.iter("entry"):
            name = Path(entry.get("path")).as_posix()
            wc = entry.find("wc-status")
            remote = entry.find("repos-status")
            def status(node):
                if node is None:
                    return ""
                item = node.get("item", "none")
                if item not in {"normal", "none"}:
                    return item
                return "props" if node.get("props") not in {None, "normal", "none"} else ""

            local, incoming = status(wc), status(remote)
            base = wc.get("revision", "") if wc is not None else ""
            if wc is not None and any(wc.get(k) == "true" for k in
                                      ("switched", "tree-conflicted", "wc-locked", "file-external")):
                blocked.append(name)
            if local in {"external", "incomplete", "obstructed", "missing", "conflicted"}:
                blocked.append(name)
            if not incoming and local == "ignored":
                continue
            state.append((name, base, local, incoming))
            if not local and not incoming:
                continue
            file = _path(self.root, name)
            # 本地内容改变但 SVN 状态仍是 M 时也必须使旧预览失效。
            if local and file.is_file():
                with file.open("rb") as stream:
                    state.append((name, hashlib.file_digest(stream, "sha256").hexdigest()))
            both = bool(local and incoming)
            if both and not (local == incoming == "modified" and file.is_file()
                             and wc.get("props") in ("none", "normal")
                             and remote.get("props") in ("none", "normal")):
                blocked.append(name)
            comparable = not file.is_dir() and local not in ("unversioned", "ignored")
            rows.append(dict(file=name, base=base, local=local, incoming=incoming, both=both,
                             comparable=comparable))
        # 删除整个目录会连带影响其下的本地修改。
        for row in rows:
            if row["incoming"] in {"deleted", "replaced"}:
                prefix = row["file"].casefold() + "/"
                if any(r["local"] and r["file"].casefold().startswith(prefix) for r in rows):
                    blocked.append(row["file"])
        info.update(head=head, rows=sorted(rows, key=lambda row: row["file"]),
                    blocked=sorted(set(blocked)), stamp=_digest([info, head, sorted(state)]))
        return info

    def log(self, head):
        items = self.xml("log", "-r", f"{head}:1", "--limit", "30", ".")
        return [dict(rev=int(x.get("revision")), author=x.findtext("author") or "",
                     date=x.findtext("date") or "", message=(x.findtext("msg") or "")[:1500])
                for x in items.findall("logentry")]

    def compare(self, row, head, url):
        name = row["file"]
        file = _path(self.root, name)
        if file.is_dir() or row["local"] in ("unversioned", "ignored"):
            raise ValueError("仅可比较已纳入版本的文本文件")
        def read(data):
            if len(data) > 1024 * 1024 or b"\0" in data:
                raise ValueError("文件超过 1 MiB 或为二进制，请用专用工具比较")
            return _text(data)
        # 远端新增路径不在本机工作副本中，按预览修订直接读仓库。
        remote = url.rstrip("/") + "/" + quote(name) + "@" + str(head)
        has_base = row["base"].isdigit() and int(row["base"]) > 0 and row["local"] != "added"
        return dict(base=read(self.call("cat", "-r", "BASE", "--", name + "@")) if has_base else "",
                    local=read(file.read_bytes()) if file.is_file() else "",
                    incoming="" if row["incoming"] == "deleted" else
                    read(self.call("cat", "--", remote)) if row["incoming"] else None)


def run(args):
    client = Client(args)
    action = args["action"]
    if action == "checkout":
        url = _url(args["url"])
        info = client.xml("info", "-r", str(args.get("revision") or "HEAD"), url + "@").find("entry")
        if info.get("kind") != "dir":
            raise ValueError("检出地址必须是工程目录")
        rev = info.get("revision")
        dest = _path(client.root, args["name"])
        if dest.parent != client.root or dest.exists() or dest.is_symlink():
            raise ValueError("请选择尚不存在的独立目录")
        if any((p / ".svn").exists() or any(p.glob("*.ambaiproj")) for p in [client.root, *client.root.parents]):
            raise ValueError("检出目录不能位于已有工程或 SVN 工作副本内")
        dest.mkdir()
        client.root = dest
        client.call("checkout", "--quiet", "--ignore-externals", "-r", rev, url + "@" + rev, ".")
        wc = client.identity()
        if wc["uuid"] != info.findtext("repository/uuid") or wc["base"] != int(rev) or wc["url"] != info.findtext("url"):
            raise ValueError("检出后仓库身份或修订不一致，请核对新目录")
        return str(dest)
    status = client.scan()
    if action == "preview":
        status["history"] = client.log(status["head"]) if args.get("history", True) else []
        return status
    if args["stamp"] != status["stamp"]:
        raise ValueError("工作副本或服务器已变化，请重新预览")
    if action == "update":
        if status["blocked"] or not any(row["incoming"] for row in status["rows"]):
            raise ValueError("存在阻塞项或没有待更新文件")
        client.call("update", "--ignore-externals", "--accept", "postpone",
                    "-r", str(status["head"]), ".")
    else:
        row = next((r for r in status["rows"] if r["file"] == args["file"]), None)
        if not row:
            raise ValueError("请重新选择变更文件")
        if action == "compare":
            return client.compare(row, status["head"], status["url"])
        if action not in ("validateMerge", "resolve") or row["local"] != "conflicted":
            raise ValueError("仅可确认已人工合并的文本冲突")
        file = _path(client.root, row["file"])
        if not file.is_file() or file.stat().st_size > 1024 * 1024:
            raise ValueError("请通过 SVN 客户端处理此冲突")
        data = file.read_bytes()
        if b"\0" in data or any(line.startswith(("<<<<<<<", "=======", ">>>>>>>", "|||||||"))
                                for line in _text(data).splitlines()):
            raise ValueError("请在编辑器中完成文本合并，删除冲突标记并保存，再重新预览")
        detail = client.xml("info", "--", row["file"] + "@").find("entry")
        if detail.find("conflict[@type='text']") is None or detail.find("tree-conflict") is not None or len(detail.findall("conflict")) != 1:
            raise ValueError("属性和树冲突请用 SVN 客户端处理")
        if action == "validateMerge":
            return True
        client.call("resolve", "--accept", "working", "--", row["file"] + "@")
        if file.read_bytes() != data:
            raise ValueError("处理期间文件已变化，请核对本地内容")
    after = client.scan()
    if after["uuid"] != status["uuid"] or after["url"] != status["url"]:
        raise ValueError("工作副本身份发生变化，请重新打开")
    if action == "update" and after["base"] != status["head"]:
        raise ValueError("未能更新到指定修订，请核对工作副本")
    if action == "resolve" and any(r["file"] == row["file"] and r["local"] == "conflicted" for r in after["rows"]):
        raise ValueError("该文件仍有冲突，请核对工作副本")
    return after
