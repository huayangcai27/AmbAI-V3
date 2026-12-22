"""隔离管理库和 file:/// 仓库。验证人工受理、共享中断、重试、去重及真实客户端同步。"""
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4
from unittest.mock import patch
from fastapi.testclient import TestClient

root=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(root/"admin"),str(root/"services")]
import library_svn
import library_publish
from server import create_app

base=Path(sys.argv[1]).resolve(strict=True)
assert all((base/f"{code}.json").is_file() for code in ("4660","4545"))
work=Path(tempfile.mkdtemp(dir=base,prefix="share-"))
repo=work/"repo"
subprocess.run(["svnadmin","create",repo],check=True)
library_svn.LIBRARY=library_publish.LIBRARY=repo.as_uri()+"/Library"
assert library_publish.LIBRARY.startswith("file:///")
os.environ.update(AMBAI_MANAGEMENT_DB=str(work/"review.db"),AMBAI_MANAGEMENT_SECRET=secrets.token_hex(32),
                  AMBAI_MANAGEMENT_MAINTENANCE=secrets.token_hex(32),AMBAI_MANAGEMENT_REVIEWER=secrets.token_hex(32),
                  AMBAI_LIBRARY_WRITE="0")
review={"Authorization":"Bearer "+os.environ["AMBAI_MANAGEMENT_REVIEWER"]}
maint={"Authorization":"Bearer "+os.environ["AMBAI_MANAGEMENT_MAINTENANCE"]}
owner={"X-Receipt":secrets.token_hex(32)}
entry=dict(category="验证经验",author="隔离测试",scope="4660、4545",verification="软件回放")
ticket=dict(kind="公共资源审核",module="资源中心",title="回放",body="软件回放与实物验证分开记录。",version="QA",submission=entry)
key=str(uuid4())
dup=str(uuid4())
url="/tickets/"+key
action="/admin/"+key

def publish(c,revision,headers=review,tid=key):
    return c.post("/admin/"+tid+"/share",headers=headers,json={"revision":revision})

with TestClient(create_app()) as c:
    assert publish(c,0).status_code==403
    for bad in [dict(diagnostics="不可共享"),dict(body=r"C:\QA\a"),dict(kind="软件问题")]:
        assert c.put(url,headers=owner,json={**ticket,**bad}).status_code==422
    for tid in (key,key,dup):
        assert c.put("/tickets/"+tid,headers=owner,json=ticket).status_code==200
    assert c.put(url,headers=owner,json=dict(ticket,submission=dict(entry,author="覆盖"))).status_code==409
os.environ["AMBAI_LIBRARY_WRITE"]="1"
with TestClient(create_app()) as c:
    assert publish(c,0).status_code==409
    assert publish(c,0,maint).status_code==403
    assert publish(c,0,owner).status_code==403
    assert c.get("/admin",headers=review).json()["tickets"][0]["duplicates"]==1
    for tid in (key,dup):
        assert c.patch("/admin/"+tid,headers=review,json=dict(status="已受理",revision=0,reply="已检查")).status_code==200
    assert publish(c,0).status_code==409
    real=library_publish.publish
    def interrupted(*args):
        assert real(*args)==1
        raise TimeoutError()
    with patch.object(library_publish,"publish",side_effect=interrupted):
        assert publish(c,1).status_code==503
    assert c.get(url,headers=owner).json()["status"]=="待回读"
    assert c.patch(action,headers=review,json=dict(status="已解决",revision=2,reply="覆盖")).status_code==409
    assert publish(c,1,tid=dup).status_code==409
with TestClient(create_app()) as c:
    assert publish(c,2).json()=={"svn":1}
    assert publish(c,3).status_code==409
    assert c.get(url,headers=owner).json()["status"]=="已共享"
    assert len(c.get(action+"/reviews",headers=review).json())==3
    assert c.get("/admin",headers=maint).json()["tickets"]==[]
cache=work/"cache"
cache.mkdir()
def read(action,**args):
    return library_svn.run(dict(root=str(cache),exe=shutil.which("svn"),action=action,**args))
result=read("sync")
assert result["revision"]==1 and len(result["files"])==1
row=result["files"][0]
assert row["name"].startswith("Knowledge/Verification/")
read("fetch",id=row["id"])
doc=(cache/row["id"]/"content.bin").read_text("utf8")
assert ticket["body"] in doc and all(x in doc for x in entry.values()) and owner["X-Receipt"] not in doc
print("PASS explicit approval, role boundaries, duplicate, interrupted SVN commit, restart and exact revision readback")
