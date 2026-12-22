"""为双固件的静态 CMake 工程同步路径。只改声明，不运行工程命令。"""

import codecs
import json
import re
import shlex
from collections import Counter

from cmake_image import _commands
from product import _object


def _presets(text):
    document = json.loads(text, object_pairs_hook=_object)
    configs = document["configurePresets"]
    roles = [c["cacheVariables"]["FIRMWARE_ROLE"] for c in configs]
    if sorted(roles) != ["app", "iap"] or any(c.get("inherits") for c in configs):
        raise ValueError("需要 APP、IAP 各一个独立的 GCC 配置预设")
    for config, role in zip(configs, roles):
        config["binaryDir"] = "${sourceDir}/.ambai/build/" + role + "/gcc"
    return json.dumps(document, ensure_ascii=False, indent=2, allow_nan=False) + "\n"


def _root(text, paths):
    # 仅改角色分支引用的源码目录，保留第二参数、链接选项和后处理。
    branch = re.compile(
        r'(?m)(^(?:if|elseif)\(FIRMWARE_ROLE STREQUAL "(app|iap)"\)\n[ \t]*add_subdirectory\(")'
        r'([^"$;\n]+)(" \2\))'
    )
    roles = sorted(m[2] for m in branch.finditer(text))
    count = sum(name == "add_subdirectory" for name, _ in _commands(text))
    if roles != ["app", "iap"] or count != 2:
        raise ValueError("无法唯一确认 CMake 的两个固件分支")

    def subdir(match):
        new = match[2].capitalize()
        if paths.get(match[3] + "/CMakeLists.txt") != new + "/CMakeLists.txt":
            raise ValueError("CMake 子工程与角色不一致 · " + match[3])
        return match[1] + new + match[4]

    return branch.sub(subdir, text)


def _block(header, files):
    return header + "\n" + "".join(f'  "{file}"\n' for file in files) + ")\n"


def _firmware(source, text, paths):
    old = source.split("/")[0]
    folder = paths[source].split("/")[0]
    role = folder.lower()
    if folder not in ("App", "Iap") or paths[source] != folder + "/CMakeLists.txt":
        raise ValueError("子工程应位于对应的固件目录")
    commands = _commands(text)
    tail = ["target_include_directories", "target_compile_definitions", "firmware_image"]
    if not commands or commands[0][0] != "add_executable" or [c[0] for c in commands[-3:]] != tail:
        raise ValueError("不支持该 CMake 目标的声明方式")
    target, *files = shlex.split(commands[0][1])
    owner, scope, *includes = shlex.split(commands[-3][1])
    if (target, owner, scope) != (role, role, "PRIVATE"):
        raise ValueError("CMake 目标与固件角色不一致")

    def moved(file):
        dest = paths.get(old + "/" + file, "")
        if not dest.startswith(folder + "/") or not re.fullmatch(r"[\w./+-]+", dest) or ".." in dest.split("/"):
            raise ValueError("引用未映射或超出固件范围 · " + file)
        return dest[len(folder) + 1:]

    # add_executable 决定参编和链接次序。分组只反映所在层，不扫描并添加其他源文件。
    result = _block(f"add_executable({role}", map(moved, files))
    groups = {}
    listed = []
    for name, args in commands[1:-3]:
        label, kind, *members = shlex.split(args)
        if name != "source_group" or kind != "FILES":
            raise ValueError("仅支持明确列出文件的 CMake 分组")
        listed.extend(members)
        for member in members:
            path = moved(member)
            group = label if label in {"libraries", "startup"} else path.split("/")[0]
            groups.setdefault(group, []).append(path)
    if Counter(listed) != Counter(files):
        raise ValueError("CMake 分组与参编清单不一致")
    for name, members in groups.items():
        result += _block(f'source_group("{name}" FILES', members)

    # 按原包含目录的先后顺序展开。一个 inc 可拆到多个层，只取直属头文件。
    folders = []
    for inc in includes:
        if inc.startswith("${CMAKE_SOURCE_DIR}/cmake/"):
            folders.append(inc)
            continue
        heads = [p for p in paths if p.endswith(".h") and p.rpartition("/")[0] == old + "/" + inc]
        if not heads and role == "iap" and inc == "DRV/inc":
            continue  # 已核对旧 IAP 没有这个目录。
        if not heads:
            raise ValueError("未找到头文件映射 · " + inc)
        expanded = {moved(p[len(old) + 1:]).rpartition("/")[0] for p in heads}
        folders.extend(sorted(expanded, key=str.casefold))
    result += _block(f"target_include_directories({role} PRIVATE", dict.fromkeys(folders))
    prefix, marker, suffix = text.partition("target_compile_definitions(")
    if not marker or "#" in prefix:
        raise ValueError("无法无损保留 CMake 自定义声明")
    return result + marker + suffix


def rewrite_cmake(source: str, data: bytes, paths: dict[str, str]) -> bytes:
    """将一份已核对的 CMake 入口映射到新工程，保留 UTF-8 标记及换行。"""
    codec = "utf-8-sig" if data.startswith(codecs.BOM_UTF8) else "utf-8"
    eol = "\r\n" if b"\r\n" in data else "\n"
    try:
        text = data.decode(codec).replace("\r\n", "\n")
        if "\r" in text or text.replace("\n", eol).encode(codec) != data:
            raise ValueError("换行格式不一致，需先核对")
        if source == "CMakePresets.json":
            text = _presets(text)
        elif source == "CMakeLists.txt":
            text = _root(text, paths)
        elif source.count("/") == 1 and source.endswith("/CMakeLists.txt"):
            text = _firmware(source, text, paths)
        else:
            raise ValueError("不支持该入口")
    except (KeyError, TypeError, IndexError, ValueError) as exc:
        raise ValueError(f"无法同步 {source} · {str(exc) or '无法识别的声明'}") from exc
    return text.replace("\n", eol).encode(codec)
