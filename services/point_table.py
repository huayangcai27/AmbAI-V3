"""仅解析用户选择的项目点表。只解释明确的单寄存器、无符号、乘法倍率。"""
import csv
import hashlib
import io
import re
import zipfile
from decimal import Decimal, InvalidOperation
from pathlib import Path

from attachments import xml, string_value

COLUMNS = {
    "address": ("寄存器地址", "寄存器地址(十进制)", "寄存器地址(十六进制)", "地址", "地址(hex)", "地址(dec)", "寄存器地址(hex)", "寄存器地址(dec)", "address", "register", "registeraddress"),
    "name": ("名称", "寄存器名", "寄存器名称", "参数名", "参数名称", "点名", "变量名", "name"),
    "scale": ("倍率", "乘数", "系数", "换算倍率", "scale", "factor", "multiplier"),
    "unit": ("单位", "unit"),
    "format": ("类型", "数据类型", "type"),
    "width": ("寄存器数", "寄存器数量", "寄存器个数"),
    "offset": ("偏移量", "offset"),
    "station": ("站号", "从站地址", "unitid"),
    "function": ("功能码", "function", "functioncode"),
}


def norm(value):
    return re.sub(r"[\s_]+", "", value).lower().replace("（", "(").replace("）", ")")


def worksheets(data):
    # 复用附件的 XML 解析，不执行公式，不展开外部链接。
    with zipfile.ZipFile(io.BytesIO(data)) as pkg:
        entries = pkg.infolist()
        if len(entries) > 4096 or sum(i.file_size for i in entries) > 80 * 1024 * 1024:
            raise ValueError("点表解压后过大，请拆分为单独工作表。")
        book = xml(pkg, "xl/workbook.xml")
        rel = xml(pkg, "xl/_rels/workbook.xml.rels")
        locations = {i.get("Id"): i.get("Target", "") for i in rel if i.get("TargetMode") != "External"}
        strings = []
        if "xl/sharedStrings.xml" in pkg.namelist():
            strings = [string_value(s) for s in xml(pkg, "xl/sharedStrings.xml").findall("si")]
        for sheet in book.findall("sheets/sheet"):
            target = locations.get(sheet.get("id"), "")
            if sheet.get("state", "visible") != "visible" or not re.fullmatch(r"(?:/xl/)?worksheets/[^/\\]+\.xml", target):
                continue
            doc = xml(pkg, target[1:] if target.startswith("/") else "xl/" + target)
            for row in doc.findall("sheetData/row"):
                if row.get("hidden") in ("true", "1"):
                    continue
                values = {}
                for cell in row.findall("c"):
                    key = re.fullmatch(r"([A-Z]{1,3})\d+", cell.get("r", ""))
                    if not key:
                        continue
                    v = cell.findtext("v", "")
                    if cell.find("f") is not None or cell.get("t") == "e":
                        v = "#不可用"
                    elif cell.get("t") == "inlineStr":
                        v = string_value(cell)
                    elif cell.get("t") == "s":
                        if not v.isdecimal() or int(v) >= len(strings):
                            raise ValueError("点表中的字符串索引不可用。")
                        v = strings[int(v)]
                    values[key[1]] = v.strip()
                yield sheet.get("name"), row.get("r"), values


def csv_rows(data):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("gb18030")
    for index, row in enumerate(csv.reader(io.StringIO(text)), 1):
        yield "CSV", str(index), {k: v.strip() for k, v in enumerate(row)}


def load(args):
    f = Path(args["file"])
    if f.suffix.lower() not in (".csv", ".xlsx") or f.is_symlink() or f.stat().st_nlink != 1:
        raise ValueError("请选择项目中的 CSV 或 XLSX 点表。")
    if f.stat().st_size > 12 * 1024 * 1024:
        raise ValueError("点表超过 12 MiB，请拆分后再读取。")
    data = f.read_bytes()
    rows = csv_rows(data) if f.suffix.lower() == ".csv" else worksheets(data)
    sheet = columns = None
    points, duplicates, invalid = {}, set(), 0
    for page, number, cells in rows:
        if sheet != page:
            sheet, columns = page, None
        if not any(cells.values()):
            continue
        header = {k: norm(v) for k, v in cells.items()}
        if any(v in COLUMNS["address"] for v in header.values()):
            keys = {name: [k for k, v in header.items() if v in choices] for name, choices in COLUMNS.items()}
            if len(keys["name"]) == 1 and all(len(v) <= 1 for v in keys.values()):
                columns = {name: keys[name][0] for name in keys if keys[name]}
                is_hex = bool(re.search(r"hex|十六进制", header[columns["address"]]))
            else:
                columns = None
            continue
        if not columns:
            continue
        row = {name: cells.get(key, "") for name, key in columns.items()}
        name, addr = row["name"], row["address"]
        if not re.fullmatch(r"(?:0[xX][0-9a-fA-F]+|[0-9a-fA-F]+)", addr) or len(addr) > 10:
            invalid += 1
            continue
        if not is_hex and not addr.lower().startswith("0x") and not addr.isdecimal():
            invalid += 1
            continue
        address = int(addr, 16 if is_hex or addr.lower().startswith("0x") else 10)
        if address > 65535:
            invalid += 1
            continue
        if address in points:
            duplicates.add(address)
        unit = row.get("unit", "")
        point = dict(address=address, name=name, unit=unit, location=f"{page} 第 {number} 行")
        try:
            if (not name or len(name) > 120 or len(unit) > 32 or "#不可用" in (name, unit)
                    or norm(row.get("format", "")) not in ("", "uint16", "uint16t", "u16", "word", "无符号16位", "16位无符号")
                    or row.get("width", "") not in ("", "1") or row.get("station")
                    or row.get("function", "").lower() not in ("", "3", "03", "0x03")
                    or row.get("offset", "") not in ("", "0")):
                raise ValueError()
            if row.get("scale"):
                scale = Decimal(row["scale"])
                if not scale.is_finite() or not (Decimal("1e-12") <= abs(scale) <= Decimal("1e12")):
                    raise ValueError()
                point["scale"] = float(scale)
        except (InvalidOperation, ValueError):
            invalid += 1
            duplicates.add(address)
            continue
        points[address] = point
    for addr in duplicates:
        points.pop(addr, None)
    warnings = []
    if invalid or duplicates:
        warnings.append("已忽略无效行和无法唯一解释的寄存器，未映射的地址只显示原始值。")
    if not points:
        warnings.append("未找到可用点位，请核对地址和名称列。")
    if len(points) > 8192:
        raise ValueError("可用点位超过 8192 个，请拆分点表。")
    return dict(points=sorted(points.values(), key=lambda p: p["address"]), warnings=warnings,
                digest=hashlib.sha256(data).hexdigest())
