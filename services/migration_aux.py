"""将审核过的旧工程辅助文件改写为对应的标准布局版本，不执行工程脚本。"""

import json
from hashlib import sha256
from pathlib import Path


_MANIFEST = "AMB500_510_2S-4S.ambaiproj"
_LEGACY = (
    "App工程/project/AMB500_510_2S-4S.uvprojx",
    "Iap工程/project/AMB500_510_2S-4S_IAP.uvprojx",
)


def _adapt(name: str, raw: bytes, rule: dict) -> bytes:
    if sha256(raw).hexdigest() != rule["before"]:
        raise ValueError(f"4660 辅助文件与已审核输入不同，需重新核对引用 · {name}")
    # 每项记录原文的行号（从 1 开始）、行内偏移、替换字符数和新增文本。
    # 按原始行分割并保留 BOM 和换行，倒序应用使原文位置始终有效。
    text = raw.decode("utf-8")
    starts = [0]
    for line in text.splitlines(keepends=True):
        starts.append(starts[-1] + len(line))
    for line, offset, length, replacement in reversed(rule["edits"]):
        pos = starts[line - 1] + offset
        text = text[:pos] + replacement + text[pos + length:]
    result = text.encode("utf-8")
    if sha256(result).hexdigest() != rule["after"]:
        raise ValueError(f"4660 辅助文件适配结果校验失败 · {name}")
    return result


def adaptations(files: dict[str, Path], paths: dict[str, str]) -> dict[str, bytes]:
    if not any(name in files for name in _LEGACY):
        return {}
    identity = files.get(".ambai/project-identity.json")
    info = json.loads(identity.read_bytes()) if identity else None
    if (not isinstance(info, dict) or info.get("project_id") != "f993a208-83ce-4591-903a-b35dbad38757"
            or _MANIFEST not in files or not all(name in files for name in _LEGACY)):
        raise ValueError("4660 工程身份或旧版 APP、IAP 入口与已审核布局不一致")
    rules = json.loads(Path(__file__).with_name("migration_aux_4660.json").read_bytes())
    if len(rules) != 31:
        raise ValueError("4660 辅助文件适配清单不完整")
    changed = {}
    for name, rule in rules.items():
        if name not in files or paths.get(name) != rule["target"]:
            raise ValueError(f"4660 配套文件缺失或迁移路径不匹配 · {name}")
        changed[name] = _adapt(name, files[name].read_bytes(), rule)
    return changed
