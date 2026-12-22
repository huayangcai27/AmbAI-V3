"""仅使用临时库与 FastAPI 进程内请求，不监听端口。"""
import os
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from fastapi.testclient import TestClient
from server import create_app
from snapshot import snapshot

with TemporaryDirectory() as folder:
    token = secrets.token_hex(32)
    os.environ.update(AMBAI_MANAGEMENT_DB=str(Path(folder)/"qa.sqlite"), AMBAI_MANAGEMENT_SECRET=token)
    admin = {"Authorization": "Bearer " + token}
    author = {"X-Receipt": secrets.token_hex(32)}
    os.environ["AMBAI_MANAGEMENT_MAINTENANCE"] = secrets.token_hex(32)
    os.environ["AMBAI_MANAGEMENT_REVIEWER"] = secrets.token_hex(32)
    maintenance = {"Authorization": "Bearer " + os.environ["AMBAI_MANAGEMENT_MAINTENANCE"]}
    reviewer = {"Authorization": "Bearer " + os.environ["AMBAI_MANAGEMENT_REVIEWER"]}
    with TestClient(create_app()) as client:
        for path in ["/", "/panel.js", "/panel.css"]:
            assert client.get(path).status_code == 200
        assert client.get("/admin").status_code == 403
        tid = str(uuid4())
        url = "/tickets/" + tid
        ticket = dict(kind="功能建议", title="测试标题", module="IDE", body="测试描述", version="0.1.0",
                      diagnostics="测试环境", screenshot="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        for image in ["data:text/plain;base64,SGk=", "data:image/png;base64,@@@@"]:
            assert client.put(url, headers=author, json=dict(ticket,screenshot=image)).status_code==422
        for _ in range(2):
            assert client.put(url, headers=author, json=ticket).json()["status"] == "待处理"
        assert client.put(url, headers=author, json=dict(ticket, title="覆盖")).status_code == 409
        assert client.get(url, headers={"X-Receipt":secrets.token_hex(32)}).status_code == 404
        rows = client.get("/admin", headers=admin).json()["tickets"]
        assert len(rows)==1 and "owner" not in rows[0]
        assert rows[0]["attached"] and "screenshot" not in rows[0]
        assert client.put(url, headers=author, json=dict(ticket,screenshot=None)).status_code==409
        files = "/admin/"+tid+"/attachments"
        assert client.get(files, headers=reviewer).status_code==404
        assert client.get(files, headers=maintenance).json()["screenshot"]==ticket["screenshot"]
        assert client.get(files, headers=author).status_code==403
        reply = dict(status="已受理", reply="已记录", revision=0)
        assert client.patch("/admin/"+tid, headers=author, json=reply).status_code == 403
        for code in (200,409):
            assert client.patch("/admin/"+tid, headers=admin, json=reply).status_code == code
        assert client.get(url, headers=author).json()["reply"] == "已记录"
        data = dict(channel="beta",version="1.0.0-beta.1",file="test.exe",digest="0"*64,notes="测试",enabled=True)
        assert client.post("/admin/release", headers=admin, json=dict(data,channel="stable")).status_code==422
        assert client.post("/admin/release", headers=admin, json=dict(data,file="../test.exe")).status_code==422
        item = str(uuid4())
        assert client.put("/tickets/"+item, headers=author, json=dict(ticket,kind="公共资源审核")).status_code == 200
        for creds, visible, hidden in [(maintenance,tid,item), (reviewer,item,tid)]:
            assert [x["id"] for x in client.get("/admin",headers=creds).json()["tickets"]] == [visible]
            assert client.patch("/admin/"+hidden,headers=creds,json=reply).status_code == 404
            assert client.get("/admin/"+hidden+"/reviews",headers=creds).status_code == 404
        assert client.patch("/admin/"+item,headers=reviewer,json=reply).status_code == 200
        assert client.get("/admin/"+item+"/reviews",headers=reviewer).json()[0]["revision"] == 1
        assert client.post("/admin/release", headers=reviewer, json=data).status_code == 403
        for enabled in [True,False]:
            assert client.post("/admin/release", headers=admin, json=dict(data,enabled=enabled)).status_code==200
            assert bool(client.get("/updates/beta").json())==enabled
            assert client.get("/updates/stable").json() is None
    with TestClient(create_app()) as client:
        assert client.get(url, headers=author).json()["status"] == "已受理"
        assert not client.get("/updates/beta").json()
    source = Path(os.environ["AMBAI_MANAGEMENT_DB"])
    archive, restored = Path(folder)/"backup.sqlite", Path(folder)/"restored.sqlite"
    digest = snapshot(source, archive)
    for dest, expected, issue in [(source, digest, FileExistsError), (restored, "0"*64, ValueError)]:
        try:
            snapshot(archive, dest, expected)
        except issue:
            pass
        else:
            raise AssertionError("应拒绝覆盖或损坏的备份")
    snapshot(archive, restored, digest)
    os.environ["AMBAI_MANAGEMENT_DB"] = str(restored)
    with TestClient(create_app()) as client:
        assert client.get(url, headers=author).json()["status"] == "已受理"
        assert not client.get("/updates/beta").json()
        assert client.get("/admin").status_code == 403
        assert client.get(files, headers=maintenance).json()["diagnostics"] == ticket["diagnostics"]
    print("PASS management roles, history, attachment isolation and recovery, retry, status, update channels, pause, restart, snapshot restore")
