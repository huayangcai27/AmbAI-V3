"""补充只用于构建校验的工程内文件，不改变编辑器及 SVN 的访问范围。"""

import os
from pathlib import Path

from project import SKIP, checked


SCRIPTS = {
    ".ps1", ".psm1", ".psd1", ".bat", ".cmd", ".sh", ".bash", ".py", ".js", ".mjs", ".cjs",
    ".vbs", ".cmake", ".mk",
}
LINK_INPUTS = {".ld", ".lds", ".sct", ".icf", ".a", ".lib"}
SKIP_DIRS = SKIP | {
    ".work", ".state", "cmakefiles", "records", "release", "cache",
}


def extra_inputs(root: Path, outputs=()):
    # 旧工程把后处理脚本和生成物混放在 .ambai/build。只取脚本和链接输入，
    # 不能把 .state、output、历史构建凭据或 .ambai/tests 的模拟副本算进去。
    excluded = {checked(root, folder) for folder in outputs if folder != "."}
    files = []
    pending = [root]
    while pending:
        folder = pending.pop()
        rel = folder.relative_to(root).as_posix().lower()
        legacy = rel == ".ambai/build" or rel.startswith(".ambai/build/")
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.is_symlink() or entry.is_junction():
                    continue
                name = entry.name.lower()
                if entry.is_dir(follow_symlinks=False):
                    if rel == ".ambai":
                        if name not in {"scripts", "build"}:
                            continue
                    elif not (folder == root and name == ".ambai"):
                        if name in SKIP_DIRS or name.startswith("cmake-build-"):
                            continue
                        if legacy and name in {"output", "outputs", "obj"}:
                            continue
                    child = folder / entry.name
                    if child not in excluded:
                        pending.append(child)
                elif entry.is_file(follow_symlinks=False) and rel != ".ambai":
                    ext = os.path.splitext(name)[1]
                    # µVision 会在 OBJ 或 output 中生成同名 SCT。手工指定的分散
                    # 加载文件由目标的 linker 单独补回，不依赖路径或文件内容猜测。
                    if ext == ".sct" and folder.name.lower() in {"obj", "output", "outputs"}:
                        continue
                    if legacy and name in {"cmake_install.cmake", "makefile"}:
                        continue
                    if (
                        ext in SCRIPTS or ext in LINK_INPUTS or name in {"makefile", "cmakelists.txt"}
                        or (rel.startswith(".ambai/scripts") and ext in {".cfg", ".ini", ".json"})
                    ):
                        files.append((folder / entry.name).relative_to(root).as_posix())
                        if len(files) > 35000:
                            raise ValueError("构建依赖超过 35000 个，请选择更具体的工程目录。")
    return sorted(files)
