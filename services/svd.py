"""离线解析选中设备的 CMSIS-SVD。只展示描述和复位值，不访问探针。"""

from pathlib import Path
from hashlib import sha256
import os
import re
import xml.etree.ElementTree as ET

from project import checked, read


def xml(file):
    text = read(file, 18 * 1024 * 1024)
    if re.search(r"<!DOCTYPE|<!ENTITY", text, re.I):
        raise ValueError("不加载含 DOCTYPE 或 ENTITY 的设备描述")
    doc = ET.fromstring(text)
    for node in doc.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    return doc


def locate(pack, device):
    m = re.fullmatch(r"([\w-]+)\.([\w-]+)\.(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)", pack, re.ASCII)
    if not m or not device:
        raise ValueError("当前目标没有可核对的芯片和 Pack 版本。可选择工程内的 .svd 文件。")
    vendor, name, version = m.groups()
    env = [os.environ.get("CMSIS_PACK_ROOT"), os.environ.get("ARM_PACK_ROOT")]
    locations = [s for s in env if s and Path(s).is_absolute()]
    locations += [Path.home() / "AppData/Local/Arm/Packs", Path("C:/Keil_v5/ARM/PACK")]
    for folder in locations:
        base = Path(folder).resolve()
        root = checked(base, Path(vendor) / name / version)
        desc = checked(root, vendor + "." + name + ".pdsc")
        if not desc.is_file():
            continue
        doc = xml(desc)
        parents = {c: p for p in doc.iter() for c in p}
        devices = [
            n
            for n in doc.iter()
            if n.tag in ("device", "variant")
            and (n.get("Dvariant") or n.get("Dname", "")).lstrip("-").lower() == device.lower()
        ]
        if len(devices) != 1:
            raise ValueError("Pack 没有唯一匹配的设备 " + device)
        node = devices[0]
        while node is not None:
            paths = {d.get("svd") for d in node.findall("debug") if d.get("svd")}
            if paths:
                if len(paths) != 1:
                    raise ValueError("Pack 含多个 SVD 描述，请明确选择工程内文件")
                f = checked(root, paths.pop().replace("\\", "/"))
                if f.suffix.lower() != ".svd" or not f.is_file():
                    raise ValueError("Pack 声明的 SVD 文件不存在")
                return f
            node = parents.get(node)
        raise ValueError("设备未声明 SVD 文件")
    raise ValueError("缺少指定版本的设备包 " + pack)


def number(value):
    if value is None:
        return None
    v = value.strip().lower()
    return int(v, 16) if v.startswith("0x") else int(v)


def span(field):
    start = number(field.findtext("bitOffset", field.findtext("lsb")))
    if start is not None:
        width = number(field.findtext("bitWidth"))
        end = start + width - 1 if width else number(field.findtext("msb"))
        if end is not None:
            return start, end
    m = re.fullmatch(r"\[(\d+):(\d+)\]", field.findtext("bitRange", "").strip())
    if m:
        return int(m.group(2)), int(m.group(1))
    raise ValueError("位字段范围缺失")


def description(node):
    return " ".join(node.findtext("description", "").split())[:1000]


def parse(file):
    data = xml(file)
    if data.tag != "device":
        raise ValueError("所选文件不是 CMSIS-SVD 设备描述")
    nodes = {x.findtext("name"): x for x in data.findall("./peripherals/peripheral")}
    warnings = set()

    def inherit(node):
        seen = set()
        chain = []
        while node is not None:
            if node in seen:
                raise ValueError("SVD 外设存在循环引用")
            seen.add(node)
            chain.append(node)
            key = node.get("derivedFrom")
            if key and key not in nodes:
                raise ValueError("SVD 缺失基准外设 " + key)
            node = nodes.get(key) if key else None
        return chain

    output = []
    total = 0
    for name, node in nodes.items():
        chain = inherit(node)

        def prop(key):
            return next((n.findtext(key) for n in chain + [data] if n.find(key) is not None), None)

        base = number(node.findtext("baseAddress"))
        if base is None or node.find("dim") is not None:
            warnings.add("未展开外设数组或缺少基址的项")
            continue
        items = []
        registers = {}
        for n in reversed(chain):
            if n.findall("./registers/cluster"):
                warnings.add("未展开寄存器簇")
            for reg in n.findall("./registers/register"):
                registers[reg.findtext("name")] = reg
        for key, reg in registers.items():
            offset = number(reg.findtext("addressOffset"))
            if offset is None or reg.get("derivedFrom") or reg.find("dim") is not None:
                warnings.add("未展开寄存器数组、单独继承或缺少偏移的项")
                continue
            size = number(reg.findtext("size", prop("size")))
            access = reg.findtext("access", prop("access")) or ""
            reset = number(reg.findtext("resetValue", prop("resetValue")))
            fields = []
            # 即使位字段不能展示，也不能把它的读副作用或未知权限漏掉。
            action = reg.findtext("readAction", "")
            restricted = ""
            for f in reg.findall("fields/field"):
                if f.find("readAction") is not None:
                    action = f.findtext("readAction") or "未知"
                if f.findtext("access", access) not in ("read-only", "read-write", "read-writeOnce"):
                    restricted = "含只写或访问权限不明的字段"
                if f.get("derivedFrom") or f.find("dim") is not None:
                    warnings.add("未展开字段继承和数组")
                    restricted = "含未展开的位字段"
                    continue
                low, high = span(f)
                if low < 0 or high < low or high > 63 or (size and high >= size):
                    warnings.add("有越界位字段未显示")
                    restricted = "位字段定义不完整"
                    continue
                fields.append(
                    dict(
                        name=f.findtext("name"),
                        low=low,
                        high=high,
                        description=description(f),
                        access=f.findtext("access", access),
                    )
                )
            items.append(
                dict(
                    name=key,
                    address=f"0x{base + offset:08X}",
                    size=size,
                    access=access,
                    description=description(reg),
                    reset=f"0x{reset:08X}" if reset is not None else "",
                    fields=fields,
                    readAction=action,
                    restricted=restricted,
                )
            )
            total += 1
            if total > 32000:
                raise ValueError("寄存器数量超过离线浏览上限")
        output.append(dict(name=name, base=f"0x{base:08X}", description=description(node), registers=items))
    if not total:
        raise ValueError("未在此文件中找到可显示的寄存器")
    return dict(
        name=data.findtext("name"),
        file=str(file),
        digest=sha256(file.read_bytes()).hexdigest(),
        peripherals=output,
        count=total,
        warnings=sorted(warnings),
    )


def catalog(req):
    file = Path(req["file"]).resolve(strict=True)
    if file.suffix.lower() == ".svd":
        data = parse(file)
        return dict(file=str(file), name=data["name"], svd=str(file), components=[], device="", version="")
    if file.suffix.lower() != ".pdsc":
        raise ValueError("请选择 .pdsc 或 .svd 文件")
    doc = xml(file)
    if doc.tag != "package":
        raise ValueError("文件不是 CMSIS 软件包描述")
    parents = {c: p for p in doc.iter() for c in p}
    device = req["device"].lstrip("-")
    nodes = [
        n
        for n in doc.iter()
        if n.tag in ("device", "variant")
        and device
        and (n.get("Dvariant") or n.get("Dname", "")).lstrip("-").lower() == device.lower()
    ]
    node = nodes[0] if len(nodes) == 1 else None
    selected = device if node is not None else ""
    svd = ""
    while node is not None:
        paths = {n.get("svd") for n in node.findall("debug") if n.get("svd")}
        if paths:
            if len(paths) == 1:
                candidate = checked(file.parent, paths.pop().replace("\\", "/"))
                if candidate.suffix.lower() == ".svd" and candidate.is_file():
                    svd = str(candidate)
            break
        node = parents.get(node)
    components = []
    for c in doc.findall(".//components//component"):
        title = " · ".join(c.get(k) for k in ("Cclass", "Cgroup", "Csub", "Cversion") if c.get(k))
        if title:
            components.append(title)
    release = doc.find("releases/release")
    return dict(
        file=str(file),
        name=doc.findtext("vendor", "") + "." + doc.findtext("name", ""),
        version=release.get("version", "") if release is not None else "",
        svd=svd,
        device=selected,
        components=components,
    )


def inspect(req):
    if req.get("file"):
        root = Path(req["root"]).resolve(strict=True)
        file = checked(root, req["file"])
        if file.suffix.lower() != ".svd":
            raise ValueError("请选择工程内的 .svd 文件")
    else:
        file = locate(req["pack"], req["device"])
    return parse(file)
