"""基础迁移试点。仅消费核对过的独立输入树和逐文件映射，在新目录生成产品副本。"""

import argparse
import hashlib
import json
import os
import stat
import sys
from pathlib import Path, PurePosixPath, PureWindowsPath

if __name__ == "__main__":
    # -I 隔离模式不自动加入脚本目录。只加载 AmbAI 自身的配套服务。
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import product
import product_stage
import project
import protection
from migration_cmake import rewrite_cmake
from migration_keil import rewrite_keil


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _raise(error):
    raise error


def _files(root):
    # 原工作副本不属于输入。个人状态、旧输出等在选取隔离样本时单独留存。
    result = {}
    for folder, dirs, files in os.walk(root, onerror=_raise):
        for name in dirs + files:
            path = Path(folder) / name
            if name.casefold() in product_stage._EXCLUDE:
                raise ValueError("只能使用无版本管理数据的隔离副本")
            if stat.S_ISREG(protection._plain(path).st_mode):
                result[path.relative_to(root).as_posix()] = path
    return result


def _check_paths(paths):
    # Windows 盘符、ADS、设备名及大小写等价的同名目录均不得成为移动目标。
    seen, files = {}, set()
    for source, dest in paths.items():
        if not isinstance(dest, str) or not dest or PureWindowsPath(dest).anchor:
            raise ValueError(f"无效的迁移目标 {source}")
        parts = dest.split("/")
        for i, part in enumerate(parts):
            if (not part or any(c in '<>:"\\|?*' or ord(c) < 32 for c in part)
                    or part.rstrip(" .") != part or PureWindowsPath(part).is_reserved()
                    or part.casefold() in product_stage._EXCLUDE):
                raise ValueError(f"无效的迁移路径 {dest}")
            prefix = "/".join(parts[:i + 1])
            key = prefix.casefold()
            if key in files or (key in seen and (seen[key] != prefix or prefix == dest)):
                raise ValueError(f"迁移路径冲突 {dest}")
            seen[key] = prefix
        files.add(dest.casefold())
        old = PurePosixPath(source)
        if old.suffix.lower() in {".c", ".h", ".s", ".a", ".lib", ".ld", ".sct"}:
            role = product.path_role(source)
            if old.name != parts[-1] or (role and parts[0] != role.capitalize()):
                raise ValueError(f"本阶段禁止更名源码或跨固件移动 {source}")


def _json_bytes(data, old):
    codec = "utf-8-sig" if old.startswith(b"\xef\xbb\xbf") else "utf-8"
    text = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False)
    if old.endswith(b"\n"):
        text += "\n"
    return text.replace("\n", "\r\n" if b"\r\n" in old else "\n").encode(codec)


def _sidecars(files, paths, changed):
    # 板级证据必须先和旧文件一致。这里只更新路径及工程摘要，不修改原理图和行号。
    def relocate(item, path_key="path", hash_key="sha256"):
        old = item[path_key]
        raw = files[old].read_bytes()
        if _digest(raw) != item[hash_key]:
            raise ValueError(f"关联证据已失效 {old}")
        item[path_key] = paths[old]
        item[hash_key] = _digest(changed.get(old, raw))

    for name in ("board-functions.json", "materials/references.json", "debug_session.json"):
        src = ".ambai/" + name
        if src not in files:
            continue
        original = files[src].read_bytes()
        obj = json.loads(original, object_pairs_hook=product._object)
        if name == "board-functions.json":
            for binding in obj["bindings"]:
                relocate(binding, "project_file", "project_sha256")
                for group in ("functions", "groups", "interrupts"):
                    for value in binding.get(group, []):
                        for item in value.get("evidence", []):
                            relocate(item)
        elif name == "materials/references.json":
            for item in obj["references"]:
                relocate(item)
        else:
            targets = {}
            for key, data in obj["targets"].items():
                file, target = key.split("::", 1)
                targets[paths[file] + "::" + target] = data
            obj["targets"] = targets
        changed[src] = _json_bytes(obj, original)


def _destination(spec, root, overlay):
    dest = protection._new_destination(spec["destination"], root, overlay)
    if dest.name.casefold() in product_stage._EXCLUDE | {".ambai"}:
        raise ValueError("副本目录名不能使用工程或版本管理保留名")
    # 源输入通常是已导出的样本。独立于样本并不代表独立于原工作副本。
    for base in spec.get("protected", []):
        anchor = protection._folder(base, optional=True)
        if dest.is_relative_to(anchor) or anchor.is_relative_to(dest):
            raise ValueError("副本位置与受保护的工程或备份目录重叠")
    for parent in dest.parents:
        if (any(os.path.lexists(parent / marker) for marker in (".svn", ".ambai"))
                or any(parent.glob("*.ambaiproj"))):
            raise ValueError("不能在另一个工程或 SVN 工作副本中创建迁移目录")
    return dest


def _prepare(spec, *, selected=None, adaptations=None):
    root = protection._folder(spec["root"])
    overlay = protection._folder(spec["overlay"]) if spec.get("overlay") else root
    dest = _destination(spec, root, overlay)
    files = _files(root) if selected is None else selected
    paths = spec["paths"]
    if set(files) != set(paths) or set(files) != set(spec["inputs"]):
        raise ValueError("迁移映射须列出隔离副本的每份文件")
    _check_paths(paths)
    raw_hashes = {s: _digest(f.read_bytes()) for s, f in files.items()}
    if raw_hashes != spec["inputs"]:
        raise ValueError("隔离输入已变化，请重新核对")
    plan, p = product_stage._draft(dict(root=root, entry=root, uid=spec["uid"], options=spec["options"]))
    manifest = plan["manifest"]
    doc = json.loads(plan["text"])
    if manifest in files and paths[manifest] != manifest:
        raise ValueError("原有产品入口须保留名称")
    if manifest not in files:
        _check_paths({**paths, manifest: manifest})
    changed = {}
    for row in doc["firmware_targets"]:
        src, role = row["project"], row["role"]
        row["project"] = paths[src]
        if src == "CMakePresets.json":
            continue
        if not src.endswith(".uvprojx") or paths[src].split("/")[0] != role.capitalize():
            raise ValueError(f"未识别的原生入口 {src}")
        changed[src] = rewrite_keil(src, files[src].read_bytes(), paths, role)
        opt = str(PurePosixPath(src).with_suffix(".uvoptx"))
        if opt in files:
            changed[opt] = rewrite_keil(opt, files[opt].read_bytes(), paths, role, project_data=changed[src])
    if "CMakePresets.json" in files:
        for src, dst in paths.items():
            if dst in {"CMakePresets.json", "CMakeLists.txt", "App/CMakeLists.txt", "Iap/CMakeLists.txt"}:
                changed[src] = rewrite_cmake(src, files[src].read_bytes(), paths)
    if doc.get("instrument_plan"):
        doc["instrument_plan"] = paths[doc["instrument_plan"]]
    changed[manifest] = _json_bytes(doc, b"\n")
    _sidecars(files, paths, changed)
    if adaptations:
        for src, raw in adaptations.items():
            if (src not in paths or not paths[src].startswith(".ambai/") or src in changed
                    or files[src].suffix.lower() not in {".md", ".json", ".ps1", ".py"}):
                raise ValueError(f"超出辅助文件适配范围 {src}")
            changed[src] = raw
    # 产品专用脚本和测试只能由已审阅的对应文件替换。禁止改写生产源码。
    if overlay != root:
        by_dest = {v: k for k, v in paths.items()}
        for key, f in _files(overlay).items():
            if (key not in by_dest or not key.startswith(".ambai/") or by_dest[key] in changed
                    or f.suffix.lower() not in {".md", ".json", ".ps1", ".py"}):
                raise ValueError(f"超出辅助文件适配范围 {key}")
            changed[by_dest[key]] = f.read_bytes()
    for src, target in paths.items():
        if target.startswith(".ambai/scripts/") and src != target and src not in changed:
            raise ValueError(f"缺少已核对的脚本适配 {target}")
    expected = {paths[s]: h for s, h in raw_hashes.items()}
    expected.update({paths.get(s, s): _digest(raw) for s, raw in changed.items()})
    digest = _digest(protection._json([spec, expected]))
    summary = dict(destination=str(dest), manifest=manifest, files=len(expected),
                   moves=sum(k != v for k, v in paths.items()), adapted=sorted(changed), digest=digest)
    return summary, files, changed, expected, p


def _matches(before, after, paths):
    def bindings(p):
        targets = {t["id"]: t for t in p["targets"]}
        return {(b["role"], targets[b["targetId"]]["backend"]): targets[b["targetId"]]
                for b in p["product"]["bindings"]}

    a, b = bindings(before), bindings(after)
    if (before["uid"] != after["uid"] or after["issues"] or after["product"]["schema"] != 2
            or a.keys() != b.keys() or len(b) != len(after["targets"])):
        raise ValueError("无法重新绑定迁移后的产品入口")
    lookup = {k.casefold(): v for k, v in paths.items()}
    for key, old in a.items():
        new = b[key]
        for field in ("name", "device", "pack", "toolVersion", "defines", "cpu", "flashOrigin", "flashLength",
                      "stem", "preset", "cmakeTarget", "configure"):
            if old.get(field) != new.get(field):
                raise ValueError(f"{key} 构建配置已改变 {field}")
        linker = old.get("linker") or ""
        if lookup.get(linker.casefold(), linker) != (new.get("linker") or ""):
            raise ValueError(f"{key} 链接脚本未同步")
        if new["backend"] == "AC5":
            base = f".ambai/build/{key[0]}/keil/"
            if new["binaryDir"] != base + "output" or new["listingDir"] != base + "listings":
                raise ValueError(f"{key} 构建输出目录未同步")
        for field in ("files", "excludedFiles", "componentFiles"):
            prior = [lookup[f.casefold()] for g in old["groups"] for f in g.get(field, [])]
            current = [f for g in new["groups"] for f in g.get(field, [])]
            if prior != current:
                raise ValueError(f"{key} 原生分组文件或顺序已变化 {field}")


def migrate(spec, *, confirm=None):
    """无确认值只预览。失败保留独立现场，不对原目录进行任何写入或覆盖。"""
    prepared = _prepare(spec)
    if confirm is None:
        return prepared[0]
    return _apply(spec, prepared, confirm, lambda: _files(protection._folder(spec["root"])))


def _apply(spec, prepared, confirm, reread):
    summary, files, changed, expected, p = prepared
    if confirm != summary["digest"]:
        raise ValueError("方案、输入或适配文件已变化，请重新预览")
    root = protection._folder(spec["root"])
    dest = _destination(spec, root, protection._folder(spec["overlay"]) if spec.get("overlay") else root)
    manifest = summary["manifest"]
    if str(dest) != summary["destination"]:
        raise ValueError("输出位置已变化，请重新预览")
    dest.mkdir(mode=0o700)
    # 清单最后写入。目标文件只能新建，绝不打开原文件写入。
    for src in [k for k in files if k != manifest] + [manifest]:
        key = spec["paths"].get(src, src)
        target = dest / key
        folder = dest
        for part in PurePosixPath(key).parts[:-1]:
            folder /= part
            folder.mkdir(exist_ok=True)
            if not stat.S_ISDIR(protection._plain(folder).st_mode):
                raise ValueError("副本目录已变化")
        raw = changed[src] if src in changed else files[src].read_bytes()
        if _digest(raw) != expected[key]:
            raise ValueError(f"复制期间输入已变化 {src}")
        with target.open("xb") as out:
            out.write(raw)
    actual = {s: _digest(f.read_bytes()) for s, f in _files(dest).items()}
    original = {s: _digest(f.read_bytes()) for s, f in reread().items()}
    if actual != expected or original != spec["inputs"]:
        raise ValueError("原件或副本内容已变化，保留现场供检查")
    _matches(p, project.inspect({"entry": dest / manifest}), spec["paths"])
    return {**summary, "entry": str(dest / manifest)}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="从隔离输入和逐文件迁移清单生成独立工程。默认只预览。")
    cli.add_argument("plan", type=Path)
    cli.add_argument("--confirm")
    args = cli.parse_args()
    config = json.loads(args.plan.read_bytes(), object_pairs_hook=product._object)
    print(json.dumps(migrate(config, confirm=args.confirm), ensure_ascii=False, indent=2))

