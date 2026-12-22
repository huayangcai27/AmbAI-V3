"""4660（AMB500 234S）P10 同工具链离线验证。工程只提供镜像和版本记录。"""
from hashlib import sha256
from io import BytesIO
import json
import linecache
from pathlib import Path
import struct
import time

from elftools.elf.elffile import ELFFile
from unicorn import UcError
from fixtures4660 import app as software, iap as loader, integration
from fixtures4660.firmware import Firmware
from project import checked


def _flash(blob, base, end):
    elf = ELFFile(BytesIO(blob))
    symbols = elf.get_section_by_name(".symtab")
    if not (elf.header.e_machine == "EM_ARM" and elf.little_endian and elf.has_dwarf_info() and symbols):
        raise ValueError("需要保留符号和 DWARF 的 ARM 镜像")
    reset = symbols.get_symbol_by_name("Reset_Handler")
    segments = sorted((s.header.p_paddr, s.data()) for s in elf.iter_segments()
                      if s.header.p_type == "PT_LOAD" and s.header.p_filesz)
    if not reset or len(reset) != 1 or not segments or segments[0][0] != base or len(segments[0][1]) < 8:
        raise ValueError(f"未找到 0x{base:08X} 的复位向量或唯一入口")
    stack, entry = struct.unpack_from("<II", segments[0][1])
    if not (entry == reset[0].entry.st_value and entry & 1 and base <= entry < end
            and 0x20000000 < stack <= 0x2000C000 and stack % 8 == 0):
        raise ValueError("镜像入口或初始栈超出 4660 的配置范围")
    image = bytearray()
    for addr, segment in segments:
        if not base + len(image) <= addr < addr + len(segment) <= end:
            raise ValueError("镜像装载段重叠或超出分区")
        image.extend(b"\0" * (addr - base - len(image)))
        image.extend(segment)
    return bytes(image)


def _app_bin(root, path, axf, chain):
    if chain == "AC5":
        # 原生 AXF 与版本化 AXF 并存。仅接受与本次版本记录、源码及 BIN 全部吻合的镜像。
        meta = json.loads(checked(root, path.parent / "version-output.json").read_text("utf-8-sig"))
        name = meta.get("outputName")
        if not isinstance(name, str) or not name or Path(name).name != name or ":" in name:
            raise ValueError("APP 版本输出名无效")
        expected = checked(root, path.parent / (name + ".axf"))
        binary = checked(root, path.parent / (name + ".bin")).read_bytes()
        header = checked(root, "App/user/version.h").read_bytes()
        if not (meta.get("schemaVersion") == 1 and meta.get("axfSha256") == sha256(axf).hexdigest()
                and expected.read_bytes() == axf and meta.get("binSha256") == sha256(binary).hexdigest()
                and meta.get("versionHeaderSha256") == sha256(header).hexdigest()):
            raise ValueError("APP 的 AXF、BIN 或版本头与构建记录不一致，请重新构建")
    else:
        binary = checked(root, path.with_suffix(".bin")).read_bytes()
    if _flash(axf, 0x08008000, 0x08040000) != binary:
        raise ValueError("APP 的可执行镜像与 BIN 不一致，请重新构建")
    return binary


def _check(group, chain, test, *args):
    started = time.monotonic()
    row = dict(name=test.__name__, input=f"{group} · {chain}", expected="全部断言通过", actual="通过", ok=True)
    try:
        test(*args)
    except (AssertionError, RuntimeError, UcError) as exc:
        tb = exc.__traceback__
        while tb.tb_next:
            tb = tb.tb_next
        frame = tb.tb_frame
        detail = str(exc) or linecache.getline(frame.f_code.co_filename, tb.tb_lineno).strip() or "断言未通过"
        values = frame.f_locals
        if frame.f_code.co_name == "test_status_leds" and str(exc) == "空闲 COM/ALARM 不应周期闪烁":
            row["expected"] = f"{values['tick']} ms · RUN/COM/ALARM = {[values['expected'], 0, 0]}"
            detail = f"{values['tick']} ms · RUN/COM/ALARM = {values['leds']}"
        row.update(ok=False, actual=f"{detail[:500]}（{Path(frame.f_code.co_filename).name} 第 {tb.tb_lineno} 行）")
    row["elapsedMs"] = round(1000 * (time.monotonic() - started))
    return row


def run(root: Path, app: Path, iap: Path, chain: str, *, cases=None) -> list[dict]:
    if not __debug__ or chain != "AC5":
        raise ValueError("4660 回放需要启用断言，且仅支持 Keil AC5")
    try:
        app_blob = checked(root, app).read_bytes()
        iap_blob = checked(root, iap).read_bytes()
        binary = _app_bin(root, app, app_blob, chain)
        _flash(iap_blob, 0x08000000, 0x08008000)
        machine = Firmware(app_blob)
        bootloader = loader.DualIap(iap_blob)
    except Exception as exc:
        raise ValueError(f"4660 镜像、构建记录或符号表无法核验，{exc}") from exc
    # 验收副本仍沿用旧固件编号及研发值。以 P10 固定基准比对，不能从待测镜像猜测期望值。
    machine.version_expectation = (4786, 100, 1000)
    missing = {"app_auto_address_init", "app_auto_address_tick", "s_mods_rx_view", "MeterRateEpEq"} - machine.symbols.keys()
    if missing:
        raise ValueError("APP 缺少回归所需符号 " + "、".join(sorted(missing)))

    if cases is None:
        cases = []
    for group, target, checks in (("APP", machine, software.CHECKS), ("IAP", bootloader, loader.CHECKS)):
        for test in checks:
            target.reset()
            cases.append(_check(group, chain, test, target))
    cases.append(_check("联合", chain, integration.test_actual_app_image, loader.Iap(iap_blob), binary))
    cases.append(_check("联合", chain, integration.test_factory_app, app_blob))
    cases.append(_check("联合", chain, integration.startup, app_blob, iap_blob, chain))
    return cases
