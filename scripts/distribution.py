"""Windows x64 离线安装包。只读取构建结果和指定的运行依赖。"""
import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
APP = "resources/app/"
RUNTIME = ROOT / "runtime"
CSC = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"


class Payload:
    def __init__(self, archive):
        self.archive = archive
        self.files = {}

    def add(self, name, content):
        if name.casefold() in self.files or "\\" in name or ".." in name.split("/") or name.startswith("/"):
            raise ValueError(name)
        parts = name.casefold().split("/")
        if set(parts) & {".env", ".svn", ".git", ".ambai", ".codex", "auth.json", "samples", "cookies", "login data"} or name.lower().endswith((".db", ".sqlite", ".key", ".pfx", ".pem", ".log", ".schdoc")):
            raise ValueError("发布包中不允许包含本机数据或项目资料 · " + name)
        if isinstance(content, Path):
            if not content.is_file() or content.is_symlink():
                raise ValueError(str(content))
            with content.open("rb") as f:
                digest = hashlib.file_digest(f, "sha256").hexdigest()
            self.archive.write(content, name)
        else:
            digest = hashlib.sha256(content).hexdigest()
            self.archive.writestr(name, content)
        self.files[name.casefold()] = digest + " " + name + "\n"

    def tree(self, source, target, extensions=None):
        if not source.is_dir():
            raise FileNotFoundError(str(source))
        for file in sorted(source.rglob("*")):
            if file.is_symlink() or file.is_junction():
                raise ValueError(str(file))
            if not file.is_file() or "__pycache__" in file.parts or file.name in ("direct_url.json", "RECORD"):
                continue
            if extensions and file.suffix.lower() not in extensions:
                continue
            self.add(target + "/" + file.relative_to(source).as_posix(), file)


def desktop(bundle, tag):
    meta = json.loads((ROOT / "package.json").read_bytes())
    version = (RUNTIME / "version").read_text().strip()
    if version != meta["devDependencies"]["electron"]:
        raise ValueError("Electron 版本不匹配")
    for name in ("chrome_100_percent.pak chrome_200_percent.pak d3dcompiler_47.dll dxcompiler.dll "
                 "dxil.dll ffmpeg.dll icudtl.dat LICENSE LICENSES.chromium.html resources.pak "
                 "snapshot_blob.bin v8_context_snapshot.bin version vk_swiftshader_icd.json "
                 "vk_swiftshader.dll vulkan-1.dll").split():
        bundle.add(name, RUNTIME / name)
    bundle.add("AmbAI.Desktop.exe", RUNTIME / "electron.exe")
    bundle.tree(RUNTIME / "locales", "locales", {".pak"})
    package = {k: meta[k] for k in ("name", "main", "version", "type", "productName")}
    bundle.add(APP + "package.json", json.dumps(package).encode())
    bundle.add(APP + "distribution.json", json.dumps({"format": 1, "build": tag}).encode())
    bundle.add(APP + "Docs/Guide.html", ROOT / "Docs/Installed.html")
    for name in ("out/ambai-core.exe", "out/main.cjs", "out/preload.cjs", "out/AmbAI.ico",
                 "out/DefuSnap/AmbAI.Capture.exe", "out/DefuSnap/LICENSE",
                 "requirements.txt", "runtime/tools/ambai-trace.exe"):
        bundle.add(APP + name, ROOT / name)
    bundle.tree(ROOT / "out/ui", APP + "out/ui")
    bundle.tree(ROOT / "services", APP + "services", {".py", ".js", ".cjs", ".json", ".h", ".cmake", ".txt", ".repl"})
    for name in ("bin/codex.exe", "codex-resources/codex-command-runner.exe",
                 "codex-resources/codex-windows-sandbox-setup.exe", "LICENSE", "NOTICE", "codex-package.json"):
        bundle.add(APP + "runtime/tools/codex/" + name, RUNTIME / "tools/codex" / name)
    bundle.add(APP + "runtime/tools/codex/codex-path/.keep", b"")
    # Konium 适配器使用本地 esbuild，在安装机上不依赖开发目录的模块解析。
    esbuild = (ROOT / "node_modules/esbuild").resolve(strict=True)
    for file in ("lib/main.js", "package.json", "LICENSE.md"):
        bundle.add(APP + "node_modules/esbuild/" + file, esbuild / file)
    for file in ("esbuild.exe", "package.json"):
        bundle.add(APP + "node_modules/@esbuild/win32-x64/" + file, esbuild.parent / "@esbuild/win32-x64" / file)
    for name in ("out/ui/index.html", "services/worker.py", "services/svn_team.py"):
        if (APP + name).casefold() not in bundle.files:
            raise ValueError("缺少 " + name)


def interpreter(bundle, embed):
    with embed.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3":
            raise ValueError("需要已核验的 Python 3.12.10 Windows x64 嵌入包")
    with ZipFile(embed) as package:
        for name in package.namelist():
            bundle.add(APP + "runtime/interpreter/" + name, package.read(name))
    # 只取声明的五个库。不复制用户的解释器、site-packages 或 .pth 启动脚本。
    roots = [RUNTIME / "python", Path(sys.base_prefix) / "Lib/site-packages"]
    modules = {"pyserial": "serial", "pyelftools": "elftools", "unicorn": "unicorn",
               "Pillow": "PIL", "pypdf": "pypdf"}
    for requirement in (ROOT / "requirements.txt").read_text().splitlines():
        key, version = requirement.split("==")
        spec = key.lower() + "-" + version + ".dist-info"
        parent = next((p for p in roots if (p / spec).is_dir()), None)
        if not parent or importlib.metadata.Distribution.at(parent / spec).version != version:
            raise ValueError("缺少 " + requirement)
        for name in [modules[key], spec]:
            bundle.tree(parent / name, APP + "runtime/python/" + name)
    if (APP + "runtime/python/PIL/_imaging.cp312-win_amd64.pyd").lower() not in bundle.files:
        raise ValueError("Pillow 必须匹配 Python 3.12 x64")


def compile_exe(dest, *args):
    subprocess.run([str(CSC), "/nologo", "/target:winexe", "/platform:x64", "/optimize+",
                    "/codepage:65001", "/win32icon:" + str(ROOT / "out/AmbAI.ico"),
                    "/reference:System.IO.Compression.dll", "/reference:System.IO.Compression.FileSystem.dll",
                    "/out:" + str(dest), *args, str(ROOT / "scripts/Setup.cs")], check=True)


def protected(path):
    return os.path.lexists(str(path) + ".keep")


def publish_setup(source, output):
    # 只轮换工程 out 下的约定文件名，其他路径沿用禁止覆盖的发布规则。
    out = ROOT / "out"
    if output == out / "AmbAI-dev.exe":
        if protected(output) or output.is_symlink() or out.is_junction() or out.is_symlink():
            raise FileExistsError(output)
        source.replace(output)
        return
    source.rename(output)
    qa = re.compile(r"AmbAI-qa-[0-9]+\.exe", re.I)
    if output.parent != out or not qa.fullmatch(output.name) or out.is_junction() or out.is_symlink():
        return
    try:
        history = [(p.stat().st_mtime_ns, p) for p in out.iterdir()
                   if p != output and qa.fullmatch(p.name) and not protected(p)
                   and not p.is_symlink() and p.is_file()]
    except OSError as error:
        print("跳过测试包轮换", error, file=sys.stderr)
        return
    for _, path in sorted(history, reverse=True)[1:]:
        try:
            if not protected(path):
                path.unlink()
        except OSError as error:
            print("保留未能清理的测试包", error, file=sys.stderr)


def portable(destination, build_tag, embed):
    """与安装版共用载荷和启动器，在同卷校验完整目录后再交付。"""
    if os.path.lexists(destination) or str(destination).startswith("\\\\"):
        raise FileExistsError("绿色版需要全新的本地目录")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix="ambai-portable-") as temp:
        stage = Path(temp) / "portable"
        package = Path(temp) / "payload.zip"
        with ZipFile(package, "w", ZIP_STORED) as archive:
            bundle = Payload(archive)
            desktop(bundle, build_tag)
            interpreter(bundle, embed)
            manifest = "".join(sorted(bundle.files.values())).encode()
            archive.writestr("files.sha256", manifest)
        build_id = hashlib.sha256(manifest).hexdigest()
        version = stage / "versions" / build_id[:16]
        with ZipFile(package) as archive:
            archive.extractall(version)
        if (version / "files.sha256").read_bytes() != manifest:
            raise ValueError("绿色版清单校验失败")
        for row in manifest.decode().splitlines():
            with (version / row[65:]).open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != row[:64]:
                    raise ValueError("绿色版文件校验失败：" + row[65:])
        compile_exe(stage / "AmbAI.exe", "/define:LAUNCHER")
        (stage / "running.lock").touch()
        (stage / "active.txt").write_text(f"AmbAI-1\n{build_id}\n\n", encoding="ascii")
        if os.path.lexists(destination):
            raise FileExistsError(destination)
        stage.rename(destination)
        print(destination, len(bundle.files), "files verified")


def main():
    parser = argparse.ArgumentParser()
    dev = ROOT / "out/AmbAI-dev.exe"
    outputs = parser.add_mutually_exclusive_group()
    outputs.add_argument("--output", type=Path, default=dev, help="默认覆盖 out/AmbAI-dev.exe")
    outputs.add_argument("--portable-root", type=Path, help="仅生成新绿色版目录，不生成安装包")
    parser.add_argument("--build", required=True)
    parser.add_argument("--embed", type=Path, required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}", args.build):
        parser.error("构建标识无效")
    if args.portable_root is not None:
        target = args.portable_root.absolute()
        if target.is_symlink() or target.is_junction() or any(
                target.resolve().is_relative_to(ROOT / p) for p in ("runtime", "src", "out/ui", "services", "local-data")):
            parser.error("绿色版路径无效")
        return portable(target.resolve(), args.build, args.embed)
    if args.output.is_symlink() or (args.output == dev and dev.resolve() != dev):
        parser.error("安装包路径不能指向链接")
    output = args.output.resolve()
    if (output.exists() and output != dev) or protected(output) or output.suffix.lower() != ".exe" or any(
            output.is_relative_to(ROOT / p) for p in ("runtime", "out/ui", "services", "local-data")):
        parser.error("请指定全新的 EXE 路径")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix="setup-") as tmp:
        work = Path(tmp)
        payload = work / "package.zip"
        with ZipFile(payload, "w", ZIP_DEFLATED, compresslevel=2) as archive:
            bundle = Payload(archive)
            desktop(bundle, args.build)
            interpreter(bundle, args.embed)
            manifest = "".join(sorted(bundle.files.values())).encode()
            archive.writestr("files.sha256", manifest)
        build_id = hashlib.sha256(manifest).hexdigest()
        (work / "identity.txt").write_text(build_id, encoding="ascii")
        compile_exe(work / "AmbAI.exe", "/define:LAUNCHER")
        compile_exe(work / "Setup.exe", "/resource:" + str(payload) + ",payload",
                    "/resource:" + str(work / "identity.txt") + ",identity",
                    "/resource:" + str(work / "AmbAI.exe") + ",launcher")
        publish_setup(work / "Setup.exe", output)
        print(output, len(bundle.files), "files", build_id[:16])


if __name__ == "__main__":
    main()
