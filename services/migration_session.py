"""从当前工程的完整保护副本推导迁移计划。预览不写盘，执行不接受外部映射。"""
import os
from pathlib import Path
import shutil
import stat

import migration
import product_stage
import project
import protection
from migration_aux import adaptations
from migration_layout import layout


def _inventory(root):
    files, excluded = {}, {}
    for folder, dirs, names in os.walk(root, onerror=migration._raise):
        for name in dirs[:] + names:
            path = Path(folder) / name
            info = protection._plain(path)
            key = path.relative_to(root).as_posix()
            if name.casefold() in product_stage._EXCLUDE:
                excluded[key] = "版本管理元数据，仅保留在完整备份中"
                if name in dirs:
                    dirs.remove(name)
            elif stat.S_ISREG(info.st_mode):
                files[key] = path
    return files, excluded


def _path_budget(dest, paths, gcc):
    if os.name != "nt":
        return
    # 实测 arm-none-eabi-ar 在 CMake 测试对象达到 261 个字符时无法读取文件。
    probes = list(paths)
    if gcc:
        probes.append(".ambai/build/app/gcc/CMakeFiles/CMakeScratch/TryCompile-000000/"
                      "CMakeFiles/cmTC_00000.dir/testCCompiler.c.obj")
    for name in probes:
        size = len(str(dest / name).encode("utf-16-le")) // 2
        if size >= 260:
            raise ValueError(f"预计路径长度 {size}，请缩短父目录或副本名称后重新预览，例如 D:\\Work。涉及 {name}")


def _saved(req):
    backup = dict(root=req["root"], folder=req["folder"], id=req["id"], digest=req["backupDigest"])
    return protection.verify(backup)


def _current(req):
    saved = _saved(req)
    if protection.preview(req)["digest"] != saved["digest"]:
        raise ValueError("工程内容与所选备份不一致，请重新备份并预览")
    return saved


def _inspect(req):
    dest = protection._folder(req["destination"])
    if dest == Path(req["root"]) or not (dest / req["manifest"]).is_file():
        raise ValueError("请核对迁移目录和入口")
    files = migration._files(dest)
    # 允许重复构建，但忽略范围仅限迁移器明确指定的生成物目录。
    inputs = {key: migration._digest(path.read_bytes()) for key, path in files.items()
              if not key.startswith(".ambai/build/")}
    if migration._digest(protection._json(inputs)) != req["inventory"]:
        raise ValueError("迁移副本已变化，不能沿用原迁移结果。请打开副本核对。")
    p = project.inspect({"entry": dest / req["manifest"]})
    if Path(p["root"]) != dest or p["uid"] != req["uid"] or p["issues"]:
        raise ValueError("迁移后的工程身份或目标已变化")
    return p


def run(op, req):
    if op == "migrationInspect":
        return _inspect(req)
    root, folder = protection._paths(req, offline=op == "copyRecover")
    dest = migration._destination(req, root, folder)
    if op == "copyRecover":
        saved = _saved(req)
        snapshot = Path(saved["folder"])
        plan = protection.recover(snapshot, dest, digest=req["backupDigest"])
        if "confirm" in req:
            if req["confirm"] != plan["token"]:
                raise ValueError("恢复预览已过期")
            protection.recover(snapshot, dest, digest=req["backupDigest"], apply=plan["token"])
        return dict(destination=str(dest), files=saved["files"], token=plan["token"])

    saved = _current(req)
    content = protection._folder(Path(saved["folder"]) / "content")
    files, excluded = _inventory(content)
    paths, skipped = layout(files)
    excluded.update(skipped)
    if not paths or not any(k != v for k, v in paths.items()):
        raise ValueError("未发现需要迁移的旧目录，请使用结构检查或配置副本")
    selected = {k: files[k] for k in paths}
    spec = dict(root=str(root), uid=req["uid"], destination=str(dest), options=req["options"],
                paths=paths, inputs={k: migration._digest(f.read_bytes()) for k, f in selected.items()},
                backup=saved["id"], backupDigest=saved["digest"], protected=[str(folder)])
    prepared = migration._prepare(spec, selected=selected, adaptations=adaptations(selected, paths))
    summary, _, _, expected, p = prepared
    _path_budget(dest, expected, any(t["backend"] == "GCC" for t in p["targets"]))
    if shutil.disk_usage(dest.parent).free < saved["bytes"]:
        raise ValueError("空间不足，请选择空闲空间大于备份大小的目录")
    roles = {b["targetId"]: b["role"] for b in p["product"]["bindings"]}
    targets = [f"{roles[t['id']].upper()} · {t['backend']} · {t['name']}" for t in p["targets"]]
    if op == "migrationPreview":
        return dict(summary, paths=paths, excluded=excluded, targets=targets)
    if op != "migrationApply":
        raise ValueError("未知迁移操作")

    def reread():
        _current(req)
        return selected

    result = migration._apply(spec, prepared, req["confirm"], reread)
    return dict(entry=result["entry"], destination=str(dest), files=len(expected), targets=targets,
                manifest=summary["manifest"], inventory=migration._digest(protection._json(expected)))
