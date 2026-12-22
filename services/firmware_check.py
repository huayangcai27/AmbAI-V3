"""从已绑定原生目标读取版本与 Flash 声明。静态检查不代表实际编译或实测。"""

import re
from pathlib import Path, PurePosixPath

from cmake_image import nested_image
from product import path_role, supported_compiler
from project import checked, read


_VERSION_KEYS = {
    "SOFTWARE_CODE", "SOFTWARE_VERSION", "FIRMWARE_SOFTWARE_CODE",
    "FW_RELEASE_NUMBER", "FW_VERSION_IS_TEST", "FW_DEVELOPMENT_NUMBER",
}
_C_TOKENS = re.compile(r"""/\*.*?(?:\*/|\Z)|//[^\r\n]*|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'""", re.S)
_ASSIGNMENT = re.compile(r"\bSoftData\s*\.\s*(Softcode|Softversion)\s*=(?!=)\s*([^;]*)(;|$)")


def has_modbus_function(source):
    clean = _C_TOKENS.sub(" ", source)
    return bool(re.search(r"\b\w*modbus\w*\s*\([^;{}]*\)\s*\{", clean, re.I))


def _number(raw, base=0):
    """仅接受完整 C 整数字面量，不执行表达式，也不把 010 当十进制。"""
    token = raw.strip()
    while token.startswith("(") and token.endswith(")"):
        token = token[1:-1].strip()
    m = re.fullmatch(r"(0[xX][0-9a-fA-F]{1,8}|0|[1-9][0-9]{0,9})(?:[uU](?:ll?|LL?)?|(?:ll?|LL?)[uU]?)?", token)
    if not m:
        return None
    literal = m[1]
    radix = 16 if literal.lower().startswith("0x") else 10
    if base and base != radix:
        return None
    return int(literal, radix)


def _fields(source, header):
    # C 先续行再处理注释。字符串保留非数字占位，防止错误接受相邻字面量。
    source = re.sub(r"\\\r?\n", "", source)
    clean = _C_TOKENS.sub(lambda m: " " if m[0].startswith("/") else '""', source)
    lines = [s.strip() for s in clean.splitlines() if s.strip()]
    if header and lines and re.fullmatch(r"#\s*pragma\s+once", lines[0]):
        lines = lines[1:]
    if header and len(lines) >= 3:
        guard = re.fullmatch(r"#\s*ifndef\s+(\w+)", lines[0])
        if guard and re.fullmatch(r"#\s*define\s+" + guard[1], lines[1]) and re.fullmatch(r"#\s*endif", lines[-1]):
            lines = lines[2:-1]

    values = {}
    conditional = depth = 0
    previous = ""
    for line in lines:
        if line.startswith("#"):
            directive = re.match(r"#\s*(\w+)\b\s*(.*)", line)
            if not directive:
                continue
            op, body = directive.groups()
            if op in {"if", "ifdef", "ifndef"}:
                conditional += 1
            elif op == "endif":
                conditional -= 1
            elif op in {"else", "elif"} and not conditional:
                return {name: None for name in values}
            elif header and op in {"define", "undef"}:
                definition = re.match(r"(\w+)\b(.*)", body)
                if not definition or definition[1] not in _VERSION_KEYS:
                    continue
                key, raw = definition.groups()
                base = {"SOFTWARE_CODE": 10, "SOFTWARE_VERSION": 16}.get(key, 0)
                valid = op == "define" and not conditional and key not in values and raw[:1].isspace()
                values[key] = _number(raw, base) if valid else None
            continue
        if header:
            continue
        # 兼容旧工程中的简单赋值。分支、嵌套代码块、重复赋值及表达式均待人工确认。
        for match in _ASSIGNMENT.finditer(line):
            prefix = line[:match.start()].rstrip()
            context = prefix or previous
            level = depth + prefix.count("{") - prefix.count("}")
            key = match[1]
            valid = (not conditional and key not in values and match[3]
                     and level <= 1 and (not context or context.endswith(("{", ";", "}"))))
            values[key] = _number(match[2]) if valid else None
        depth += line.count("{") - line.count("}")
        previous = line
    return values if not conditional else {name: None for name in values}


def _version_sources(root, files, role, targets, add):
    # 只看目标分组中的源码和对应 user/Version.h，避开测试、旧副本与同名的另一固件。
    headers, sources, active, excluded = set(), set(), set(), set()

    def keys(names):
        return {PurePosixPath(name.replace("\\", "/").casefold()).as_posix() for name in names}

    for t in targets:
        native = PurePosixPath(t["project"].replace("\\", "/").casefold())
        folder = native.parent
        # 如 App/project/gcc/CMakePresets.json，user 与 project 同级。
        if path_role(native.as_posix()) == role:
            folder = PurePosixPath(native.parts[0])
        else:
            for index, part in enumerate(folder.parts):
                if part in {"project", "mdk", "mdk-arm", "keil", "uv4", "project_mdk"}:
                    folder = PurePosixPath(*folder.parts[:index])
                    break
        if folder == PurePosixPath(".") and f"{role}/user/version.h" in files:
            folder /= role
        headers.add((folder / "user/version.h").as_posix())
        for group in t.get("groups", []):
            disabled = keys(group.get("excludedFiles", []))
            excluded.update(disabled)
            active.update(keys(group["files"]) - disabled)
    for filename in active:
        path = PurePosixPath(filename)
        if path.name == "version.h" or (path.parent.name == "user" and len(path.parts) <= 3):
            headers.add(path.with_name("version.h").as_posix())
        if path.suffix == ".c":
            sources.add(filename)
    # 禁止从默认目录重新引入已停用的头文件，另一组明确启用同一路径时保留。
    headers.difference_update(excluded - active)

    for is_header, names in ((True, headers), (False, sources)):
        matches = []
        for key in sorted(names):
            if key not in files or path_role(key) not in (None, role):
                continue
            filename = files[key]
            try:
                text = read(checked(root, filename))
            except (OSError, ValueError, RuntimeError):
                add("warning", "version", filename, "无法读取软件编号检查所需文件" if role == "iap" else "无法读取版本检查所需文件",
                    "检查路径、权限及编码。", role)
                continue
            if not is_header and "SoftData" not in text:
                continue
            values = _fields(text, is_header)
            # IAP 只核对软件编号。历史版本字段不能占用候选位置或产生版本告警。
            if role == "iap":
                values = {k: v for k, v in values.items() if k in ("SOFTWARE_CODE", "FIRMWARE_SOFTWARE_CODE", "Softcode")}
            if values:
                matches.append((filename, values))
        if matches:
            return matches
    return []


def _read_version(root, files, role, targets, add):
    row = {"role": role}
    origins = {}
    for target in targets:
        prefix = re.match(r"([1-9][0-9]{0,4})_[^_]+_[^_]+_.+", target.get("stem", ""))
        if prefix:
            origins.setdefault(int(prefix[1]), target["project"])
    if len(origins) == 1:
        row["buildCode"] = next(iter(origins))
    elif origins:
        add("warning", "version", targets[0]["project"], "同一固件存在多个输出编号前缀", "核对不同工具链的输出命名。", role)

    candidates = _version_sources(root, files, role, targets, add)
    if not candidates:
        if role == "iap":
            return row
        suffix = f"，仅见输出前缀 {row['buildCode']}" if "buildCode" in row else ""
        origin = origins.get(row.get("buildCode"), targets[0]["project"])
        add("warning", "version", origin, "未找到可识别的版本定义" + suffix,
            "核对本固件的 user/Version.h，输出名前缀不能代替源码编号。", role)
        return row
    if len(candidates) > 1:
        add("error", "version", candidates[0][0], "发现多处软件编号定义" if role == "iap" else "发现多处版本定义",
            "核对来源，包含 " + candidates[1][0] + "。", role)
        return row

    path, fields = candidates[0]
    row["source"] = path
    if role == "iap":
        if len(fields) != 1:
            add("error", "version", path, "发现多处 IAP 软件编号定义", "核对参编条件和编号来源。", role)
            return row
        key, code = next(iter(fields.items()))
        version = None
        if key != "SOFTWARE_CODE":
            row["legacy"] = True
        if not code or code > 0xFFFF:
            add("warning", "version", path, "IAP 软件编号无法确定", "核对编号取值和条件编译。", role)
            return row
    elif "SOFTWARE_CODE" in fields or "SOFTWARE_VERSION" in fields:
        code, version = fields.get("SOFTWARE_CODE"), fields.get("SOFTWARE_VERSION")
        if fields.keys() - {"SOFTWARE_CODE", "SOFTWARE_VERSION", "FW_DEVELOPMENT_NUMBER"}:
            add("error", "version", path, "新旧版本宏同时存在", "核对参编条件和协议引用，确认唯一版本来源。", role)
            return row
    else:
        row["legacy"] = True
        code, version = fields.get("Softcode"), fields.get("Softversion")
        if "FIRMWARE_SOFTWARE_CODE" in fields:
            code = fields["FIRMWARE_SOFTWARE_CODE"]
            release, special = fields.get("FW_RELEASE_NUMBER"), fields.get("FW_VERSION_IS_TEST")
            if release is not None and release <= 0x7FFF and special in (0, 1):
                version = release | (special << 15)
        add("info", "version", path, "沿用旧版固件字段", "迁移前核对协议、升级校验和构建脚本。", role)

    for key, value in (("code", code), ("version", version)):
        if value is not None and value <= 0xFFFF:
            row[key] = value
    if role == "app" and ("code" not in row or "version" not in row):
        add("warning", "version", path, "编号或版本无法唯一确定",
            "核对条件编译、重复定义和取值，编号应为十进制，版本应为 16 位十六进制。", role)
    if "code" in row and "buildCode" in row and row["code"] != row["buildCode"]:
        add("error", "version", path, f"源码编号 {row['code']} 与输出前缀 {row['buildCode']} 不一致",
            "发布前核对软件编号和协议兼容性，保留旧值供迁移。", role)
    if "FW_DEVELOPMENT_NUMBER" in fields:
        development = fields["FW_DEVELOPMENT_NUMBER"]
        if development is not None:
            row["development"] = development
        if development != 0:
            add("warning", "version", path, "旧研发版本值非零或无法确认",
                "迁移时核对已有研发版本寄存器，保留地址并固定返回 0。", role)
    return row


def _region(start, size):
    origin, length = (_number(str(v)) for v in (start, size))
    if origin is None or not length or origin + length > 0x100000000:
        return None
    return origin, origin + length


def _area(pair):
    return f"0x{pair[0]:08X} + 0x{pair[1] - pair[0]:X}"


def _gcc_region(root, files, target, role):
    def load(filename):
        return read(checked(root, files[filename.casefold()]))

    try:
        path = target.get("options", {}).get("script") or nested_image(load, target, role)[0]
        if not path:
            return None, None
        text = re.sub(r"/\*.*?\*/", " ", load(path), flags=re.S)
        if re.search(r"\bINCLUDE\b|/\*|^\s*#", text, re.M):
            return None, None
        block, = re.findall(r"\bMEMORY\s*\{([^{}]*)\}", text)
        # 禁止将分到下一行的表达式前半段当作完整长度。
        entries = [s.strip() for s in block.splitlines() if s.strip()]
        if any(not re.match(r"\w+\s*(?:\([^)]*\))?\s*:", s) for s in entries):
            return None, None
        line, = [s for s in entries if re.match(r"FLASH\b", s, re.I)]
        field = re.fullmatch(
            r"\s*FLASH\s*(?:\([^)]*\))?\s*:\s*ORIGIN\s*=\s*(0x[\da-f]+|\d+)\s*,"
            r"\s*LENGTH\s*=\s*(0x[\da-f]+|\d+)([km]?)\s*;?\s*", line, re.I)
        if field:
            length = _number(field[2])
            if length:
                length *= {"": 1, "k": 1024, "m": 1048576}[field[3].lower()]
                return path, _region(field[1], length)
    except (KeyError, TypeError, ValueError, OSError, RuntimeError):
        # 声明、参数或脚本不能唯一确定，保留待核对提示，不尝试运行 CMake。
        pass
    return None, None


def _check_target(root, files, target, role, add):
    path, backend = target["project"], target["backend"]
    if not supported_compiler(target):
        add("error", "compiler", path, f"{backend} 目标未明确指定受支持的编译器",
            "核对 Keil 的 Arm Compiler V5.06 update 7 (build 960) 及实际构建日志。", role)

    # 复用工程解析得到的两个独立来源。CPU 声明不能覆盖实际启用的 OCR_RVCT4。
    configured = _region(target.get("flashOrigin"), target.get("flashLength"))
    options = target.get("options", {})
    region = options.get("regions", {}).get("IROM1", {})
    if backend == "GCC":
        source, active = _gcc_region(root, files, target, role)
    else:
        source = region.get("source", "")
        active = _region(region.get("start"), region.get("size")) if region.get("enabled") is not False else None
    if active and configured and active != configured:
        declared = "预设" if backend == "GCC" else "CPU/IROM"
        add("error", "partition", source if backend == "GCC" else path,
            f"{declared} 为 {_area(configured)}，{source} 为 {_area(active)}",
            "两处 Flash 声明不一致，核对实际链接范围和 MAP，不能据此断言固件越界。", role)
    if not configured and (target.get("flashOrigin") is not None or target.get("flashLength") is not None):
        add("error", "partition", path, "Flash 起址或区长无效", "核对正区长和 32 位地址范围。", role)
    if not active and not configured:
        add("warning", "partition", path, "未取得有效 Flash 分区", "提供有效的起址与区长。", role)
    elif backend == "GCC" and not active:
        add("info", "partition", path, "尚未从 GCC 链接脚本交叉核对分区", "对照实际使用的 .ld 文件和 MAP。", role)
    elif backend != "GCC" and (target.get("linker") or options.get("linker", {}).get("targetLayout") is False):
        add("warning", "partition", path, "目标布局不直接控制链接分区", "核对分散加载设置和实际 MAP。", role)
    elif backend != "GCC" and (source != "OCR_RVCT4" or not configured):
        add("warning", "partition", path, "CPU/IROM 与 OCR_RVCT4 尚未交叉核对",
            "缺少独立的 Flash 声明，核对目标页与实际链接范围。", role)
    elif not active:
        add("warning", "partition", path, "无法确认启用的 IROM1 区间", "核对目标页和链接页的实际分区。", role)
    return active or configured


def inspect_firmware(root: Path, project: dict) -> dict:
    """仅核对清单或已识别角色，未绑定目标不推断为 APP 或 IAP。"""
    firmware, findings = [], []
    roles = {b["targetId"]: b["role"] for b in project.get("product", {}).get("bindings", [])}
    groups = {"app": [], "iap": []}
    partitions = {"app": set(), "iap": set()}
    files = {f.casefold(): f for f in project["files"]}

    def add(level, category, path, message, action, role):
        item = dict(level=level, category=category, path=path, message=message, action=action)
        if role:
            item["role"] = role
        findings.append(item)

    for target in project["targets"]:
        role = roles.get(target["id"])
        area = _check_target(root, files, target, role, add)
        if role in groups:
            groups[role].append(target)
            if area:
                partitions[role].add(area)
    for role, targets in groups.items():
        if not targets:
            continue
        firmware.append(_read_version(root, files, role, targets, add))
        if len(partitions[role]) > 1:
            ranges = "、".join(_area(pair) for pair in sorted(partitions[role]))
            add("error", "partition", targets[0]["project"], f"同一固件的分区不一致，分别为 {ranges}",
                "核对各工具链的链接配置和升级范围。", role)

    if len(firmware) == 2:
        app, iap = firmware
        if "code" in app and "code" in iap and app["code"] != iap["code"]:
            add("error", "version", iap["source"], f"APP 编号 {app['code']} 与 IAP 编号 {iap['code']} 不一致",
                "核对两侧软件编号，软件版本只由 APP 维护。", "iap")
        # 区间为左闭右开，相邻不重叠，允许存在独立的保留区。
        if any(a < d and c < b for a, b in partitions["app"] for c, d in partitions["iap"]):
            add("error", "partition", groups["app"][0]["project"], "APP 和 IAP 的 Flash 分区重叠",
                "逐项核对链接地址、升级范围和保留区，暂缓合并发布。", "app")
    return dict(firmware=firmware, findings=findings)
