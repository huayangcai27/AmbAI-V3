"""One task per process. No listener, shell execution or code loaded from projects."""

from pathlib import Path
import json
import sys
import re

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "runtime" / "python"))
import project
import protocol


def ports(_):
    try:
        from serial.tools.list_ports import comports
    except ImportError as exc:
        raise RuntimeError(
            "缺少 pyserial 3.5，请按本地说明装配串口依赖或在工具路径选择完整的 Python 环境"
        ) from exc

    return [
        {"name": p.device, "label": p.description} for p in comports() if re.fullmatch(r"COM\d+", p.device)
    ]


def find(req):
    root = Path(req["root"]).resolve(strict=True)
    term = req["term"].casefold()
    if not term.strip() or len(term) > 512:
        raise ValueError("请输入 1–512 个字符")
    result = []
    for f in project.walk(root):
        if Path(f).suffix.lower() not in project.CODE | {".txt", ".ld", ".sct", ".cmake"}:
            continue
        try:
            text = project.read(project.checked(root, f), 3 * 1024 * 1024)
        except (ValueError, OSError):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            column = line.casefold().find(term)
            if column >= 0:
                result.append({"file": f, "line": n, "column": column + 1, "text": line.strip()[:280]})
                if len(result) >= 500:
                    return result
    return result


def emit_case(row):
    sys.stderr.buffer.write(b"CHECK " + json.dumps(row, ensure_ascii=True).encode("ascii") + b"\n")
    sys.stderr.buffer.flush()


def emit_pending(row):
    emit_case({"pending": row})


def dispatch(request):
    if request.get("version") != 1:
        raise ValueError("分析接口版本不匹配")
    if request["op"] == "projectPackDevices":
        from svd import xml
        file = Path(request["args"]["file"])
        if not file.is_absolute() or file.suffix.lower() != ".pdsc":
            raise ValueError("需要已安装的 Pack 描述文件")
        doc = xml(file)
        # 这里核对工程已有器件，不能按新建工程所支持的内核和内存布局过滤。
        devices = doc.find("devices")
        if devices is None:
            raise ValueError("Pack 描述缺少 devices")
        names = {node.get(attr, "").lstrip("-") for node in devices.iter()
                 if node.tag in ("device", "variant") for attr in ("Dname", "Dvariant")}
        release = doc.find("releases/release")
        pack = ".".join([doc.findtext("vendor", "").strip(), doc.findtext("name", "").strip(),
                         release.get("version", "") if release is not None else ""])
        return {"pack": pack, "devices": sorted(names - {""})}
    if request["op"] == "environment":
        import importlib
        issues = [] if sys.version_info >= (3, 12) else ["需要 Python 3.12 或更高版本"]
        # unicorn 仅用于产品回放（AC5 指令级）的指令执行。
        for module, package in (("serial", "pyserial"), ("elftools", "pyelftools"),
                                ("unicorn", "unicorn（回放）"), ("PIL.Image", "Pillow"), ("pypdf", "pypdf")):
            try:
                importlib.import_module(module)
            except Exception:
                issues.append(package + " 无法加载")
        return issues
    if request["op"] == "library":
        from library_svn import run
        return run(request["args"])
    if request["op"] == "svnTeam":
        from svn_team import run
        return run(request["args"])
    if request["op"] == "svd":
        from svd import inspect

        return inspect(request["args"])
    if request["op"] == "catalog":
        from svd import catalog

        return catalog(request["args"])
    if request["op"] == "hostCheck":
        from host_check import check

        return check(request["args"])
    if request["op"] == "productReplay":
        from product_replay import run
        return run(request["args"], emit_case)
    if request["op"] == "pointTable":
        from point_table import load
        return load(request["args"])
    if request["op"] == "projectCreate":
        from project_create import run
        return run(request["args"])
    if request["op"] == "schematic":
        from schematic import run
        return run(request["args"])
    if request["op"] == "standard":
        from standard import inspect_standard

        return inspect_standard(request["args"])
    if request["op"] in {"productDraft", "productStage"}:
        from product_stage import draft, stage

        return (draft if request["op"] == "productDraft" else stage)(request["args"])
    if request["op"] in {"migrationPreview", "migrationApply", "migrationInspect", "copyRecover"}:
        from migration_session import run
        return run(request["op"], request["args"])
    if request["op"] in {"copyPreview", "copyCreate", "copyVerify"}:
        import protection

        method = {"copyPreview": protection.preview, "copyCreate": protection.create, "copyVerify": protection.verify}
        return method[request["op"]](request["args"])
    methods = {
        "inspect": project.inspect,
        "fingerprint": project.fingerprint,
        "inventory": lambda a: project.walk(Path(a["root"]).resolve(strict=True)),
        "ports": ports,
        "replay": protocol.replay,
        "bench": lambda a: protocol.bench(a, progress=emit_case, pending=emit_pending),
        "simulation": lambda a: protocol.simulate(a, progress=emit_case, pending=emit_pending),
        "find": find,
    }
    return methods[request["op"]](request["args"])


if __name__ == "__main__":
    try:
        req = json.loads(sys.stdin.buffer.read().decode("utf8"))
        output = {"ok": True, "value": dispatch(req)}
    except Exception as exc:
        output = {"ok": False, "error": str(exc) or type(exc).__name__}
    sys.stdout.buffer.write(json.dumps({"version": 1, **output}, ensure_ascii=False).encode("utf8"))
