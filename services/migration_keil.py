"""隔离迁移时按文件映射重定向单目标 Keil 工程与调试索引，不读取磁盘。"""

import posixpath
import re
from collections import Counter, defaultdict
from copy import deepcopy
from itertools import groupby
from pathlib import PurePosixPath, PureWindowsPath
from xml.etree import ElementTree as ET

from standard import LAYERS


class _References:
    def __init__(self, source, paths, role):
        self.role = role
        self.base = posixpath.dirname(source)
        self.files = {src.casefold(): dest for src, dest in paths.items()}
        if len(self.files) != len(paths):
            raise ValueError("Keil 输入路径存在大小写冲突")
        self.folder = posixpath.dirname(self.files[source.casefold()])
        self.headers = defaultdict(set)
        for src, dest in self.files.items():
            if src.endswith(".h"):
                self.headers[posixpath.dirname(src)].add(posixpath.dirname(dest))

    def key(self, path):
        part = PureWindowsPath(path)
        key = posixpath.normpath(posixpath.join(self.base, part.as_posix())).casefold()
        if part.anchor or key == ".." or key.startswith("../"):
            raise ValueError(f"Keil 引用超出工程范围 {path}")
        return key

    def relative(self, dest):
        return posixpath.relpath(dest, self.folder).replace("/", "\\")

    def mapped(self, path):
        key = self.key(path)
        if key not in self.files:
            raise ValueError(f"Keil 引用缺少对应文件 {path}")
        return self.files[key]

    def includes(self, text):
        result = []
        # 旧目录拆成多个业务层时，仅在它原来的搜索位置展开，不递归搜索整个库。
        for old in text.split(";"):
            key = self.key(old)
            if key == self.base.split("/")[0].casefold():
                result.append(self.relative(self.folder.split("/")[0]))
                continue
            folders = self.headers.get(key)
            if not folders:
                # 旧 IAP 的 DRV/inc 没有对应文件，不能引用 APP 的驱动补齐。
                if (self.role == "iap" and key.endswith("/drv/inc")
                        and not any(k.startswith(key + "/") for k in self.files)):
                    continue
                raise ValueError(f"无法确认 Keil 包含目录 {old}")
            result.extend(self.relative(d) for d in sorted(folders, key=str.casefold))
        return ";".join(result)

    def option(self, tag, old):
        output = self.relative(f".ambai/build/{self.role}/keil")
        if tag == "OutputDirectory":
            return output + "\\output\\"
        if tag == "ListingPath":
            return output + "\\listings\\"
        if tag == "IncludePath":
            return self.includes(old)
        if tag == "ScatterFile":
            return self.relative(self.mapped(old))
        # 只改已识别的本地脚本参数，保留 Keil 的工具链、产物宏和原引号。
        match = re.search(r'(?i)\s-File\s+"([^"]+\.ps1)"', old)
        if match:
            return old[:match.start(1)] + self.relative(self.mapped(match[1])) + old[match.end(1):]
        if "..\\" in old or "../" in old:
            raise ValueError(f"需人工检查 Keil 自定义命令 {tag}")
        return old


def _xml(node):
    return ET.tostring(node, encoding="unicode", short_empty_elements=False).rstrip()


def _change(text, old, new):
    # 只替换可无损还原且上下文唯一的 XML 片段。未识别字段、格式和工程头保持原样。
    if old == new:
        return text
    if text.count(old) != 1:
        raise ValueError("无法唯一定位 Keil XML 片段，请核对原始格式")
    return text.replace(old, new, 1)


def _segments(group, refs, counts, opt):
    file_tag, name_tag = ("PathWithFileName", "FilenameWithoutPath") if opt else ("FilePath", "FileName")
    parent = group if opt else group.find("Files")
    files = parent.findall("File")
    if not files:
        raise ValueError("请先复核 Keil 空分组")
    first_tail, last_tail = files[0].tail, files[-1].tail
    rows = []
    for item in files:
        dest = refs.mapped(item.findtext(file_tag))
        path = PurePosixPath(dest)
        if path.parts[0].casefold() != refs.role:
            raise ValueError(f"Keil 生产文件不能跨固件引用 {dest}")
        item.find(file_tag).text = refs.relative(dest)
        item.find(name_tag).text = path.name
        layer = path.parts[1]
        rows.append((layer if layer in LAYERS else group.findtext("GroupName"), item))
        parent.remove(item)

    # 只合并连续项。同一层再次出现时分段命名，保留编译与链接顺序及每项原始选项。
    for name, items in groupby(rows, key=lambda row: row[0]):
        counts[name] += 1
        segment = deepcopy(group)
        segment.find("GroupName").text = name if counts[name] == 1 else f"{name}_{counts[name]}"
        holder = segment if opt else segment.find("Files")
        for _, item in items:
            item.tail = first_tail
            holder.append(item)
        holder[-1].tail = last_tail
        yield segment


def _debug_entry(item):
    # 工程有但旧调试索引缺失的文件采用中性状态，不从相邻文件复制断点或展开设置。
    entry = ET.Element("File")
    values = {
        "GroupNumber": "0", "FileNumber": "0", "FileType": item.findtext("FileType"),
        "tvExp": "0", "tvExpOptDlg": "0", "bDave2": "0", "PathWithFileName": item.findtext("FilePath"),
        "FilenameWithoutPath": item.findtext("FileName"), "RteFlg": "0", "bShared": "0",
    }
    for tag, value in values.items():
        ET.SubElement(entry, tag).text = value
    ET.indent(entry, level=2)
    return entry


def _align_debug(group, expected):
    if expected is None or group.findtext("GroupName") != expected.findtext("GroupName"):
        raise ValueError("Keil 调试分组与工程不一致")
    files = group.findall("File")
    rows = {f.findtext("PathWithFileName"): f for f in files}
    if len(rows) != len(files):
        raise ValueError("Keil 调试索引存在重复文件")
    end = files[-1].tail
    for entry in files:
        group.remove(entry)
    for item in expected.findall("./Files/File"):
        entry = rows.pop(item.findtext("FilePath"), None)
        if entry is None:
            entry = _debug_entry(item)
        entry.tail = group.find("RteFlg").tail
        group.append(entry)
    if rows:
        raise ValueError("Keil 调试索引中存在不属于本组的文件")
    group[-1].tail = end


def rewrite_keil(source: str, data: bytes, paths: dict[str, str], role: str, *, project_data: bytes | None = None) -> bytes:
    """按旧、新 POSIX 相对路径映射转换。处理 uvoptx 时传入已转换的 uvprojx 以核对调试索引。"""
    text = data.decode("utf-8")
    newline = "\r\n" if "\r\n" in text else "\n"
    text = text.replace("\r\n", "\n")
    root = ET.fromstring(text)
    opt = source.casefold().endswith(".uvoptx")
    if (role not in {"app", "iap"} or root.tag != ("ProjectOpt" if opt else "Project")
            or len(root.findall(".//Target")) != 1):
        raise ValueError(f"仅支持单角色、单目标 Keil 工程 {source}")
    refs = _References(source, paths, role)
    if not opt and any(not (root.findtext(".//" + tag) or "").strip()
                       for tag in ("OutputDirectory", "ListingPath")):
        raise ValueError(f"请先确认 Keil 输出及列表目录 {source}")
    for tag in ("OutputDirectory", "ListingPath", "IncludePath", "ScatterFile", "UserProg1Name", "UserProg2Name"):
        for node in root.iter(tag):
            if node.text:
                old = _xml(node)
                node.text = refs.option(tag, node.text)
                text = _change(text, old, _xml(node))

    expected = None
    if opt and project_data is not None:
        native = ET.fromstring(project_data)
        if native.findtext(".//TargetName") != root.findtext(".//TargetName"):
            raise ValueError("Keil 调试选项与工程的目标不同")
        expected = list(native.iter("Group"))

    counts = Counter()
    group_num = file_num = 0
    for group in list(root.iter("Group")):
        old = _xml(group)
        parts = []
        for segment in _segments(group, refs, counts, opt):
            group_num += 1
            if opt:
                if expected is not None:
                    _align_debug(segment, expected[group_num - 1] if group_num <= len(expected) else None)
                for item in segment.findall("File"):
                    file_num += 1
                    item.find("GroupNumber").text = str(group_num)
                    item.find("FileNumber").text = str(file_num)
            parts.append(_xml(segment))
        text = _change(text, old, ("\n\n  " if opt else "\n        ").join(parts))
    if not group_num or expected is not None and group_num != len(expected):
        raise ValueError("Keil 工程分组数量与调试索引不一致")
    return text.replace("\n", newline).encode("utf-8")
