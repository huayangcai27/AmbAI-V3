"""单次解析已选择的附件字节。无外部链接、宏、公式求值或解压落盘。"""

import base64
import io
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime" / "python"))


class Invalid(Exception):
    pass


class Truncated(Exception):
    pass


class Output:
    def __init__(self, limit):
        self.remaining = limit
        self.lines = []
        self.warnings = []

    def warn(self, message):
        if message not in self.warnings:
            self.warnings.append(message)

    def add(self, text):
        if self.remaining <= 0:
            raise Truncated
        if len(text) > self.remaining:
            self.lines.append(text[:self.remaining])
            raise Truncated
        self.lines.append(text)
        self.remaining -= len(text) + 1


class DocumentTree(ET.TreeBuilder):
    def __init__(self):
        super().__init__()
        self.depth = self.nodes = 0

    def doctype(self, *_):
        raise Invalid("文档含不支持的 XML 文档类型声明")

    def start(self, tag, attrs):
        self.depth += 1
        self.nodes += 1
        if self.depth > 128 or self.nodes > 300_000:
            raise Invalid("文档结构过于复杂，请分拆后添加")
        return super().start(tag.rsplit("}", 1)[-1], {k.rsplit("}", 1)[-1]: v for k, v in attrs.items()})

    def end(self, tag):
        self.depth -= 1
        return super().end(tag.rsplit("}", 1)[-1])


def xml(package, name):
    member = package.getinfo(name)
    if member.file_size > 12 * 1024 * 1024:
        raise Invalid("文档内部表格或 XML 过大，请分拆后添加")
    return ET.fromstring(package.read(member), parser=ET.XMLParser(target=DocumentTree()))


def document(package, out):
    body = xml(package, "word/document.xml").find("body")
    if body is None:
        raise Invalid("没有找到 Word 正文")

    def words(node):
        breaks = {"tab": "\t", "br": "\n", "cr": "\n"}
        return "".join(
            (part.text or "") if part.tag == "t" else breaks.get(part.tag, "") for part in node.iter()
        ).strip()

    def blocks(node):
        for child in node:
            if child.tag in ("p", "tbl"):
                yield child
            elif child.tag not in ("del", "moveFrom"):
                yield from blocks(child)

    paragraph = table = 0
    for element in blocks(body):
        if element.tag == "p":
            paragraph += 1
            text = words(element)
            if text:
                out.add(f"[段落 {paragraph}] {text}")
        else:
            table += 1
            for row_no, row in enumerate(element.findall("tr"), 1):
                cells = [" / ".join(words(p) for p in cell.iter("p")) for cell in row.findall("tc")]
                if any(cells):
                    out.add(f"[表格 {table} 第 {row_no} 行] " + " | ".join(cells))
    if any(n.tag in ("drawing", "pict", "altChunk", "object", "footnoteReference", "endnoteReference")
           for n in body.iter()):
        out.warn("Word 仅读取正文和表格，未读取图片、注释或嵌入对象")


def string_value(node):
    return "".join(t.text or "" for t in node.iter("t"))


def cell_value(cell, shared, out):
    value = cell.findtext("v") or ""
    kind = cell.get("t", "n")
    if kind == "s":
        if not value.isdecimal() or int(value) >= len(shared):
            raise Invalid("工作表包含无效的字符串引用")
        value = shared[int(value)]
    elif kind == "inlineStr":
        value = string_value(cell)
    elif kind == "b":
        value = "TRUE" if value == "1" else "FALSE"
    elif kind == "n" and cell.get("s") and value:
        out.warn("数值按原始值提取，日期、单位或显示格式可能与 Excel 不同")
    formula = cell.find("f")
    if formula is not None:
        out.warn("公式和缓存值按文件原样读取，未重新计算")
        value = "=" + (formula.text or "共享公式") + ("（缓存值 " + value + "）" if value else "")
    return value


def spreadsheet(package, out, selected=""):
    workbook = xml(package, "xl/workbook.xml")
    relations = xml(package, "xl/_rels/workbook.xml.rels")
    targets = {r.get("Id"): r.get("Target", "") for r in relations if r.get("TargetMode") != "External"}
    shared = []
    if "xl/sharedStrings.xml" in package.namelist():
        shared = [string_value(node) for node in xml(package, "xl/sharedStrings.xml").findall("si")]
    sheets = workbook.findall("sheets/sheet")
    out.sheets = [s.get("name", "?") for s in sheets[:256] if s.get("state", "visible") == "visible"]
    if selected:
        sheets = [s for s in sheets if s.get("name") == selected]
        if len(sheets) != 1 or sheets[0].get("state", "visible") != "visible":
            raise Invalid("找不到唯一的可见工作表，请核对记录中的表名")
    if len(sheets) > 256:
        out.warn("工作表较多，仅处理前 256 张")
    for sheet in sheets[:256]:
        if sheet.get("state", "visible") != "visible":
            out.warn("已略过隐藏工作表")
            continue
        target = targets.get(sheet.get("id"), "")
        if not re.fullmatch(r"(?:/xl/)?worksheets/[^/\\]+\.xml", target):
            out.warn("有图表或无法定位的工作表未读取")
            continue
        root = xml(package, target[1:] if target.startswith("/") else "xl/" + target)
        hidden = bytearray(16_385)  # Excel 的有效列号为 1 到 16384。
        for col in root.findall("cols/col"):
            if col.get("hidden") not in ("1", "true"):
                continue
            low, high = int(col.get("min")), int(col.get("max"))
            if not 1 <= low <= high <= 16_384:
                raise Invalid("工作表包含无效的隐藏列范围")
            hidden[low:high + 1] = b"\x01" * (high - low + 1)
            out.warn("已略过隐藏列")
        name = sheet.get("name", "?")
        # 仅标注可见左上角的原始区域，不把同一值复制到被合并或隐藏的单元格。
        merged = {}
        for node in root.findall("mergeCells/mergeCell"):
            ref = node.get("ref", "")
            if re.fullmatch(r"[A-Z]{1,3}\d{1,7}:[A-Z]{1,3}\d{1,7}", ref):
                merged[ref.split(":")[0]] = ref
        previous = 0
        for row in root.findall("sheetData/row"):
            first = row.find("c")
            coord = re.fullmatch(r"[A-Z]{1,3}(\d+)", first.get("r", "")) if first is not None else None
            index = row.get("r") or (coord[1] if coord else str(previous + 1))
            if not re.fullmatch(r"[1-9][0-9]{0,6}", index) or int(index) > 1_048_576:
                raise Invalid("工作表包含无效的行号")
            previous = int(index)
            if row.get("hidden") in ("1", "true"):
                out.warn("已略过隐藏行")
                continue
            cells = []
            column = 0
            width = 0
            for cell in row.findall("c"):
                address = cell.get("r", "")
                if address:
                    match = re.fullmatch(r"([A-Z]{1,3})(\d+)", address)
                    if not match or match[2] != index:
                        raise Invalid("工作表包含无效的单元格位置")
                    column = 0
                    for letter in match[1]:
                        column = column * 26 + ord(letter) - 64
                else:
                    column += 1
                    number = column
                    letters = ""
                    while number:
                        number, offset = divmod(number - 1, 26)
                        letters = chr(65 + offset) + letters
                    address = letters + index
                if not 1 <= column <= 16_384:
                    raise Invalid("工作表包含无效的列号")
                if hidden[column]:
                    continue
                value = cell_value(cell, shared, out)
                if value:
                    # 一条提取行对应一个原始行，避免单元格内部换行被当成下一条协议记录。
                    value = re.sub(r"\r\n?|\n", " ↵ ", value)
                    span = f"（合并 {merged[address]}）" if address in merged else ""
                    cells.append(address + " " + value + span)
                    width += len(cells[-1]) + 3
                    if width > out.remaining:
                        break
            if cells:
                line = f"[工作表 {name} 第 {index} 行] " + " | ".join(cells)
                if len(line) > out.remaining:
                    if not out.lines:
                        raise Invalid("首行超过解析上限，请分拆后添加")
                    out.warn("工作表较长，仅保留容量内的完整可见行")
                    return
                out.add(line)


def office(data, ext, out, selected=""):
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        entries = package.infolist()
        if len(entries) > 4096 or sum(m.file_size for m in entries) > 80 * 1024 * 1024:
            raise Invalid("文档解压后过大，请分拆后添加")
        names = set()
        for item in entries:
            name = item.filename
            if (name.startswith("/") or "\\" in name or ":" in name or ".." in name.split("/")
                    or name in names or item.flag_bits & 1
                    or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                raise Invalid("文档存在异常路径、重复条目、加密或不支持的压缩方式")
            if item.file_size > max(1024 * 1024, 250 * item.compress_size):
                raise Invalid("文档压缩比例异常，已停止解析")
            names.add(name)
        if any("/media/" in name or "/embeddings/" in name for name in names):
            out.warn("文档中的图片和嵌入对象未进行识别")
        if ext == ".docx":
            document(package, out)
        else:
            spreadsheet(package, out, selected)


def pdf(data, out):
    try:
        from pypdf import PdfReader, filters
    except ImportError as exc:
        raise Invalid("所选 Python 缺少 pypdf，无法提取 PDF 正文") from exc
    filters.ZLIB_MAX_OUTPUT_LENGTH = filters.LZW_MAX_OUTPUT_LENGTH = 16 * 1024 * 1024
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        raise Invalid("请先在本机解除 PDF 密码保护再添加")
    missed = []
    for page_no, page in enumerate(reader.pages, 1):
        if page_no > 300:
            out.warn("PDF 页数较多，仅处理前 300 页")
            break
        try:
            # 按页面坐标保留同一行的单元格，避免把表头和数据拆成一列。
            text = (page.extract_text(
                extraction_mode="layout", layout_mode_space_vertically=False, layout_mode_strip_rotated=False
            ) or "").strip()
        except Exception:
            try:
                text = (page.extract_text() or "").strip()
                out.warn("部分页面无法保留排版，已回退到普通文字")
            except Exception:
                text = ""
        if text:
            out.add(f"[第 {page_no} 页]\n{text}")
        else:
            missed.append(page_no)
    if missed:
        labels = "、".join(map(str, missed[:12])) + (" 等" if len(missed) > 12 else "")
        out.warn("第 " + labels + " 页无可提取文字")
    out.warn("PDF 仅读取文字层，未进行图片识别，表格列顺序可能变化")


def image(data, ext):
    try:
        from PIL import Image, ImageOps
    except ImportError as exc:
        raise Invalid("所选 Python 缺少 Pillow，无法生成图片预览") from exc
    kind = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}[ext]
    with Image.open(io.BytesIO(data), formats=[kind]) as picture:
        if picture.width * picture.height > 24_000_000 or max(picture.size) > 16_384:
            raise Invalid("图片像素过多，请缩小后添加")
        if getattr(picture, "is_animated", False):
            raise Invalid("请将动图转换为单帧图片再添加")
        picture.thumbnail((240, 180))
        thumb = io.BytesIO()
        ImageOps.exif_transpose(picture).convert("RGBA").save(thumb, "PNG")
    return {"text": "", "thumbnail": "data:image/png;base64," + base64.b64encode(thumb.getvalue()).decode()}


def parse(data, ext, limit, selected=""):
    if ext in (".png", ".jpg", ".jpeg", ".webp"):
        return image(data, ext)
    out = Output(limit)
    try:
        if ext == ".pdf":
            pdf(data, out)
        elif ext in (".docx", ".xlsx"):
            office(data, ext, out, selected)
        else:
            raise Invalid("不支持的附件格式")
    except Truncated:
        out.warn(f"内容较长，仅提取了开头 {limit} 个字符")
    if not out.lines:
        raise Invalid("未读到正文或表格，请检查文件。扫描件可改用截图。")
    result = {"text": "\n".join(out.lines)}
    if getattr(out, "sheets", None):
        result["sheets"] = out.sheets
    if out.warnings:
        result["warning"] = "。".join(out.warnings)
    return result


if __name__ == "__main__":
    try:
        payload = base64.b64decode(sys.stdin.buffer.read(28 * 1024 * 1024), validate=True)
        if not payload or len(payload) > 20 * 1024 * 1024:
            raise Invalid("附件为空或大于 20 MiB")
        reply = parse(payload, sys.argv[1], min(int(sys.argv[2]), 120_000), sys.argv[3] if len(sys.argv) > 3 else "")
    except Invalid as error:
        reply = {"error": str(error)}
    except Exception:
        reply = {"error": "无法解析附件，请检查文件类型、密码保护或文件是否损坏"}
    print(json.dumps(reply, ensure_ascii=False))
