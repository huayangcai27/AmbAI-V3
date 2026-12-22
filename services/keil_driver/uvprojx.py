""".uvprojx 只读解析：目标、分组/文件、器件/工具链/输出与 Flash/调试只读摘要。

不写回工程文件，兼容 UTF-8（含 BOM）与 GBK。
"""

from __future__ import annotations

import os
import xml.etree.ElementTree as ET
from typing import Any

from .errors import DriverError

SUFFIXES = (".uvprojx", ".uvproj")


def decode_project_bytes(data: bytes) -> tuple[str, str]:
    if data.startswith(b"\xef\xbb\xbf"):
        return data.decode("utf-8-sig"), "UTF-8 BOM"
    try:
        return data.decode("utf-8"), "UTF-8"
    except UnicodeDecodeError:
        try:
            return data.decode("gbk"), "GBK"
        except UnicodeDecodeError as exc:
            raise DriverError(
                "PARSE_FAILED",
                "无法识别工程文件编码（仅支持 UTF-8/GBK）",
                risk="read_only",
                next_actions=[{"code": "check_project", "label": "确认工程文件未损坏", "tool": None}],
            ) from exc


def _text(node: ET.Element | None, path: str, default: str = "") -> str:
    if node is None:
        return default
    found = node.find(path)
    if found is None or found.text is None:
        return default
    return found.text.strip()


def _int(node: ET.Element | None, path: str, default: int | None = None) -> int | None:
    raw = _text(node, path, "")
    if not raw:
        return default
    try:
        return int(raw, 0)
    except ValueError:
        return default


def _toolset(target: ET.Element) -> str:
    toolset = _text(target, "ToolsetName")
    used = _text(target, "TargetOption/TargetArmAds/Cads/VariousControls/pCCUsed")
    ac6 = _int(target, "TargetOption/TargetArmAds/ArmAdsMisc/uAC6", 0)
    if "GCC" in toolset.upper() or "GCC" in used.upper():
        return "GCC"
    if ac6 == 1 or "ARMCLANG" in used.upper() or "AC6" in toolset.upper():
        return "AC6"
    if used or "ARM" in toolset.upper():
        return "AC5"
    return toolset or "unknown"


def _read_root(path: str) -> tuple[ET.Element, str]:
    if not isinstance(path, str) or not path:
        raise DriverError("INVALID_PARAM", "缺少 .uvprojx 路径", risk="read_only")
    if not path.lower().endswith(SUFFIXES):
        raise DriverError(
            "INVALID_PARAM",
            "仅支持解析 .uvprojx/.uvproj 工程",
            risk="read_only",
            next_actions=[{"code": "select_project", "label": "选择 Keil 工程文件", "tool": None}],
        )
    if not os.path.isfile(path):
        raise DriverError("INVALID_PARAM", f"工程文件不存在：{path}", risk="read_only")
    try:
        raw = open(path, "rb").read()
    except OSError as exc:
        raise DriverError("PARSE_FAILED", f"读取工程文件失败：{exc}", risk="read_only") from exc
    text, encoding = decode_project_bytes(raw)
    try:
        return ET.fromstring(text), encoding
    except ET.ParseError as exc:
        raise DriverError(
            "PARSE_FAILED",
            f"工程文件 XML 解析失败：{exc}",
            risk="read_only",
            next_actions=[{"code": "open_in_keil", "label": "在 Keil 中打开并检查工程", "tool": None}],
        ) from exc


def list_targets(path: str) -> list[dict[str, Any]]:
    root, encoding = _read_root(path)
    rows: list[dict[str, Any]] = []
    for target in root.findall("Targets/Target"):
        row = {
            "name": _text(target, "TargetName"),
            "device": _text(target, "TargetOption/TargetCommonOption/Device"),
            "toolset": _toolset(target),
            "cpu": _text(target, "TargetOption/TargetCommonOption/Cpu"),
            "outputName": _text(target, "TargetOption/TargetCommonOption/OutputName"),
            "encoding": encoding,
        }
        if row["name"]:
            rows.append(row)
    return rows


def list_groups(path: str, target: str | None = None) -> list[dict[str, Any]]:
    root, _ = _read_root(path)
    return _groups(root, target)


def _groups(root: ET.Element, target: str | None) -> list[dict[str, Any]]:
    # 常规工程把 Groups 放在各个 Target 下，旧格式也可能在根节点共享。
    nodes = root.findall("Targets/Target")
    if target:
        nodes = [node for node in nodes if _text(node, "TargetName") == target]
        if len(nodes) != 1:
            raise DriverError("INVALID_PARAM", "工程目标不存在或不唯一，请刷新工程", risk="read_only")
    owners = [node for node in nodes if node.find("Groups") is not None] or [root]
    rows: list[dict[str, Any]] = []
    for group in (entry for owner in owners for entry in owner.findall("Groups/Group")):
        name = _text(group, "GroupName")
        files: list[dict[str, str]] = []
        for item in group.findall("Files/File"):
            files.append(
                {
                    "name": _text(item, "FileName"),
                    "path": _text(item, "FilePath"),
                    "type": _text(item, "FileType"),
                }
            )
        rows.append({"name": name, "files": files})
    return rows


def read_config(path: str, selected: str | None = None) -> dict[str, Any]:
    root, encoding = _read_root(path)
    targets: list[dict[str, Any]] = []
    for target in root.findall("Targets/Target"):
        name = _text(target, "TargetName")
        if not name:
            continue
        update_before_debug = _int(target, "TargetOption/Utilities/Flash1/UpdateFlashBeforeDebugging")
        if update_before_debug is None:
            update_before_debug = _int(target, "TargetOption/Debug/UpdateFlashBeforeDebugging")
        targets.append(
            {
                "name": name,
                "device": _text(target, "TargetOption/TargetCommonOption/Device"),
                "toolset": _toolset(target),
                "cpu": _text(target, "TargetOption/TargetCommonOption/Cpu"),
                "outputName": _text(target, "TargetOption/TargetCommonOption/OutputName"),
                "outputDirectory": _text(target, "TargetOption/TargetCommonOption/OutputDirectory"),
                "listingPath": _text(target, "TargetOption/TargetCommonOption/ListingPath"),
                "scatterFile": _text(target, "TargetOption/TargetArmAds/LDads/ScatterFile"),
                "debugger": _text(target, "TargetOption/Debug/Option/Name")
                or _text(target, "TargetOption/Debug/SimDllName")
                or _text(target, "TargetOption/Debug/sDllName"),
                "flash": {
                    "updateBeforeDebugging": update_before_debug,
                    "driver": _text(target, "TargetOption/Utilities/Flash1/Driver"),
                    "algorithm": _text(target, "TargetOption/Utilities/Flash1/FlashAlgorithm"),
                },
                "writeFields": {
                    "optimization": _text(target, "TargetOption/TargetArmAds/Cads/Optim"),
                    "microlib": _int(target, "TargetOption/TargetArmAds/ArmAdsMisc/useUlib", 0) == 1,
                },
            }
        )
    return {
        "file": os.path.abspath(path),
        "encoding": encoding,
        "readOnly": True,
        "targets": targets,
        "groups": _groups(root, selected),
    }


def read_project(path: str, target: str | None = None) -> dict[str, Any]:
    config = read_config(path, target)
    return {
        "file": config["file"],
        "encoding": config["encoding"],
        "readOnly": True,
        "targets": config["targets"],
        "groups": config["groups"],
    }
