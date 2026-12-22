"""只调度随 AmbAI 提供的指令级测试，不从工程加载 Python 模块。"""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import sys

from project import checked


def run(req, emit):
    # 逐项送回，便于在后续符号缺失、超时或取消时保留已有结果。
    class Results(list):
        def append(self, case):
            super().append(case)
            emit(case)

    if sys.flags.optimize:
        raise RuntimeError("当前 Python 禁用了断言，请使用标准解释器")
    root = Path(req["root"]).resolve(strict=True)
    chain = req["chain"]
    if chain != "AC5":
        raise ValueError("产品回归仅支持 Keil AC5 工具链")
    images = []
    for role in ("app", "iap"):
        path = checked(root, req[role])
        if not path.is_file() or path.suffix.lower() != ".axf":
            raise ValueError(role.upper() + " 镜像与工具链不符（需要 AC5 .axf）")
        images.append(path)
    if images[0] == images[1]:
        raise ValueError("APP 和 IAP 不能使用同一镜像")
    try:
        with redirect_stdout(StringIO()):
            if req["code"] == "4660":
                from replay4660 import run as verify
            elif req["code"] == "4545":
                from replay4545 import run as verify
            else:
                raise ValueError("未知产品回归计划")
            return verify(root, *images, chain, cases=Results())
    except KeyError as exc:
        raise RuntimeError(f"镜像缺少回归所需的符号或数据 {exc}") from exc
    except (ImportError, OSError) as exc:
        raise RuntimeError(f"请核对镜像及 Python 依赖 unicorn、pyelftools。{exc}") from exc
