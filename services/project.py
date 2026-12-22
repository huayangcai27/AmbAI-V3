"""只读解析 Keil、CMake 工程。源工程不可作为可执行 Python 导入。"""

import hashlib
import os
import re
import xml.etree.ElementTree as ET
from pathlib import Path

from cmake_image import nested_image
from product import Product, read_document

CODE = {".c", ".cc", ".cpp", ".cxx", ".h", ".hpp", ".s", ".asm", ".inc"}
TEXT = CODE | {
    ".ld",
    ".sct",
    ".icf",
    ".cmake",
    ".txt",
    ".md",
    ".ini",
    ".json",
    ".xml",
    ".uvprojx",
    ".uvproj",
    ".ambaiproj",
    ".svd",
    ".pdsc",
    ".py",
    ".cfg",
    ".rs",
    ".def",
}
SKIP = {
    ".git",
    ".svn",
    ".ambai",
    ".embai",
    "node_modules",
    "objects",
    "listings",
    "build",
    "dist",
    "target",
    ".venv",
    "__pycache__",
    ".idea",
    ".vscode",
    ".cache",
}
UV = {".uvprojx", ".uvproj"}


def decode(raw):
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig"), "UTF-8 BOM"
    try:
        return raw.decode("utf-8"), "UTF-8"
    except UnicodeError:
        text = raw.decode("cp936")
        if text.encode("cp936") != raw:
            raise ValueError("CP936 编码无法无损往返")
        return text, "GBK"


def read(p, limit=12 * 1024 * 1024):
    if p.stat().st_size > limit:
        raise ValueError(f"{p.name} 超出读取上限")
    return decode(p.read_bytes())[0]


def checked(base, value):
    path = (base / value).resolve()
    if not path.is_relative_to(base):
        raise ValueError(f"引用超出当前工程，请打开共同的上级工程目录：{value}")
    return path


def relative(root, base, value):
    return checked(root, base / value.replace("\\", "/")).relative_to(root).as_posix()


def project_root(selected):
    if selected.is_dir():
        return selected
    if selected.suffix.lower() == ".ambaiproj":
        return selected.parent
    folder = selected.parent
    # 最近的清单或旧身份确定产品边界。固件目录中的 CMake 预设仅作后备。
    cmake = None
    for depth, ancestor in enumerate(selected.parents):
        if ancestor == Path.home() or ancestor == Path(ancestor.anchor):
            break
        if next(ancestor.glob("*.ambaiproj"), None):
            return ancestor
        identity = ancestor / ".ambai/project-identity.json"
        if (
            identity.parent.is_symlink() or os.path.isjunction(identity.parent)
            or identity.is_symlink() or identity.exists()
        ):
            return ancestor
        if not cmake and depth <= 2 and (ancestor / "CMakePresets.json").is_file():
            cmake = ancestor
    if cmake:
        return cmake
    if selected.suffix.lower() not in UV:
        return folder
    if folder.name.lower() in ("project", "mdk", "mdk-arm", "keil", "uv4", "project_mdk"):
        return folder.parent
    return folder


def walk(root):
    files = []
    for base, dirs, names in os.walk(root, followlinks=False):
        here = Path(base)
        dirs[:] = sorted(
            d
            for d in dirs
            if d.lower() not in SKIP
            and not d.startswith("cmake-build-")
            and not (here / d).is_symlink()
            and not os.path.isjunction(here / d)
        )
        for name in sorted(names):
            entry = here / name
            if entry.suffix.lower() in TEXT and not entry.is_symlink():
                files.append(entry.relative_to(root).as_posix())
            if len(files) > 35000:
                raise ValueError("文件数量超过 35000，请选择更具体的工程目录。")
    return files


def component_files(doc, root, folder, target, warnings):
    # 只供工程树查看。RTE 的实例由 Keil 管理，不并入普通源文件或更改构建输入。
    by_class = {}
    for item in doc.findall("./RTE/files/file"):
        component = item.find("component")
        if component is None or not component.get("Cclass"):
            continue
        if not any(info.get("name") == target for info in item.findall("./targetInfos/targetInfo")):
            continue
        for instance in item.findall("instance"):
            if instance.get("removed") == "1" or not instance.text:
                continue
            try:
                file = relative(root, folder, instance.text.strip())
            except ValueError as exc:
                warnings.append(str(exc))
                continue
            if (root / file).is_file() and Path(file).suffix.lower() in TEXT:
                by_class.setdefault("::" + component.get("Cclass"), []).append(file)
    return by_class


def option_switch(node, tag):
    # 未声明的选项与明确关闭分开显示。
    return {"1": True, "0": False}.get(node.findtext(tag))


def keil_regions(misc, cpu):
    # ARM 目标页的十行按 ROM1..3、IROM1..2、RAM1..3、IRAM1..2 排列。
    # 器件容量可能大于工程实际分配值，不可用 Cpu 覆盖 OCR_RVCT。
    regions = {}
    startup = misc.findtext("StupSel", "")
    for rw in (False, True):
        kind = "RAM" if rw else "ROM"
        for i in range(5):
            internal = i >= 3
            n = i - 2 if internal else i + 1
            name = ("I" if internal else "") + kind + str(n)
            switch = (("Im" if internal else "Ra") if rw else ("Ir" if internal else "Ro")) + str(n) + "Chk"
            entry = {"enabled": option_switch(misc, switch)}
            if rw:
                entry["noInit"] = option_switch(misc, "NoZi" + str(i + 1))
            elif re.fullmatch(r"\d{1,2}", startup):
                entry["startup"] = bool(int(startup) & (1 << i))
            slot = "OCR_RVCT" + str((6 if rw else 1) + i)
            area = misc.find("OnChipMemories/" + slot)
            if area is None and internal:
                slot = name.removesuffix("1")
                area = misc.find("OnChipMemories/" + slot)
            if area is not None:
                entry.update(
                    start=area.findtext("StartAddress", ""), size=area.findtext("Size", ""), source=slot
                )
            elif internal:
                match = re.search(rf"\b{slot}\(\s*(0x[\da-f]+)\s*,\s*(0x[\da-f]+)\s*\)", cpu, re.I)
                if match:
                    entry.update(start=match[1], size=match[2], source="Cpu")
            regions[name] = entry
    return regions


def keil_options(node, common):
    """仅向选项窗口提供当前目标的已知字段，原有构建、烧录和调试地址继续单独校验。"""
    arm = "TargetOption/TargetArmAds/"
    misc = node.find(arm + "ArmAdsMisc")
    if misc is None:
        misc = ET.Element("ArmAdsMisc")

    def switches(parent, fields):
        return {key: option_switch(parent, tag) for key, tag in fields.items()}

    def compiler(section, flags, choices):
        prefix = arm + section + "/"
        controls = prefix + "VariousControls/"
        return {
            "defines": node.findtext(controls + "Define", ""),
            "undefines": node.findtext(controls + "Undefine", ""),
            "includes": node.findtext(controls + "IncludePath", ""),
            "extra": node.findtext(controls + "MiscControls", ""),
            **{k: option_switch(node, prefix + v) for k, v in flags.items()},
            **{k: node.findtext(prefix + v, "") for k, v in choices.items()},
        }

    linker = arm + "LDads/"
    return {
        "vendor": common.findtext("Vendor", ""),
        "packUrl": common.findtext("PackURL", ""),
        "svd": common.findtext("SFDFile", ""),
        "customSvd": option_switch(common, "bCustSvd"),
        "microLib": option_switch(misc, "useUlib"),
        "bigEndian": option_switch(misc, "BigEnd"),
        "os": misc.findtext("mOS", ""),
        "core": misc.findtext("AdsCpuType", "").strip('"'),
        "regions": keil_regions(misc, common.findtext("Cpu", "")),
        "output": switches(
            common,
            {
                "executable": "CreateExecutable",
                "library": "CreateLib",
                "hex": "CreateHexFile",
                "debug": "DebugInformation",
                "browse": "BrowseInformation",
                "batch": "CreateBatchFile",
            },
        ),
        "listing": switches(
            misc,
            {
                "assembly": "AdsALst",
                "asmXref": "AdsACrf",
                "compiler": "RvctClst",
                "preprocess": "GenPPlst",
                "linker": "AdsLLst",
                "map": "AdsLmap",
                "calls": "AdsLcgr",
                "symbols": "AdsLsym",
                "sizes": "AdsLszi",
                "totals": "AdsLtoi",
                "unused": "AdsLsun",
                "veneers": "AdsLven",
                "xref": "AdsLsxf",
            },
        ),
        "commands": [
            {
                "enabled": option_switch(common, f"{section}/RunUserProg{index}"),
                "command": common.findtext(f"{section}/UserProg{index}Name", ""),
                "stopCode": common.findtext(f"{section}/nStop{code}{index}X", ""),
            }
            for section, code in (("BeforeCompile", "U"), ("BeforeMake", "B"), ("AfterMake", "A"))
            for index in ("1", "2")
        ],
        "c": compiler(
            "Cads",
            {
                "executeOnly": "useXO",
                "split": "SplitLS",
                "ropi": "Ropi",
                "rwpi": "Rwpi",
                "noAuto": "uSurpInc",
                "sections": "OneElfS",
                "lto": "v6Lto",
                "warningsAsErrors": "v6WtE",
                "rtti": "v6Rtti",
                "signedChar": "PlainCh",
                "shortEnums": "vShortEn",
                "shortWchar": "vShortWch",
                "c99": "uC99",
            },
            {"optimization": "Optim", "warnings": "wLevel", "language": "v6Lang", "cpp": "v6LangP"},
        ),
        "asm": compiler(
            "Aads",
            {
                "split": "SplitLS",
                "ropi": "Ropi",
                "rwpi": "Rwpi",
                "noAuto": "uSurpInc",
                "thumb": "thumb",
                "noWarnings": "NoWarn",
            },
            {"assembler": "ClangAsOpt"},
        ),
        "linker": {
            **switches(
                node,
                {
                    "targetLayout": linker + "umfTarg",
                    "ropi": linker + "Ropi",
                    "rwpi": linker + "Rwpi",
                    "noLib": linker + "noStLib",
                    "errors": linker + "RepFail",
                },
            ),
            "ro": node.findtext(linker + "TextAddressRange", ""),
            "rw": node.findtext(linker + "DataAddressRange", ""),
            "xo": node.findtext(linker + "pXoBase", ""),
            "scatter": node.findtext(linker + "ScatterFile", ""),
            "extra": node.findtext(linker + "Misc", ""),
            "disabledWarnings": node.findtext(linker + "DisabledWarnings", ""),
        },
        "utilities": {
            "driver": node.findtext("TargetOption/Utilities/Flash2", ""),
            "useDriver": option_switch(node, "TargetOption/Utilities/bUseTDR"),
            "external": option_switch(node, "TargetOption/Utilities/Flash1/UseExternalTool"),
            "updateBeforeDebug": option_switch(
                node, "TargetOption/Utilities/Flash1/UpdateFlashBeforeDebugging"
            ),
            "image": node.findtext("TargetOption/Utilities/pFcarmOut", ""),
            "group": node.findtext("TargetOption/Utilities/pFcarmGrp", ""),
            "folder": node.findtext("TargetOption/Utilities/pFcArmRoot", ""),
            "listing": option_switch(node, "TargetOption/Utilities/FcArmLst"),
        },
    }


def _group(name, files, excluded):
    row = {"name": name, "files": files}
    if excluded:
        row["excludedFiles"] = list(dict.fromkeys(excluded))
    return row


def optimization_positions(raw):
    """只开放唯一的目标级单字节字段，组、文件、继承值及厂商扩展不写入。"""
    from xml.parsers import expat

    allowed = {
        "TargetCommonOption": set("DebugInformation BrowseInformation".split()),
        "TargetArmAds/ArmAdsMisc": set("AdsALst AdsACrf RvctClst GenPPlst AdsLLst AdsLmap AdsLcgr AdsLsym AdsLszi AdsLtoi AdsLsun AdsLven AdsLsxf".split()),
        "TargetArmAds/Cads": set("OneElfS SplitLS uC99 Optim".split()),
        "TargetArmAds/Aads": set("SplitLS".split()),
        "Utilities/Flash1": set("UpdateFlashBeforeDebugging".split()),
    }
    parser = expat.ParserCreate()
    stack, rows = [], []
    target_path = ["Project", "Targets", "Target"]

    def start(tag, attrs):
        stack.append(tag)
        if stack == target_path:
            rows.append({})
        if stack[:4] != target_path + ["TargetOption"]:
            return
        section = "/".join(stack[4:-1])
        if tag not in allowed.get(section, ()):
            return
        key = "asmSplit" if section == "TargetArmAds/Aads" else tag
        offset = parser.CurrentByteIndex
        name = tag.encode("ascii")
        match = re.match(rb"<" + name + rb">\s*([0-9])\s*</" + name + rb">", raw[offset:offset+128])
        valid = b"1234" if tag == "Optim" else b"01"
        rows[-1].setdefault(key, []).append(
            offset + match.start(1) if match and match[1] in valid else None)

    parser.StartElementHandler = start
    parser.EndElementHandler = lambda tag: stack.pop()
    try:
        parser.Parse(raw, True)
    except (LookupError, ValueError, expat.ExpatError):
        return {}
    digest = hashlib.sha256(raw).hexdigest()
    result = {}
    for index, row in enumerate(rows):
        positions = {k: v[0] for k, v in row.items() if len(v) == 1 and v[0] is not None}
        opt = positions.pop("Optim", None)
        if opt is not None:
            result[index] = dict(offset=opt, level=raw[opt]-49, digest=digest, switches={
                k: dict(offset=v, value=raw[v] == 49) for k, v in positions.items()
            })
    return result


def parse_keil(root, path):
    if path.stat().st_size > 12 * 1024 * 1024:
        raise ValueError(f"{path.name} 超出读取上限")
    raw = path.read_bytes()
    xml = decode(raw)[0]
    if re.search(r"<!DOCTYPE|<!ENTITY", xml, re.I):
        raise ValueError("不支持带外部声明的工程文件")
    doc = ET.fromstring(xml)
    for element in doc.iter():
        element.tag = element.tag.rsplit("}", 1)[-1]
    folder = path.parent
    rel = path.relative_to(root).as_posix()
    positions = optimization_positions(raw)
    for target_index, node in enumerate(doc.findall("./Targets/Target")):
        common = node.find("TargetOption/TargetCommonOption")
        if common is None:
            raise ValueError("缺少 TargetCommonOption")
        name = node.findtext("TargetName", "").strip()
        if not name:
            raise ValueError("Keil 目标名称为空")
        ac6 = node.findtext("uAC6") == "1" or (
            not node.findtext("uAC6") and "ARMCLANG" in node.findtext("pCCUsed", "").upper()
        )
        flavor = "AC6" if ac6 else "AC5"
        warnings, groups, hooks = [], [], []
        for section in ("BeforeCompile", "BeforeMake", "AfterMake"):
            for index in ("1", "2"):
                if common.findtext(f"{section}/RunUserProg{index}") == "1":
                    hooks.append(section + " · " + common.findtext(f"{section}/UserProg{index}Name", ""))
        files = []
        instances = component_files(doc, root, folder, name, warnings)
        for group in node.findall("./Groups/Group"):
            children, excluded = [], []
            skip_group = group.findtext("GroupOption/CommonProperty/IncludeInBuild", "").strip() == "0"
            for item in group.findall("./Files/File"):
                raw = item.findtext("FilePath") or item.findtext("FileName", "")
                if not raw:
                    continue
                try:
                    file = relative(root, folder, raw)
                    children.append(file)
                    files.append(file)
                    # 仅标记明确停用的文件，文件树仍可浏览，未显式设置的项继承分组。
                    if skip_group or any(
                        (flag.text or "").strip() == "0"
                        for flag in item.iterfind("FileOption/CommonProperty/IncludeInBuild")
                    ):
                        excluded.append(file)
                    if not (root / file).is_file():
                        warnings.append("缺少文件 " + file)
                except ValueError as e:
                    warnings.append(str(e))
            label = group.findtext("GroupName") or "Sources"
            row = _group(label, children, excluded)
            if label in instances:
                row["componentFiles"] = [f for f in dict.fromkeys(instances[label]) if f not in children]
            groups.append(row)
        arm = "TargetOption/TargetArmAds/"
        controls = arm + "Cads/VariousControls/"
        includes = node.findtext(controls + "IncludePath", "")
        defines = node.findtext(controls + "Define", "")
        linker = node.findtext(arm + "LDads/ScatterFile", "")
        needs_linker = linker and node.findtext(arm + "LDads/umfTarg", "0") == "0"
        linker_path = relative(root, folder, linker) if needs_linker else ""
        if linker_path and not (root / linker_path).is_file():
            warnings.append("缺少分散加载文件 " + linker_path)
        output = common.findtext("OutputDirectory") or "."
        stem = common.findtext("OutputName") or name
        if re.search(r'[/\\:*?"<>|]', stem) or stem in {".", ".."}:
            raise ValueError("不支持的 Keil 输出名 " + stem)
        rom = re.search(r"\bIROM\((0x[\da-f]+),\s*(0x[\da-f]+)\)", common.findtext("Cpu", ""), re.I)
        components = []
        for component in doc.findall("./RTE/components/component"):
            refs = [n.get("name") for n in component.findall("./targetInfos/targetInfo")]
            if refs and name not in refs:
                continue
            item = " · ".join(
                component.get(k) for k in ("Cclass", "Cgroup", "Csub", "Cversion") if component.get(k)
            )
            if item:
                components.append(item)
        yield dict(
            id=f"{flavor}|{rel}|{name}",
            components=components,
            options=keil_options(node, common),
            **({"optimEdit": positions[target_index]} if not ac6 and target_index in positions else {}),
            backend=flavor,
            name=name,
            label=name,
            flashOrigin=int(rom[1], 16) if rom else None,
            flashLength=int(rom[2], 16) if rom else None,
            project=rel,
            device=common.findtext("Device", "").lstrip("-"),
            pack=common.findtext("PackID", ""),
            groups=groups,
            hooks=hooks,
            issues=warnings,
            binaryDir=relative(root, folder, output),
            stem=stem,
            listingDir=relative(root, folder, common.findtext("ListingPath") or output),
            linker=linker_path,
            defines=re.split(r"[,\s]+", defines.strip()) if defines else [],
            includes=[s.strip() for s in includes.split(";") if s.strip()],
            cpu=common.findtext("Cpu", ""),
            toolVersion=node.findtext("pCCUsed", ""),
        )


def merge_presets(records, name, stack=()):
    if name in stack or name not in records:
        raise ValueError("CMake 预设继承关系无效 " + name)
    item = records[name]
    parents = item.get("inherits", [])
    merged, cache = {}, {}
    for parent in reversed([parents] if isinstance(parents, str) else parents):
        inherited = merge_presets(records, parent, stack + (name,))
        merged.update(inherited)
        cache.update(inherited.get("cacheVariables", {}))
    merged.update(item)
    # 子预设只覆盖指定的缓存键，不能丢掉继承的 FIRMWARE_ROLE。
    cache.update(item.get("cacheVariables", {}))
    if cache:
        merged["cacheVariables"] = cache
    return merged


def cmake_groups(root, folder, target, files):
    # 配置阶段不运行任意 CMake 代码。优先读静态声明，构建后可读取编译数据库。
    groups = {}
    for filename in files:
        if Path(filename).name != "CMakeLists.txt" or not (root / filename).is_relative_to(folder):
            continue
        cmake = read(root / filename)
        for m in re.finditer(
            r"(?is)\b(?:add_executable|target_sources|add_library)\s*\(\s*\"?([^\s\"\)]+)\"?(.*?)\)", cmake
        ):
            if target and m[1] != target:
                continue
            for q in re.finditer(
                r'(?i)(?:"([^"]+\.(?:c|cpp|cc|s|h))"|([^\s"]+\.(?:c|cpp|cc|s|h))(?=\s|$))', m[2]
            ):
                raw = q[1] or q[2]
                if "$" in raw:
                    continue
                try:
                    file = relative(root, (root / filename).parent, raw)
                except ValueError:
                    continue
                if file in files:
                    group = raw.replace("\\", "/").split("/")[0] if "/" in raw else "APP"
                    groups.setdefault(group.upper(), []).append(file)
    return [{"name": k, "files": list(dict.fromkeys(v))} for k, v in groups.items()]


def gcc_options(root, folder, files, target, meta, nested_script=None):
    # 只预览当前目标明确引用的 .ld 和字面量区段，不执行 CMake 或对链接表达式求值。
    regions = {}
    result = {"regions": regions}
    if meta.get("flash_origin") is not None and meta.get("flash_length") is not None:
        regions["IROM1"] = dict(
            start=meta["flash_origin"], size=meta["flash_length"], source="CMakePresets.json"
        )
    cmake = folder / "CMakeLists.txt"
    if cmake.relative_to(root).as_posix() not in files:
        return result
    try:
        source = re.sub(r"#[^\r\n]*", "", read(cmake))
        owner = r"\x24\{AMBAI_TARGET\}" if "managed" in meta else re.escape(target)
        flags = re.findall(rf"(?is)\btarget_link_options\(\s*{owner}\s+([^()]*)\)", source)
        scripts = re.findall(
            r'(?:^|[\s"])-T\$\{CMAKE_CURRENT_SOURCE_DIR\}/([^"$;\r\n]+\.ld)"', " ".join(flags)
        )
        if nested_script and not scripts:
            name = relative(root, folder, nested_script)
        elif len(scripts) == 1:
            name = relative(root, folder, scripts[0])
        else:
            return result
        if name not in files:
            return result
        text = re.sub(r"/\*.*?\*/", "", read(root / name), flags=re.S)
    except (OSError, ValueError) as exc:
        result["issue"] = f"无法预览链接脚本 · {exc}"
        return result
    result["script"] = name
    entry = re.search(r"\bENTRY\s*\(\s*(\w+)\s*\)", text)
    if entry:
        result["entry"] = entry[1]
    block = re.search(r"\bMEMORY\s*\{([^{}]*)\}", text)
    if not block:
        return result
    for line in block[1].splitlines():
        match = re.fullmatch(
            r"\s*(FLASH|RAM)\s*(?:\([^)]*\))?\s*:\s*ORIGIN\s*=\s*(0x[\da-f]+|\d+)\s*,"
            r"\s*LENGTH\s*=\s*(0x[\da-f]+|\d+)([km]?)\s*;?\s*",
            line,
            re.I,
        )
        if match:
            if len(match[3]) > 12:
                result["issue"] = "链接脚本中的区段长度超出可显示范围"
                continue
            length = int(match[3], 16 if match[3].lower().startswith("0x") else 10)
            length *= {"": 1, "k": 1024, "m": 1048576}[match[4].lower()]
            key = "IROM1" if match[1].upper() == "FLASH" else "IRAM1"
            regions[key] = dict(start=match[2], size=length, source=name)
    return result


def parse_gcc(root, path, files, roles=None):
    data = read_document(path, read)
    folder = path.parent

    def load(filename):
        if filename not in files:
            raise ValueError("未纳入当前工程")
        return read(checked(root, filename))

    rel = path.relative_to(root).as_posix()
    if path.name == "CMakePresets.json":
        presets = {p["name"]: p for p in data.get("configurePresets", [])}
        builds = {p["name"]: p for p in data.get("buildPresets", [])}
        if (
            len(presets) != len(data.get("configurePresets", []))
            or len(builds) != len(data.get("buildPresets", []))
        ):
            raise ValueError("CMake 预设名称重复")
        if not builds:
            builds = {
                name: dict(name=name, configurePreset=name)
                for name, p in presets.items()
                if not p.get("hidden")
            }
    else:
        raise ValueError("请选择 CMakePresets.json")
    for key, raw in builds.items():
        if raw.get("hidden"):
            continue
        build = merge_presets(builds, key)
        cfg_name = build["configurePreset"]
        cfg = merge_presets(presets, cfg_name)
        binary = cfg.get("binaryDir", "")
        if not binary:
            raise ValueError(f"预设 {key} 缺少独立 binaryDir")
        for var, value in (
            ("sourceDir", folder.as_posix()),
            ("sourceDirName", folder.name),
            ("presetName", cfg_name),
            ("generator", cfg.get("generator", "")),
        ):
            binary = binary.replace("\x24{" + var + "}", value)
        if "$" in binary:
            raise ValueError(f"暂不支持预设变量 {binary}")
        out = relative(root, folder, binary)
        if out in [".", folder.relative_to(root).as_posix()]:
            raise ValueError("需要独立的构建目录，禁止原地生成")
        targets = build.get("targets") or [""]
        meta = build.get("vendor", {}).get("ambai/firmware/1.0", {})
        if not isinstance(meta, dict) or not all(isinstance(meta.get(k, ""), str) for k in ("device", "pack")):
            raise ValueError(f"预设 {key} 的器件或芯片包声明无效")
        configured_role = cfg.get("cacheVariables", {}).get("FIRMWARE_ROLE")
        if isinstance(configured_role, dict):
            configured_role = configured_role.get("value")
        if configured_role is not None and "role" in meta and configured_role != meta["role"]:
            raise ValueError(f"预设 {key} 的固件角色与 {cfg_name} 的 FIRMWARE_ROLE 冲突")
        for target in [targets] if isinstance(targets, str) else targets:
            if not isinstance(target, str):
                raise ValueError(f"预设 {key} 的目标名称无效")
            name = target or key
            label = build.get("displayName", key)
            if len(targets) > 1 and isinstance(targets, list):
                label += " / " + name
            script, stem = nested_image(
                load, dict(project=rel, configure=cfg_name, cmakeTarget=target), configured_role
            )
            output_name = cfg.get("cacheVariables", {}).get("FIRMWARE_OUTPUT_NAME", stem or name)
            if isinstance(output_name, dict):
                output_name = output_name["value"]
            extra = {}
            if meta.get("format") == "ambai-gcc/1" and folder == root:
                profile = meta["managed"]
                groups = [
                    _group(
                        group["name"],
                        [f["file"] for f in group["files"]],
                        [f["file"] for f in group["files"] if f.get("excluded") is True],
                    )
                    for group in profile["groups"]
                ]
                extra = {"managed": profile, "profileHash": hashlib.sha256(path.read_bytes()).hexdigest()}
            else:
                groups = cmake_groups(root, folder, target, files)
            tid = f"GCC|{rel}|{key}|{target}"
            if roles is not None and ("role" in meta or configured_role in ("app", "iap")):
                roles[tid] = meta.get("role", configured_role)
            yield dict(
                id=tid,
                backend="GCC",
                options=gcc_options(root, folder, files, target, meta, script),
                project=rel,
                name=name,
                label=label.removesuffix(" · GCC"),
                preset=key if data.get("buildPresets") else "",
                configure=cfg_name,
                cmakeTarget=target,
                device=meta.get("device", ""),
                pack=meta.get("pack", ""),
                stem=output_name,
                binaryDir=out,
                listingDir=out,
                linker="demo.ld" if extra else "",
                flashOrigin=meta.get("flash_origin"),
                flashLength=meta.get("flash_length"),
                groups=groups,
                issues=["缺少文件 " + f for g in groups for f in g["files"] if f not in files],
                hooks=["CMakeLists.txt / " + cfg_name + " · CMake 配置与构建命令"],
                defines=profile["defines"] if extra else [],
                includes=profile["includes"] if extra else [],
                cpu="Cortex-M4 · Thumb · Ninja" if extra else cfg.get("generator", ""),
                toolVersion="",
                **extra,
            )


def inspect(request):
    from build_inputs import extra_inputs

    selected = Path(request["entry"])
    if selected.is_symlink():
        raise ValueError("请选择实际工程入口，不能通过链接打开")
    entry = selected.resolve(strict=True)
    root = project_root(entry)
    if root in [Path(root.anchor), Path.home()]:
        raise ValueError("请选择具体工程目录")
    if (
        not entry.is_dir()
        and entry.suffix.lower() not in UV | {".ambaiproj"}
        and entry.name not in {"CMakeLists.txt", "CMakePresets.json"}
    ):
        raise ValueError("请选择 .ambaiproj、.uvprojx、.uvproj 或 CMake 工程")
    product = Product(root, read)
    files = walk(root)
    targets, issues, roles = [], [], {}
    for file in files:
        path = root / file
        if path.suffix.lower() not in UV and path.name != "CMakePresets.json":
            continue
        if not product.includes(file):
            continue
        try:
            parser = parse_keil(root, path) if path.suffix.lower() in UV else parse_gcc(root, path, files, roles)
            rows = list(parser)
            if len({t["id"] for t in rows}) != len(rows):
                raise ValueError("同一工程文件内的目标重复")
            targets.extend(rows)
        except (OSError, ValueError, ET.ParseError, KeyError, TypeError, AttributeError, RecursionError) as e:
            issues.append(f"{file} · {e}")
    direct = ""
    if not entry.is_dir() and entry.suffix.lower() != ".ambaiproj":
        native = entry.with_name("CMakePresets.json") if entry.name == "CMakeLists.txt" else entry
        direct = native.relative_to(root).as_posix()
    native_targets = targets
    targets = product.bind(native_targets, roles, direct)
    # 仅供同一原生工程的输出碰撞与清理校验使用，不新增可选构建入口。
    selected_ids = {t["id"] for t in targets}
    projects = {t["project"] for t in targets}
    hidden = [
        {k: t[k] for k in ("id", "backend", "project", "binaryDir", "listingDir", "stem", "label")}
        for t in native_targets if t["project"] in projects and t["id"] not in selected_ids
    ]
    issues.extend(product.info["issues"])
    if not targets and not issues:
        issues.append("未发现 Keil 目标或 CMake 构建预设。可继续浏览文件，未转换工程。")
    return dict(
        root=str(root),
        uid=product.uid,
        product=product.info,
        buildInputs=extra_inputs(root, [t["binaryDir"] for t in targets if t["backend"] == "GCC"]),
        entry=str(entry),
        file=entry.relative_to(root).as_posix(),
        title=root.name,
        targets=targets,
        **({"hiddenTargets": hidden} if hidden else {}),
        files=files,
        readOnlyFiles={f: True for f in files if not os.access(root / f, os.W_OK)},
        issues=issues,
    )


def fingerprint(request):
    from build_inputs import LINK_INPUTS, extra_inputs

    root = Path(request["root"]).resolve(strict=True)
    excluded = [checked(root, x) for x in request.get("outputs", []) if x != "."]
    hasher = hashlib.sha256()
    # SCT 可能是 Keil 自动生成的中间文件。以显式输入和构建清单为准。
    inputs = set(extra_inputs(root, request.get("outputs", [])))
    for f in walk(root):
        path = root / f
        if path.suffix.lower() in {".md", ".svd", ".sct"} or any(path.is_relative_to(out) for out in excluded):
            continue
        inputs.add(f)
    explicit = set(request.get("inputs", []))
    explicit.update(f for f in request.get("sources", []) if Path(f).suffix.lower() in CODE | LINK_INPUTS)
    for f in explicit - inputs:
        path = checked(root, f)
        if path.is_file():
            inputs.add(path.relative_to(root).as_posix())
    for f in sorted(inputs):
        path = root / f
        hasher.update(f.encode("utf8") + b"\0")
        with path.open("rb") as stream:
            hasher.update(hashlib.file_digest(stream, "sha256").digest())
    return hasher.hexdigest()
