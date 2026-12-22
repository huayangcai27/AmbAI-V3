"""只在审核员确认后新增知识正文。使用 SVN 服务账号，不接受客户端指定 URL 或文件名。"""
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

LIBRARY = "https://192.168.2.115/svn/JY18_嵌入式软件/01_分项计量/05_数据中心/20_AmbAI/Library"
FOLDERS = {"开发规范":"Standards", "硬件应用经验":"Hardware", "固件开发经验":"Firmware",
           "通信经验":"Communication", "功能解决方案":"Solutions", "故障案例":"Issues", "验证经验":"Verification"}


def document(ticket, submission):
    body = ticket["body"].strip().replace("\r\n", "\n")
    if re.search(r"(?i)(?:\b[a-z]:[\\/]|\\\\|\.schdoc\b|^\s*#\s*include\b|\bsk-[\w-]{12,}|bearer\s+\S+)",
                 "\n".join([body, ticket["title"], *submission.values()]), re.M):
        raise ValueError("检测到本机路径、源码、原理图信息或凭据，请先移除")
    digest = sha256(body.encode()).hexdigest()
    folder = "Knowledge/" + FOLDERS[submission["category"]]
    meta = {"id": digest, "title": ticket["title"], **submission}
    header = "\n".join(k + ": " + json.dumps(v, ensure_ascii=False) for k,v in meta.items())
    return folder, digest, ("---\n" + header + "\n---\n\n" + body + "\n").encode()


def publish(folder, digest, content):
    if folder not in {"Knowledge/" + x for x in FOLDERS.values()} or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("资料索引有误")
    url = LIBRARY + "/" + folder + "/" + digest + ".md"

    def svn(*args):
        return subprocess.run(["svn", *args, "--non-interactive", "--no-auth-cache"],
                              timeout=45, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, check=True,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout

    # import 只新增，不覆盖已有文件。超时或服务中断后，重试先按不可变内容核对最终版本。
    with TemporaryDirectory() as tmp:
        source = Path(tmp)/"knowledge.md"
        source.write_bytes(content)
        try:
            svn("import", "--no-auto-props", "-m", "AmbAI knowledge " + digest[:12], str(source), url)
        except subprocess.CalledProcessError:
            pass
    info = ET.fromstring(svn("info", "--xml", url))
    revision = int(info.find("./entry/commit").get("revision"))
    if svn("cat", "-r", str(revision), url+"@"+str(revision)) != content:
        raise ValueError("已有同正文的不同资料，未覆盖，请核对")
    return revision
