"""独立管理服务。反向代理负责 HTTPS，客户端和管理端均不使用模型账号。"""
import base64
from contextlib import closing, contextmanager
from hashlib import sha256
import json
import os
import subprocess
import xml.etree.ElementTree as ET

if __package__:
    from . import library_publish
else:
    import library_publish
from pathlib import Path
from secrets import compare_digest
import sqlite3
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

Channel = Literal["stable", "beta"]
Status = Literal["待处理", "已受理", "开发中", "待验证", "已解决", "暂不采纳", "等待补充", "合并重复反馈"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Submission(Input):
    category: Literal["开发规范","硬件应用经验","固件开发经验","通信经验","功能解决方案","故障案例","验证经验"]
    author: str = Field(min_length=1, max_length=60)
    scope: str = Field(min_length=1, max_length=200)
    verification: str = Field(min_length=1, max_length=300)


class Approval(Input):
    revision: int = Field(ge=0)


class Ticket(Input):
    submission: Submission | None = None
    kind: Literal["软件问题", "功能建议", "兼容性问题", "异常报告", "公共资源审核"]
    module: str = Field(min_length=1, max_length=50)
    title: str = Field(min_length=1, max_length=100)
    body: str = Field(min_length=1, max_length=4000)
    version: str = Field(max_length=100)
    diagnostics: str | None = Field(default=None, min_length=1, max_length=16000)
    screenshot: str | None = Field(default=None, max_length=2800000)

    @field_validator("screenshot")
    @classmethod
    def image(cls, value):
        if value is None:
            return value
        prefix = "data:image/png;base64,"
        if not value.startswith(prefix):
            raise ValueError("仅接受 PNG 截图")
        data = base64.b64decode(value[len(prefix):], validate=True)
        if (len(data) < 45 or data[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
                or not data.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82")
                or not all(0 < int.from_bytes(data[i:i+4], "big") <= 4096 for i in (16, 20))):
            raise ValueError("截图尺寸或格式无效")
        return value


class Review(Input):
    status: Status
    reply: str = Field(max_length=1000)
    revision: int = Field(ge=0)


class Release(Input):
    channel: Channel
    version: str = Field(pattern=r"^\d+\.\d+\.\d+(-[A-Za-z0-9.]+)?$", max_length=64)
    file: str = Field(pattern=r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.exe$", max_length=120)
    digest: str = Field(pattern="^[0-9a-f]{64}$")
    notes: str = Field(min_length=1, max_length=3000)
    enabled: bool


def create_app():
    key = os.environ.get("AMBAI_MANAGEMENT_SECRET", "")
    if len(key) < 32 or not key.isascii():
        raise RuntimeError("需单独配置管理凭据，至少 32 个 ASCII 字符")
    roles = {"admin": key}
    for name in ("maintenance", "reviewer"):
        value = os.environ.get("AMBAI_MANAGEMENT_" + name.upper(), "")
        if not value:
            continue
        if not value.isascii() or len(value) < 32 or value in roles.values():
            raise RuntimeError("维护与资源审核凭据必须各自独立，至少 32 个 ASCII 字符")
        roles[name] = value
    writable = os.getenv("AMBAI_LIBRARY_WRITE") == "1"
    db = Path(os.environ["AMBAI_MANAGEMENT_DB"]).resolve()
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @contextmanager
    def connect():
        with closing(sqlite3.connect(db, timeout=5)) as conn, conn:
            conn.row_factory = sqlite3.Row
            yield conn

    with connect() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS tickets(
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT, module TEXT, title TEXT, body TEXT,
          version TEXT, status TEXT DEFAULT '待处理', reply TEXT DEFAULT '', revision INTEGER DEFAULT 0,
          created TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY, diagnostics TEXT, screenshot TEXT);
        CREATE TABLE IF NOT EXISTS submissions(
          id TEXT PRIMARY KEY, info TEXT NOT NULL, digest TEXT NOT NULL, publishing INTEGER DEFAULT 0, svn INTEGER);
        CREATE INDEX IF NOT EXISTS submission_digest ON submissions(digest);
        CREATE TABLE IF NOT EXISTS reviews(
          id TEXT, revision INTEGER, status TEXT, reply TEXT, updated TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS releases(
          seq INTEGER PRIMARY KEY, channel TEXT, version TEXT, file TEXT, digest TEXT,
          notes TEXT, enabled INTEGER, created TEXT DEFAULT CURRENT_TIMESTAMP);
        """)

    def admin(authorization: Annotated[str, Header()] = ""):
        for role, secret in roles.items():
            if compare_digest(authorization.encode(), ("Bearer " + secret).encode()):
                return role
        raise HTTPException(403)

    def permitted(role, kind):
        if role == "admin":
            return True
        return (role == "reviewer") == (kind == "公共资源审核")

    def check_scope(conn, role, tid):
        row = conn.execute("SELECT kind FROM tickets WHERE id=?", (str(tid),)).fetchone()
        if not row or not permitted(role, row["kind"]):
            raise HTTPException(404)

    def receipt(x_receipt: Annotated[str, Header(pattern="^[0-9a-f]{64}$")]):
        return sha256(x_receipt.encode()).hexdigest()

    @api.middleware("http")
    async def no_cache(request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @api.get("/")
    def panel():
        return FileResponse(Path(__file__).with_name("index.html"))

    @api.get("/panel.js")
    def script():
        return FileResponse(Path(__file__).with_name("panel.js"), media_type="text/javascript")

    @api.get("/panel.css")
    def style():
        return FileResponse(Path(__file__).with_name("panel.css"), media_type="text/css")

    @api.put("/tickets/{tid}")
    def submit(tid: UUID, ticket: Ticket, owner: str = Depends(receipt)):
        # 网络中断后使用同一个提交号重试，已受理的内容不能被覆盖。
        with connect() as conn:
            values = ticket.model_dump(exclude={"diagnostics", "screenshot", "submission"})
            info = ticket.submission.model_dump() if ticket.submission else None
            if info:
                if ticket.kind != "公共资源审核" or ticket.diagnostics or ticket.screenshot:
                    raise HTTPException(422)
                try:
                    _, digest, _ = library_publish.document(values, info)
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from exc
            inserted = conn.execute("INSERT OR IGNORE INTO tickets(id,owner,kind,module,title,body,version) VALUES(?,?,?,?,?,?,?)",
                         (str(tid), owner, *values.values()))
            row = conn.execute("SELECT * FROM tickets WHERE id=? AND owner=?", (str(tid), owner)).fetchone()
            if not row or any(row[k] != v for k, v in values.items()):
                raise HTTPException(409)
            if info and inserted.rowcount:
                conn.execute("INSERT INTO submissions(id,info,digest) VALUES(?,?,?)",
                             (str(tid), json.dumps(info), digest))
            existing = conn.execute("SELECT info FROM submissions WHERE id=?", (str(tid),)).fetchone()
            if (json.loads(existing[0]) if existing else None) != info:
                raise HTTPException(409)
            # 同一提交号重试时，正文和附件必须一起保持原样。
            if inserted.rowcount and (ticket.diagnostics or ticket.screenshot):
                conn.execute("INSERT INTO attachments VALUES(?,?,?)", (str(tid), ticket.diagnostics, ticket.screenshot))
            saved = conn.execute("SELECT diagnostics,screenshot FROM attachments WHERE id=?", (str(tid),)).fetchone()
            if (tuple(saved) if saved else (None, None)) != (ticket.diagnostics, ticket.screenshot):
                raise HTTPException(409)
            return {"status": row["status"], "reply": row["reply"]}

    @api.get("/tickets/{tid}")
    def progress(tid: UUID, owner: str = Depends(receipt)):
        with connect() as conn:
            row = conn.execute("SELECT status,reply FROM tickets WHERE id=? AND owner=?", (str(tid), owner)).fetchone()
            if not row:
                raise HTTPException(404)
            return dict(row)

    @api.get("/admin")
    def dashboard(role: str = Depends(admin)):
        with connect() as conn:
            rows = conn.execute("SELECT id,kind,module,title,body,version,status,reply,revision,created, "
                                "EXISTS(SELECT 1 FROM attachments WHERE attachments.id=tickets.id) AS attached "
                                "FROM tickets ORDER BY rowid DESC")
            items = [dict(r) for r in rows if permitted(role, r["kind"])]
            for item in items:
                if item["kind"] == "公共资源审核":
                    sub = conn.execute("""SELECT info,publishing,svn,
                        (SELECT COUNT(*) FROM submissions b WHERE b.digest=a.digest AND b.id!=a.id) AS duplicates
                        FROM submissions a WHERE id=?""", (item["id"],)).fetchone()
                    if sub:
                        item.update(dict(sub), submission=json.loads(sub["info"]), writable=writable)
                        del item["info"]
            return {"role": role, "tickets": items,
                    "history": [] if role == "reviewer" else [
                        dict(r) for r in conn.execute("SELECT * FROM releases ORDER BY seq DESC LIMIT 30")]}

    @api.get("/admin/{tid}/attachments")
    def attachments(tid: UUID, role: str = Depends(admin)):
        with connect() as conn:
            check_scope(conn, role, tid)
            row = conn.execute("SELECT diagnostics,screenshot FROM attachments WHERE id=?", (str(tid),)).fetchone()
            if not row:
                raise HTTPException(404)
            return dict(row)

    @api.get("/admin/{tid}/reviews")
    def changes(tid: UUID, role: str = Depends(admin)):
        with connect() as conn:
            check_scope(conn, role, tid)
            return [dict(r) for r in conn.execute(
                "SELECT revision,status,reply,updated FROM reviews WHERE id=? ORDER BY revision DESC", (str(tid),))]

    @api.patch("/admin/{tid}")
    def update(tid: UUID, review: Review, role: str = Depends(admin)):
        with connect() as conn:
            check_scope(conn, role, tid)
            if not conn.execute("UPDATE tickets SET status=?,reply=?,revision=revision+1 WHERE id=? AND revision=? "
                                "AND NOT EXISTS(SELECT 1 FROM submissions WHERE id=tickets.id AND publishing=1)",
                                (review.status, review.reply, str(tid), review.revision)).rowcount:
                raise HTTPException(409)
            conn.execute("INSERT INTO reviews(id,revision,status,reply) VALUES(?,?,?,?)",
                         (str(tid), review.revision + 1, review.status, review.reply))
        return {"ok": True}

    @api.post("/admin/{tid}/share")
    def share(tid: UUID, approval: Approval, role: str = Depends(admin)):
        if not writable or role not in ("reviewer", "admin"):
            raise HTTPException(403)
        key = str(tid)
        # 先冻结审核版本，再释放 SQLite 写锁。中断后仅允许按原文重试。
        with connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("""SELECT t.title,t.body,t.status,t.revision,s.* FROM submissions s
                JOIN tickets t ON s.id=t.id WHERE s.id=? AND t.kind='公共资源审核'""", (key,)).fetchone()
            if not row:
                raise HTTPException(404)
            if row["revision"] != approval.revision or row["svn"] or row["status"] not in ("已受理","待回读"):
                raise HTTPException(409)
            folder, digest, content = library_publish.document(row, json.loads(row["info"]))
            if digest != row["digest"] or conn.execute(
                    "SELECT 1 FROM submissions WHERE digest=? AND id!=? AND publishing=1", (digest,key)).fetchone():
                raise HTTPException(409, "相同正文已有发布记录，请核对")
            if not row["publishing"]:
                conn.execute("UPDATE submissions SET publishing=1 WHERE id=?", (key,))
                conn.execute("UPDATE tickets SET status='待回读',revision=revision+1 WHERE id=?", (key,))
                conn.execute("INSERT INTO reviews(id,revision,status,reply) VALUES(?,?,?,?)",
                             (key, approval.revision+1, "待回读", "已确认共享，等待 SVN 回读"))
        try:
            rev = library_publish.publish(folder, digest, content)
        except (OSError, subprocess.SubprocessError, ValueError, ET.ParseError) as exc:
            raise HTTPException(503, "公共库未确认，刷新后重试回读") from exc
        with connect() as conn:
            if conn.execute("UPDATE submissions SET svn=? WHERE id=? AND svn IS NULL", (rev,key)).rowcount:
                msg = f"公共库 {folder} · r{rev}"
                conn.execute("UPDATE tickets SET status='已共享',reply=?,revision=revision+1 WHERE id=?", (msg,key))
                conn.execute("INSERT INTO reviews(id,revision,status,reply) SELECT id,revision,status,reply FROM tickets WHERE id=?", (key,))
        return {"svn": rev}

    @api.post("/admin/release")
    def publish(release: Release, role: str = Depends(admin)):
        if role == "reviewer":
            raise HTTPException(403)
        if release.channel == "stable" and "-" in release.version:
            raise HTTPException(422)
        with connect() as conn:
            conn.execute("INSERT INTO releases(channel,version,file,digest,notes,enabled) VALUES(?,?,?,?,?,?)",
                         tuple(release.model_dump().values()))
        return {"ok": True}

    @api.get("/updates/{channel}")
    def latest(channel: Channel):
        with connect() as conn:
            row = conn.execute("SELECT * FROM releases WHERE channel=? ORDER BY seq DESC LIMIT 1", (channel,)).fetchone()
            return dict(row) if row and row["enabled"] else None

    return api
