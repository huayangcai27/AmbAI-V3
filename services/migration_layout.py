"""旧版双固件目录的逐文件映射。仅处理调用方已核验的相对路径。"""

from pathlib import Path, PurePosixPath

from build_inputs import LINK_INPUTS, SCRIPTS
from product import path_role
from project import CODE, UV
from standard import LAYERS, LAYER_ALIASES


_BUILD_INPUTS = CODE | UV | LINK_INPUTS | SCRIPTS | {".uvoptx", ".ambaiproj"}


def _output(path):
    # 输出目录也可能存放构建输入。只放行 CMake 探测文件和 Keil 输出的散装载文件。
    ext = path.suffix.lower()
    generated = (
        ("CMakeFiles" in path.parts and (ext == ".cmake" or path.name in {"CMakeCCompilerId.c", "CMakeCXXCompilerId.cpp"}))
        or path.name == "cmake_install.cmake"
        or (ext == ".sct" and path.parent.name.lower() in {"obj", "objects", "output"})
    )
    if not generated and (ext in _BUILD_INPUTS or path.name in {"CMakeLists.txt", "CMakePresets.json"}):
        raise ValueError(f"输出目录含待核对的工程文件 {path}")
    return None, "旧构建记录"


def _metadata(path):
    _, folder, *rest = path.parts
    if folder == "cache":
        return None, "旧缓存"
    if folder == "workflow" and rest[:2] != ["spec", "project"]:
        return None, "旧平台和历史工作流"
    if folder == "tests" and (rest[:1] == ["instrument"] or {".work", "__pycache__"}.intersection(rest)):
        return None, "本机测试状态及缓存"
    if folder == "build":
        if path.suffix.lower() not in {".py", ".ps1"}:
            return _output(path)
        return "/".join([".ambai", "scripts", *rest]), ""
    if folder == "docs":
        return "/".join([".ambai", "knowledge", *rest]), ""
    return str(path), ""


def _firmware(path, role):
    _, *tail = path.parts
    layer, stem, ext = tail[0].lower(), path.stem.lower(), path.suffix.lower()
    if layer in {"obj", "objects", "output", "listings", "build"}:
        return _output(path)
    if layer in {"协议点表", "软件验证记录"}:
        return "/".join(["Docs", *tail]), ""
    if ext == ".log" or path.name.lower().endswith("log.txt"):
        return None, "旧编译与设备日志"
    if ".uvguix." in path.name.lower() and ext not in _BUILD_INPUTS:
        return None, "个人窗口状态"
    if path.name == "clean_build_keep_hex_bin.bat":
        return None, "停用的旧输出清理工具"
    if len(tail) == 1 and ext in {".pdf", ".schdoc"}:
        return "Docs/原理图/" + path.name, ""
    if layer in LAYERS and ext in {".c", ".h"} and (
        len(tail) == 2 or (len(tail) == 3 and tail[1].lower() in LAYER_ALIASES)
    ):
        # 仅合并已识别的 src 和 inc。文件名保持原样，避免改变固件 include 语义。
        if stem in {"main", "include", "includes", "version", "board"}:
            layer = "user"
        elif stem.startswith(("app_modbus_", "modbus_")) or stem in {"iap_ymodem", "ymodem", "download"}:
            layer = "protocol"
        elif stem.startswith("task_"):
            layer = "task"
        return "/".join([role.capitalize(), layer, path.name]), ""
    if layer in {"libraries", "project"} or (len(tail) == 1 and (path.name == "CMakeLists.txt" or ext == ".pack")):
        return "/".join([role.capitalize(), *tail]), ""
    raise ValueError(f"无法确认固件文件的迁移位置 {path}")


def layout(files: dict[str, Path]) -> tuple[dict[str, str], dict[str, str]]:
    paths, excluded, roots, destinations = {}, {}, {}, {}
    for key in sorted(files):
        path = PurePosixPath(key)
        first = path.parts[0]
        role = path_role(key)
        if role:
            if roots.setdefault(role, first) != first:
                raise ValueError(f"{role.upper()} 有多个根目录 {roots[role]}、{first}")
            target, reason = _firmware(path, role)
        elif first == ".ambai" and len(path.parts) > 1:
            target, reason = _metadata(path)
        elif first == "build":
            target, reason = _output(path)
        elif first in {"Doc文档", "Docs"} and len(path.parts) > 1:
            target = "/".join(["Docs", *path.parts[1:]])
        elif first == "cmake" or key in {"CMakeLists.txt", "CMakePresets.json"} or (
            len(path.parts) == 1 and path.suffix.lower() == ".ambaiproj"
        ):
            target = key
        else:
            raise ValueError(f"无法确认迁移位置，请先核对 {key}")
        if target is None:
            excluded[key] = reason
            continue
        other = destinations.setdefault(target.casefold(), key)
        if other != key:
            raise ValueError(f"迁移目标冲突 {other}、{key} 均指向 {target}")
        paths[key] = target
    return paths, excluded
