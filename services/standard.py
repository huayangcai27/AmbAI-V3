"""工程概览按磁盘事实生成，只给出整理候选，不执行工程中的命令。"""

import os
import re
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath, PureWindowsPath

import project
from sheet_archive import summary as sheet_summary
from build_inputs import SCRIPTS
from firmware_check import has_modbus_function, inspect_firmware
from product import path_role

LAYERS = {"user", "task", "app", "protocol", "drv", "bsp", "common"}
LAYER_ALIASES = {"src", "inc"}
META = {".git", ".gitignore", ".gitattributes", ".gitmodules"}


def _role_folders(p):
    targets = {t["id"]: t for t in p["targets"]}
    folders = {}
    for binding in p["product"]["bindings"]:
        role = binding["role"]
        target = targets[binding["targetId"]]
        native = target["project"]
        if path_role(native) == role:
            folders[native.split("/", 1)[0]] = role
        elif native == "CMakePresets.json":
            # 一个根预设可分派到两个固件目录。目录还须有该角色的分组引用作证。
            for group in target["groups"]:
                for file in group["files"]:
                    if path_role(file) == role:
                        folders[file.split("/", 1)[0]] = role
    return folders


def _destination(parts, role):
    # 仅对确认的自研层给出候选。厂商库、第三方、启动及未知层随原目录保留。
    layer = parts[1].lower()
    if layer not in LAYERS or len(parts) not in (3, 4):
        return None
    if len(parts) == 4 and parts[2].lower() not in LAYER_ALIASES:
        return None
    file = PurePosixPath(parts[-1])
    if file.suffix.lower() not in (".c", ".h") or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]*", file.stem):
        return None
    if file.stem.lower().startswith(("system_", "startup_", "core_", "at32", "stm32")):
        return None
    if file.stem.lower() in {"main", "include", "includes", "version", "board"}:
        layer = "user"
    name = file.stem.capitalize()
    if name == "Includes":
        name = "Include"
    return "/".join([role.capitalize(), layer, name + file.suffix.lower()])


def _review_collisions(root, plan, pairs, add):
    # Windows 按大小写不敏感比较。逐级核对，不能沿链接去读工程外目录。
    entries = {}

    def occupied(source, destination):
        parent = root
        for part in PurePosixPath(destination).parts:
            if parent not in entries:
                names = defaultdict(list)
                for path in parent.iterdir():
                    names[path.name.casefold()].append(path)
                entries[parent] = names
            paths = entries[parent].get(part.casefold())
            if not paths:
                return False
            if len(paths) > 1:
                return True
            parent = paths[0]
            if parent.is_symlink() or os.path.isjunction(parent):
                return True
            if not parent.is_dir():
                break
        # 同一个文件只改大小写不等同于覆盖另一个文件。
        return parent.relative_to(root).as_posix() != source.rstrip("/")

    by_dest = defaultdict(list)
    for item in plan:
        if item.get("destination"):
            by_dest[item["destination"].casefold()].append(item)
    for group in by_dest.values():
        for item in group:
            destination, src = item["destination"], item["file"]
            if len(group) > 1 or occupied(src, destination):
                item.update(kind="review", reason="候选路径冲突，须先解决同名文件或目录")
                add("error", "structure", src, "候选路径冲突 " + destination, "保留所有原件，核对内容并指定新路径。")

    for members in pairs.values():
        states = {item["kind"] for item in members}
        for item in members:
            if item["kind"] != "move":
                continue
            if "review" in states:
                item.update(kind="review", reason="配对文件需要核对，先共同确认位置和引用")
            elif "preserve" in states:
                item.pop("destination")
                item.update(kind="preserve", reason="同名配对文件暂时保留，核对包含关系后一起整理")
    held = {item["file"].split("/", 1)[0] for item in plan if item["kind"] != "move"}
    for item in plan:
        if item["kind"] == "move" and item["file"].endswith("/") and item["file"][:-1] in held:
            item.update(kind="review", reason="目录中有保留或待核对项，先确认文件范围及相对引用")


def _source_plan(root, p, report, add):
    plan = report["proposals"]
    folders = _role_folders(p)
    roles = {b["targetId"]: b["role"] for b in p["product"]["bindings"]}
    compiled, disabled = set(), set()
    # 工程树保留停用项。检查参编关系时只取该目标实际启用的文件。
    conflicts = set()
    for target in p["targets"]:
        role = roles.get(target["id"])
        for group in target["groups"]:
            excluded = {f.casefold() for f in group.get("excludedFiles", [])}
            disabled.update(excluded)
            for file in group["files"] + group.get("componentFiles", []):
                lower = file.casefold()
                if lower in excluded or not role:
                    continue
                compiled.add(lower)
                source = PurePosixPath(lower)
                if len(source.parts) < 3 or source.parts[1] not in LAYERS:
                    continue
                other = path_role(lower)
                if other and role != other and lower not in conflicts:
                    conflicts.add(lower)
                    add("error", "structure", file, f"{role.upper()} 引用了 {other.upper()} 的自研文件",
                        "分别维护两个固件的生产源码，检查编译组、间接包含和链接依赖。")
    for folder, role in folders.items():
        if folder != role.capitalize():
            plan.append(dict(file=folder + "/", destination=role.capitalize() + "/", kind="move",
                             reason="同步清单、原生工程、脚本及链接引用"))
    unlisted, names = [], []
    pairs = defaultdict(list)
    for file in p["files"]:
        path = PurePosixPath(file)
        parts = path.parts
        if len(parts) < 3 or parts[0] not in folders:
            continue
        role = folders[parts[0]]
        dest = _destination(parts, role)
        if not dest:
            continue
        lower = file.casefold()
        if lower in conflicts:
            item = dict(file=file, kind="review", reason="存在跨固件引用，先核对来源和参编范围")
        elif lower in disabled and lower in compiled:
            item = dict(file=file, kind="review", reason="各编译组启用状态不同，逐项保留原设置")
        elif lower in disabled or (lower.endswith(".c") and lower not in compiled):
            if lower.endswith(".c"):
                unlisted.append(file)
            reason = "编译组已明确停用，保留原设置" if lower in disabled else "未在已绑定目标中直接列出，保留并检查间接引用"
            item = dict(file=file, kind="preserve", reason=reason)
        elif file != dest:
            names.append(file)
            item = dict(file=file, destination=dest, kind="move", reason="统一固件目录、文件名和配对位置，核对包含关系")
        else:
            continue
        plan.append(item)
        # 同一固件、同一业务层下的 src/inc 视为一对。不同层的同名模块不能互相影响。
        pairs[parts[0], parts[1].casefold(), path.stem.casefold()].append(item)
    if unlisted:
        # 仅返回同一固件中可核对的参编文件名，不把同名函数当作功能等价的证明。
        roots = {f.split("/")[0] for f in unlisted if PurePosixPath(f).stem.lower().startswith("modbus")}
        related = []
        if roots:
            candidates = (f for f in p["files"] if f.split("/")[0] in roots and f.lower().endswith(".c")
                          and f.casefold() in compiled and _destination(PurePosixPath(f).parts, folders[f.split("/")[0]]))
            for i, file in enumerate(candidates):
                if i >= 64 or len(related) >= 3:
                    break
                try:
                    if has_modbus_function(project.read(project.checked(root, file), 256 * 1024)):
                        related.append(file)
                except (OSError, ValueError, RuntimeError):
                    continue
        add("warning", "structure", unlisted[0], f"{len(unlisted)} 个自研源文件未直接列入已启用的编译组",
            "在迁移预览中核对间接包含、备用文件和手工构建入口。不会自动加编或删除。",
            unlisted=unlisted, modbusFiles=related)
    if names or any(folder != role.capitalize() for folder, role in folders.items()):
        add("info", "structure", names[0] if names else next(iter(folders)), "固件目录或文件命名与标准不同",
            "先核对迁移预览中的路径和参编关系，再决定是否整理。")
    if (root / "Doc文档").is_dir() and not (root / "Doc文档").is_symlink() and not os.path.isjunction(root / "Doc文档"):
        plan.append(dict(file="Doc文档/", destination="Docs/", kind="move", reason="保留资料原件，核对文档链接"))
    for file in report["scripts"]:
        if file.casefold().startswith(".ambai/build/"):
            plan.append(dict(file=file, destination=".ambai/scripts/" + file[len(".ambai/build/"):],
                             kind="move", reason="构建脚本与产物分开，先修正调用路径并验证"))
    _review_collisions(root, plan, pairs, add)


def _check_includes(root, target, add):
    # Keil IncludePath 以原生工程目录为基准。外部路径、宏和链接只列提示，不访问目标。
    if target["backend"] == "GCC":
        return
    project_file = target["project"]
    base = (root / project_file).parent
    for entry in dict.fromkeys(target["includes"]):
        name = entry.strip('"')
        path = PureWindowsPath(name)
        if path.anchor or any(char in name for char in "$%<>|*?:"):
            add("info", "structure", project_file, "外部或动态包含目录 " + entry,
                "按编译环境核对实际展开位置，当前未读取外部目录。")
            continue
        folder = Path(os.path.normpath(base.joinpath(*path.parts)))
        try:
            relative = folder.relative_to(root)
            current = root
            for part in relative.parts:
                current /= part
                if current.is_symlink() or os.path.isjunction(current):
                    raise ValueError
            if not current.is_dir():
                add("warning", "structure", project_file, "未找到包含目录 " + entry,
                    "核对旧路径、未纳入交接的依赖或已停用模块。编译通过也不自动删除引用。", missingInclude=entry)
        except (ValueError, OSError):
            add("warning", "structure", project_file, "无法在工程内部核对包含目录 " + entry,
                "请检查越界引用、链接或读取权限。未访问外部目录。")


def _check_names(root, meta, firmware, add):
    # 只有五段式产品目录提供编号证据。旧工程的 3_ 或 2S-4S 不能推导出软件编号或版本。
    if not firmware:
        return
    primary = next((f for f in firmware if f["role"] == "app"), firmware[0])
    match = re.fullmatch(r"([0-9]+)_(.+)_([VT])([0-9]+[xX]*)", root.name)
    if primary["role"] == "iap" and not match:
        # 独立 IAP 使用角色后缀，同时兼容历史目录名。
        match = re.fullmatch(r"([0-9]+)_(.+)_IAP", root.name)
    if not match or match[2].count("_") < 2:
        if meta["schema"] == 2:
            add("info", "structure", ".", "根目录未采用完整的产品命名",
                "按编号、产品型号、芯片、功能核对，独立 IAP 用 _IAP 后缀。" if primary["role"] == "iap" else
                "按编号、产品型号、芯片、功能、版本系列核对。不会自动重命名工作副本。")
        return
    code, fields = match[1], match[2]
    if "code" in primary and code != str(primary["code"]):
        add("error", "version", primary["source"], f"目录编号 {code} 与源码编号 {primary['code']} 不一致",
            "核对产品身份、协议和发布文件名。普通编译可继续，正式发布前须解决。")
    if meta["schema"] == 2 and all(meta[k] for k in ("model", "chip", "description")):
        expected = "_".join((meta["model"], meta["chip"], meta["description"]))
        if fields != expected:
            add("warning", "entry", meta["manifest"], "目录中的型号、芯片或功能与产品清单不同",
                "清单字段组合为 " + expected + "。核对派生关系和目录，不自动改名。")
    if primary["role"] == "app" and "version" in primary:
        kind, series = match[3], match[4]
        version = primary["version"]
        letter = "T" if version & 0x8000 else "V"
        digits = str(version & 0x7FFF)
        if letter != kind or not re.fullmatch(series.lower().replace("x", "[0-9]"), digits):
            name = primary["role"].upper() + " " + letter + digits
            add("error", "version", primary["source"], f"{name} 与目录版本系列 {kind}{series} 不一致",
                "双固件目录以 APP 为准。核对常规版与特殊版的产品归属，发布前解决差异。")


def _check_release(root, meta, firmware, add):
    # 这里只核对交付结构。历史正式版允许与开发中的版本不同，不从文件名推断已完成合并。
    folder = root / "Release"
    if folder.is_symlink() or os.path.isjunction(folder):
        add("warning", "delivery", "Release", "正式目录是链接，未读取目标内容", "核对真实位置和原始交付记录。")
        return
    if not folder.exists():
        return
    if not folder.is_dir():
        add("error", "delivery", "Release", "同名文件占用了正式目录", "保留原件，单独核对文件来源。")
        return
    try:
        entries = list(folder.iterdir())
        if not entries:
            return
        regular = [f for f in entries if not f.is_symlink() and not os.path.isjunction(f) and f.is_file()]
        pair = len(entries) == len(regular) == 2 and {f.suffix for f in regular} == {".hex", ".bin"}
        pair = pair and regular[0].stem == regular[1].stem and all(f.stat().st_size for f in regular)
    except OSError:
        add("warning", "delivery", "Release", "无法完整读取正式目录", "核对文件是否被占用和本机读取权限。")
        return
    if not pair:
        add("warning", "delivery", "Release", "正式目录未形成唯一的同名 HEX 和 BIN",
            "仅保留当前正式版的两个非空文件。先核对历史和可恢复性，不自动清理。")
        return
    if len(firmware) == 2:
        stem = regular[0].stem
        name = re.fullmatch(r"([0-9]+)_(.+)_[VT][0-9]+_APP", stem)
        if not name or name[2].count("_") < 2:
            add("warning", "delivery", "Release", "双固件交付文件名不符合 _APP 规则",
                "按编号、型号、芯片、功能、软件版本和 APP 命名。合并 HEX 和 APP 升级 BIN 同名。")
            return
        if meta["schema"] == 2:
            app = next(row for row in firmware if row["role"] == "app")
            fields = "_".join((meta["model"], meta["chip"], meta["description"]))
            if (not app.get("legacy") and "code" in app and str(app["code"]) != name[1]) or fields != name[2]:
                add("warning", "delivery", "Release", "正式文件名与当前产品信息不同",
                    "核对软件编号、型号、芯片及功能。保留历史正式版，避免覆盖其他产品的固件。")
        add("info", "delivery", "Release", "已发现同名交付文件 " + stem,
            "本次只核对目录与命名。合并范围、APP 升级内容及发布依据须另行验证。")


def inspect_standard(request):
    p = project.inspect({"entry": request["entry"]})
    if request.get("keilOnly") is True:
        p["targets"] = [t for t in p["targets"] if t["backend"] == "AC5"]
    # 工程发生变化时不把新结果套在旧目标和权限上。
    if any(p[key] != request[key] for key in ("uid", "root", "product", "targets") if key in request):
        raise ValueError("工程身份或原生目标已变化，请重新打开工程后核对。")
    root = Path(p["root"])
    meta = p["product"]
    if request.get("keilOnly") is True:
        visible = {t["id"] for t in p["targets"]}
        meta["bindings"] = [b for b in meta["bindings"] if b["targetId"] in visible]
    scripts = [name for name in p["buildInputs"] if PurePosixPath(name).suffix.lower() in SCRIPTS]
    report = inspect_firmware(root, p)
    report.update(proposals=[], **sheet_summary(root), scripts=scripts,
                  workingCopy=(root / ".svn").is_dir() and not (root / ".svn").is_symlink()
                  and not os.path.isjunction(root / ".svn"))
    plan = report["proposals"]

    def add(level, category, file, message, action, **detail):
        report["findings"].append(dict(level=level, category=category, path=file, message=message, action=action, **detail))

    if not meta["manifest"]:
        add("info", "entry", ".", "未找到唯一的产品清单", "先按原生工程浏览，核对角色后再建立 .ambaiproj。")
    elif meta["schema"] == 1:
        add("info", "entry", meta["manifest"], "沿用旧版产品清单", "保留原工程身份，补全产品字段后再迁移。")
    for issue in p["issues"]:
        add("error" if meta["selectionBlocked"] else "warning", "entry", meta["manifest"] or p["file"],
            issue, "核对工程入口、目标路径、预设和版本，修改后重新打开。")
    for hidden in p.get("hiddenTargets", []):
        add("warning", "structure", hidden["project"], "另有未绑定的原生目标 " + hidden["label"],
            "仅核对清单已绑定目标的参编关系。保留其他目标和文件，另行检查引用。")
    roles = {b["targetId"]: b["role"] for b in meta["bindings"]}
    for target in p["targets"]:
        file = target["project"]
        _check_includes(root, target, add)
        if any(path.replace("\\", "/").split("/")[0].casefold() == "release"
               for path in (target["binaryDir"], target["listingDir"])):
            add("error", "structure", file, "普通构建输出指向正式 Release 目录",
                "先将编译与清单输出改到独立工作目录，保护正式固件。")
        if target["id"] not in roles:
            add("warning", "entry", file, "尚未确认固件角色 " + target["name"], "保留原生目标，核实后在产品清单中指定角色。")
        if meta["chip"] and target["device"] and meta["chip"].casefold() != target["device"].casefold():
            add("error", "entry", file, f"清单芯片 {meta['chip']} 与原生配置 {target['device']} 不一致",
                "核对器件、封装和存储容量。")
        for issue in target["issues"]:
            add("warning", "structure", file, issue, "核对原生工程及外部依赖，重新构建确认。")
    mixed = [s for s in scripts if s.casefold().startswith(".ambai/build/")]
    if mixed:
        add("warning", "handoff", mixed[0], f"构建目录仍有 {len(mixed)} 个脚本", "禁止整目录清理。先核对构建和验证入口。")
    for entry in sorted(root.iterdir()):
        if entry.name.casefold() in META:
            plan.append(dict(file=entry.name, kind="review", reason="先备份本地历史、未提交内容与关联源码，再单独确认清理"))
    if plan:
        add("warning", "handoff", plan[0]["file"], "工程含旧 Git 管理文件", "已列入待核对项，本次检查不删除、不提交。")
    _check_names(root, meta, report["firmware"], add)
    _check_release(root, meta, report["firmware"], add)
    _source_plan(root, p, report, add)
    report["findings"].sort(key=lambda item: ("error", "warning", "info").index(item["level"]))
    report["checkedAt"] = datetime.now(UTC).isoformat()
    return report
