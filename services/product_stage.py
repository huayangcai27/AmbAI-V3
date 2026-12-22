"""只读生成产品清单预览。确认后仅从已验证的备份创建全新入口副本。"""

import hashlib
import json
import os
import re
import stat
from pathlib import Path

import product
import project
import protection


_EXCLUDE = {".svn", ".git", ".gitignore", ".gitattributes", ".gitmodules"}


def _text(value, field):
    if not isinstance(value, str) or not value.strip() or "\0" in value:
        raise ValueError(f"请填写有效的{field}")
    return value.strip()


def _new_filename(name):
    # 新入口使用工程名。已有清单保持原名，避免使引用它的原生工程或脚本失效。
    filename = name + ".ambaiproj"
    if (re.search(r'[<>:"/\\|?*\x00-\x1f]', name) or name.endswith(".") or name.startswith(".")
            or re.fullmatch(r"CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]", name.split(".")[0].rstrip(), re.I)
            or len(filename.encode("utf-16le")) > 510):
        raise ValueError("工程名无法用作 Windows 工程文件名，请更换名称。")
    return filename


def _bindings(p):
    return {b["targetId"]: b["role"] for b in p["product"]["bindings"]}


def _records(p, previous, primary, chip):
    bindings = _bindings(p)
    if not isinstance(primary, dict) or not set(primary).issubset(bindings.values()):
        raise ValueError("首选目标的固件角色不在当前工程中")
    for role, key in primary.items():
        if not isinstance(key, str) or (key and bindings.get(key) != role):
            raise ValueError(f"请重新选择 {role.upper()} 的首选目标")
    # 旧清单已由 Product 逐条绑定。保留条目顺序、正式工具链和额外配置。
    records = {(row["role"], row["project"].lower().endswith(".json")): row for row in previous}
    seen = set()
    for target in p["targets"]:
        key = target["id"]
        role = bindings.get(key)
        if role not in ("app", "iap"):
            raise ValueError(f"请先确认固件角色 · {target['project']} / {target['name']}")
        if not product.supported_compiler(target):
            raise ValueError(f"{target['project']} · 仅支持 GCC 或 Arm Compiler V5.06 update 7 (build 960)")
        if target["device"] and target["device"].strip().casefold() != chip.casefold():
            raise ValueError(f"{target['project']} · 芯片 {target['device']} 与 {chip} 不一致")
        family = (role, target["backend"] == "GCC")
        if family in seen:
            raise ValueError(f"请确认 {role.upper()} 的唯一构建目标")
        seen.add(family)
        row = dict(records.get(family, {}))
        name = target.get("cmakeTarget", target["name"])
        if not isinstance(name, str) or not name.strip():
            raise ValueError(f"{target['project']} · 请明确 GCC 的构建目标")
        row.update(role=role, project=target["project"], target=name)
        if target.get("preset"):
            row["preset"] = target["preset"]
        if role in primary:
            if primary[role] == key:
                row["primary"] = True
            else:
                row.pop("primary", None)
        records[family] = row
    if not seen or seen != set(records):
        raise ValueError("原工程仍有未绑定的目标，请核对清单。")
    return list(records.values())


def _draft(request):
    root = protection._folder(request["root"])
    entry = Path(request["entry"])
    if not entry.is_absolute() or not entry.resolve(strict=True).is_relative_to(root):
        raise ValueError("请选择当前工程内的实际入口")
    p = project.inspect({"entry": entry})
    if Path(p["root"]) != root or p["uid"] != request["uid"]:
        raise ValueError("工程身份或入口已变化，请重新打开。")
    info = p["product"]
    if info["selectionBlocked"] or p["issues"] or not p["targets"]:
        raise ValueError("请先核对原生目标和工程清单 · " + "、".join(p["issues"]))
    options = request["options"]
    name = _text(options.get("name"), "产品名称")
    model = _text(options.get("model"), "产品型号")
    chip = _text(options.get("chip"), "芯片型号")
    description = _text(options.get("description"), "功能描述")
    filename = info["manifest"] or _new_filename(name)
    doc = product.read_document(root / filename, project.read) if info["manifest"] else {}
    fields = doc.setdefault("product", {})
    if not isinstance(fields, dict):
        raise ValueError("原清单的 product 字段无法保留，请先核对。")
    fields.update(model=model, chip=chip, description=description)
    if "hardwareVersion" in options:
        hardware = options["hardwareVersion"]
        if hardware == "":
            fields.pop("hardware_version", None)
        else:
            fields["hardware_version"] = _text(hardware, "硬件版本")
    records = _records(p, doc.get("firmware_targets", []), options.get("primary", {}), chip)
    doc.update(schema_version=2, project_id=p["uid"], name=name, firmware_targets=records)
    text = json.dumps(doc, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    # 同一份文字也须绑定工作副本和原生配置，防止套用其他路径的预览。
    evidence = [p["entry"], filename, text, p["targets"]]
    digest = hashlib.sha256(json.dumps(evidence, sort_keys=True).encode("utf-8")).hexdigest()
    return {"manifest": filename, "text": text, "digest": digest}, p


def draft(request):
    return _draft(request)[0]


def _copy(source, destination, plan):
    skipped = []
    inventory = {}

    def visit(folder, out):
        protection._folder(folder)
        protection._folder(out)
        for path in sorted(folder.iterdir()):
            rel = path.relative_to(source).as_posix()
            if path.name.casefold() in _EXCLUDE:
                skipped.append(rel)
                continue
            if rel == plan["manifest"]:
                continue
            metadata = protection._plain(path)
            to = out / path.name
            if stat.S_ISDIR(metadata.st_mode):
                to.mkdir()
                inventory[rel] = None
                visit(path, to)
            else:
                digest = hashlib.sha256()
                with path.open("rb") as original, to.open("xb") as copy:
                    while chunk := original.read(1024 * 1024):
                        digest.update(chunk)
                        copy.write(chunk)
                inventory[rel] = digest.digest()

    visit(source, destination)
    # 最后生成新入口，保留备份里的旧入口。无论哪一步失败都不覆盖原件。
    protection._folder(destination)
    content = plan["text"].encode("utf-8")
    with (destination / plan["manifest"]).open("xb") as file:
        file.write(content)
    inventory[plan["manifest"]] = hashlib.sha256(content).digest()
    return skipped, inventory


def _verify_tree(destination, inventory):
    actual = {}
    for path in destination.rglob("*"):
        rel = path.relative_to(destination).as_posix()
        if stat.S_ISDIR(protection._plain(path).st_mode):
            actual[rel] = None
        else:
            with path.open("rb") as file:
                actual[rel] = hashlib.file_digest(file, "sha256").digest()
    if actual != inventory:
        raise ValueError("入口副本内容与预期不一致，请保留现场并核查。")


def stage(request):
    plan, p = _draft(request)
    if request["digest"] != plan["digest"]:
        raise ValueError("产品清单或原生配置已变化，请重新预览。")
    backup = dict(root=request["root"], folder=request["folder"], id=request["id"], digest=request["backupDigest"])
    verified = protection.verify(backup)
    if protection.preview(backup)["digest"] != verified["digest"]:
        raise ValueError("原工程内容与备份不一致，请重新备份。")
    destination = protection._folder(request["destination"], optional=True)
    for base in (Path(p["root"]), protection._folder(backup["folder"])):
        if destination.is_relative_to(base) or base.is_relative_to(destination):
            raise ValueError("入口副本目录必须独立于原工程和保护目录。")
    if os.path.lexists(destination):
        raise ValueError("入口副本目录已存在，请选择新目录。")
    destination.mkdir(mode=0o700, parents=True)
    if protection._folder(destination) != destination:
        raise ValueError("入口副本实际位置已变化，请核对路径。")
    skipped, inventory = _copy(Path(verified["folder"]) / "content", destination, plan)
    entry = destination / plan["manifest"]
    opened = project.inspect({"entry": entry})
    if (opened["uid"] != p["uid"] or opened["issues"] or opened["product"]["schema"] != 2
            or _bindings(opened) != _bindings(p) or opened["targets"] != p["targets"]):
        raise ValueError("副本无法按原目标重新打开，请检查原生工程引用。")
    # 建立副本期间磁盘仍可能被其他客户端修改。
    protection.verify(backup)
    if protection.preview(backup)["digest"] != verified["digest"]:
        raise ValueError("创建期间原工程已变化，请保留副本并重新核查。")
    _verify_tree(protection._folder(destination), inventory)
    return {"entry": str(entry), "files": sum(value is not None for value in inventory.values()), "skipped": skipped}
