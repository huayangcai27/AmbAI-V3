"""管理数据库在线备份和隔离恢复。服务切换由维护人员在停写后执行。"""
import argparse
from contextlib import closing
from hashlib import sha256
import os
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile


def checksum(path):
    digest = sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def check(db):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("数据库一致性检查未通过")
    tables = {"tickets": ("id", "owner", "revision", "reply"),
              "reviews": ("id", "revision", "status"), "releases": ("seq", "channel", "digest")}
    for table, required in tables.items():
        columns = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
        if not columns.issuperset(required):
            raise ValueError("缺少管理服务数据表或字段")
    if db.execute("SELECT 1 FROM reviews r LEFT JOIN tickets t ON r.id=t.id "
                  "WHERE t.id IS NULL OR r.revision>t.revision LIMIT 1").fetchone():
        raise ValueError("工单与处理记录不匹配")


def snapshot(source: Path, destination: Path, expected=None):
    source = source.resolve(strict=True)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("请指定全新文件，不覆盖运行库或已有备份")
    if expected is not None and checksum(source) != expected:
        raise ValueError("备份文件与登记摘要不一致")
    with NamedTemporaryFile(dir=destination.parent, delete=False) as f:
        temp = Path(f.name)
    try:
        mode = "?mode=ro&immutable=1" if expected is not None else "?mode=ro"
        with closing(sqlite3.connect(source.as_uri()+mode, uri=True)) as db:
            with closing(sqlite3.connect(temp)) as copy:
                db.backup(copy)
                check(copy)
        if expected is not None and checksum(source) != expected:
            raise ValueError("恢复期间备份发生变化")
        digest = checksum(temp)
        os.link(temp, destination)
        return digest
    finally:
        temp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--restore", type=Path)
    parser.add_argument("--digest")
    args = parser.parse_args()
    if (args.restore is None) != (args.digest is None):
        parser.error("恢复时同时指定 --restore 和 --digest")
    print(snapshot(args.restore or Path(os.environ["AMBAI_MANAGEMENT_DB"]), args.destination, args.digest))
