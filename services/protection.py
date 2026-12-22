"""本机工程保护副本。保存普通文件的内容和空目录，不还原权限、属性、附加数据流或外部仓库。"""

import hashlib
import json
import os
import re
import shutil
import stat
import uuid
from pathlib import Path


def _plain(path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"保护副本不跟随链接、联接点或重解析点，请核对 {path}")
    if stat.S_ISREG(info.st_mode):
        if info.st_nlink != 1:
            raise ValueError(f"发现硬链接，请先核实关联文件 {path}")
    elif not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"无法保存非常规文件 {path}")
    return info


def _location(raw):
    path = Path(raw)
    if not path.is_absolute() or not path.name or ".." in path.parts or path == Path.home():
        raise ValueError("请选择具体的工程和独立保护目录，使用绝对路径")
    if os.name == "nt":
        import ctypes

        if (path.drive.startswith("\\\\") or ctypes.windll.kernel32.GetDriveTypeW(path.anchor) == 4
                or any(part.rstrip(" .") != part or ":" in part for part in path.parts[1:])):
            raise ValueError("请使用本机普通目录")
    return path


def _folder(raw, *, optional=False):
    path = _location(raw)
    for parent in [*reversed(path.parents), path]:
        try:
            if not stat.S_ISDIR(_plain(parent).st_mode):
                raise ValueError(f"路径不是目录 {parent}")
        except FileNotFoundError:
            if optional:
                break
            raise ValueError(f"找不到目录 {parent}") from None
    return _location(path.resolve(strict=not optional))


def _paths(request, *, offline=False):
    # 目录边界用真实路径，凭据沿用调用方给出的入口（包括 Windows 短路径）。
    # 离线核验时原目录可能已不存在，不能依赖当前磁盘重新展开入口。
    entry = _location(request["root"])
    root = entry if offline else _folder(entry)
    folder = _folder(request["folder"], optional=not offline)
    if root.is_relative_to(folder) or folder.is_relative_to(root):
        raise ValueError("保护目录和工程目录必须相互独立")
    return entry, folder


def _stamp(info):
    # Windows 枚举空目录前后可能分别报告 4096 和 0。目录大小变化时另核对条目。
    size = None if stat.S_ISDIR(info.st_mode) else info.st_size
    return info.st_dev, info.st_ino, size, info.st_mtime_ns


def _json(data):
    return (json.dumps(data, ensure_ascii=False, sort_keys=True) + "\n").encode("utf8")


def _scan(base, root, destination=None):
    # 使用稳定的相对路径、类型、内容和原工程位置绑定预览。目录也参与校验，含空目录。
    digest = hashlib.sha256(_json(["ambai-protection/1", os.path.normcase(str(root))]))
    count = total = 0

    def visit(path, out):
        nonlocal count, total
        before = _plain(path)
        rel = path.relative_to(base).as_posix()
        if stat.S_ISDIR(before.st_mode):
            digest.update(_json(["directory", rel]))
            if out is not None:
                out.mkdir(mode=0o700)
            children = sorted(path.iterdir(), key=lambda p: p.name)
            for child in children:
                visit(child, out / child.name if out is not None else None)
        else:
            with path.open("rb") as source:
                if _stamp(os.fstat(source.fileno())) != _stamp(before):
                    raise ValueError(f"读取时文件变化，请重新预览 {rel}")
                if out is None:
                    content = hashlib.file_digest(source, "sha256")
                else:
                    content = hashlib.sha256()
                    with out.open("xb") as copy:
                        while chunk := source.read(1024 * 1024):
                            content.update(chunk)
                            copy.write(chunk)
            digest.update(_json(["file", rel, before.st_size, content.hexdigest()]))
            count += 1
            total += before.st_size
        after = _plain(path)
        if _stamp(after) != _stamp(before):
            raise ValueError(f"检查时目录或文件发生变化，请重新预览 {rel}")
        if (stat.S_ISDIR(before.st_mode) and after.st_size != before.st_size
                and sorted(os.listdir(path)) != [child.name for child in children]):
            raise ValueError(f"检查时目录或文件发生变化，请重新预览 {rel}")

    visit(base, destination)
    return {"digest": digest.hexdigest(), "files": count, "bytes": total}


def _identity(request, root):
    if "uid" not in request:
        return
    from product import Product
    from project import read

    current = Product(_folder(root), read)
    if current.info.get("identityBlocked") or current.uid != request["uid"]:
        raise ValueError("工程身份已变化或无法确认，请重新打开工程后核对。")


def preview(request):
    root, _ = _paths(request)
    _identity(request, root)
    result = _scan(root, root)
    _identity(request, root)
    return result


def _receipt(root, snapshot, summary):
    return _json({"format": 1, "id": snapshot.name, "origin": os.path.normcase(str(root)), **summary})


def create(request):
    root, folder = _paths(request)
    expected = request.get("digest")
    if not isinstance(expected, str) or not re.fullmatch("[0-9a-f]{64}", expected):
        raise ValueError("请先预览并确认工程保护范围")
    planned = preview(request)
    if planned["digest"] != expected or _paths(request) != (root, folder):
        raise ValueError("工程已变化，请重新预览保护范围")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if _folder(folder) != folder or shutil.disk_usage(folder).free < planned["bytes"]:
        raise ValueError("保护目录发生变化或空间不足")
    snapshot = folder / uuid.uuid4().hex
    snapshot.mkdir(mode=0o700)
    data = snapshot / "content"
    # 全部操作只新增。失败或中断保留现场，最后才写完成凭据。
    if _scan(root, root, data) != planned or _scan(_folder(data), root) != planned:
        raise ValueError(f"保护副本与预览不一致，保留未完成目录 {snapshot}")
    if _scan(_folder(root), root) != planned or _folder(snapshot) != snapshot:
        raise ValueError(f"生成副本时工程发生变化，请重新预览。未完成目录 {snapshot}")
    _identity(request, root)
    with (snapshot / "manifest.json").open("xb") as receipt:
        receipt.write(_receipt(root, snapshot, planned))
        receipt.flush()
        os.fsync(receipt.fileno())
    return {**planned, "id": snapshot.name, "folder": str(snapshot)}


def verify(request):
    """从磁盘重算副本，源文件可已修改或删除。传入原始 digest 时同时核对独立凭据。"""
    root, folder = _paths(request, offline=True)
    key = request.get("id")
    if not isinstance(key, str) or not re.fullmatch("[0-9a-f]{32}", key):
        raise ValueError("请选择有效的保护副本")
    snapshot = _folder(folder / key)
    if {p.name for p in snapshot.iterdir()} != {"content", "manifest.json"}:
        raise ValueError("保护副本未完成或目录结构已变化")
    data = _folder(snapshot / "content")
    receipt = snapshot / "manifest.json"
    summary = _scan(data, root)
    expected = _receipt(root, snapshot, summary)
    info = _plain(receipt)
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_size != len(expected)
        or receipt.read_bytes() != expected
        or ("digest" in request and request["digest"] != summary["digest"])
    ):
        raise ValueError("保护副本内容、工程归属或完成凭据不一致")
    return {**summary, "id": key, "folder": str(snapshot)}


def _new_destination(destination, origin, backups):
    target = _folder(destination, optional=True)
    # 旧回执可能保存 Windows 短路径。只在同卷比较时展开，原目录若已被普通文件替换则不能容纳子目录。
    if os.name == "nt" and target.drive.casefold() == origin.drive.casefold():
        if not os.path.lexists(origin) or stat.S_ISDIR(_plain(origin).st_mode):
            origin = _folder(origin, optional=True)
    for base in (origin, backups):
        if target.is_relative_to(base) or base.is_relative_to(target):
            raise ValueError("恢复位置必须独立于原工程和备份目录")
    if os.path.lexists(target) or not target.parent.is_dir():
        raise ValueError("请在现有目录下指定一个尚不存在的恢复目录")
    return target


def recover(snapshot, destination, *, digest=None, apply=None):
    """缺省只读。仅认可与本次完整核验、恢复位置和凭据方式一致的预览。"""
    snapshot = _folder(snapshot)
    receipt = snapshot / "manifest.json"
    info = _plain(receipt)
    if not stat.S_ISREG(info.st_mode) or info.st_size > 512 * 1024:
        raise ValueError("备份回执无效")
    meta = json.loads(receipt.read_bytes())
    if not isinstance(meta, dict) or not isinstance(meta.get("origin"), str):
        raise ValueError("备份回执缺少原工程路径")
    origin = _location(meta["origin"])
    folder = snapshot.parent
    request = {"root": origin, "folder": folder, "id": snapshot.name}
    if digest is not None:
        request["digest"] = digest
    target = _new_destination(destination, origin, folder)
    saved = verify(request)
    plan = dict(saved, origin=str(origin), destination=str(target), independent=digest is not None)
    token = hashlib.sha256(_json(["ambai-recovery/1", plan])).hexdigest()
    if apply is None:
        return dict(plan, token=token)
    if apply != token:
        raise ValueError("恢复预览已变化，请按原参数重新预览")
    if (_new_destination(destination, origin, folder) != target
            or shutil.disk_usage(target.parent).free < saved["bytes"]):
        raise ValueError("恢复位置变化或空间不足")

    # 只创建全新目录。复制失败保留现场，不删除、不覆盖、不运行工程内的任何脚本。
    summary = {k: saved[k] for k in ("digest", "bytes", "files")}
    if (_scan(_folder(snapshot / "content"), origin, target) != summary
            or _scan(_folder(target), origin) != summary or verify(request) != saved):
        raise ValueError(f"备份或恢复内容发生变化，请保留未完成目录并核查 {target}")
    return plan


def _main():
    import argparse

    parser = argparse.ArgumentParser(description="核验 AmbAI 工程备份，原样恢复普通文件与空目录。默认只预览。")
    parser.add_argument("snapshot", help="包含 manifest.json 和 content 的备份绝对路径")
    parser.add_argument("destination", help="现有父目录下的全新恢复目录绝对路径")
    parser.add_argument("--digest", help="可选，创建时独立留存的备份登记摘要")
    parser.add_argument("--apply", help="执行恢复，须提供本次预览给出的确认值")
    args = parser.parse_args()
    if args.digest is None:
        print("仅核对备份内部一致性。若回执和内容同时被替换，需用 --digest 核对原登记摘要。")
    try:
        result = recover(**vars(args))
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"无法完成恢复，请检查备份及目标目录。{exc}\n")
    print(f"原工程 {result['origin']}\n备份 {result['folder']}\n恢复位置 {result['destination']}")
    if result["independent"]:
        print("备份与指定的原登记摘要一致。")
    print(f"{result['files']} 个文件，共 {result['bytes']} 字节。包含原有隐藏资料和版本管理数据。")
    if args.apply is None:
        print("只读预览通过。确认后在相同命令末尾追加 --apply " + result["token"])
    else:
        print("恢复内容已核验。仅恢复离线数据，未打开工程或同步版本库。")


if __name__ == "__main__":
    _main()
