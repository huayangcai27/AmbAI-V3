import json
import os
import subprocess
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
import protection


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "工作工程"
    entries = {
        "App/user/Version.h": "// 版本\r\n".encode("cp936"),
        ".ambai/build/app/version-output.ps1": b"test",
        ".svn/wc.db": b"test\0db",
        ".git/HEAD": b"local metadata",
        "Docs/原理图.SchDoc": b"\x80\xfe",
        "Release/4660_APP.bin": b"\xef\x00" * 600_000,
        "未跟踪.tmp": b"",
    }
    for rel, content in entries.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    (root / "空目录").mkdir()
    if os.name == "nt":
        import ctypes

        hidden = str(root / ".ambai/build/app/version-output.ps1")
        assert ctypes.windll.kernel32.SetFileAttributesW(hidden, 2)
    return {"root": root, "folder": tmp_path / "备份" / "project"}


def test_complete_and_independent(project):
    root, folder = project["root"], project["folder"]
    files = {path.relative_to(root): path.read_bytes() for path in root.rglob("*") if path.is_file()}
    plan = protection.preview(project)
    assert plan["files"] == len(files) and plan["bytes"] == sum(map(len, files.values()))
    assert not folder.exists()
    made = protection.create({**project, **plan})
    copy = Path(made["folder"]) / "content"
    assert copy.parent == folder / made["id"] and (copy / "空目录").is_dir()
    assert {path.relative_to(copy): path.read_bytes() for path in copy.rglob("*") if path.is_file()} == files
    assert protection.preview(project) == plan
    again = protection.create({**project, **plan})
    assert again["id"] != made["id"] and again["digest"] == made["digest"]
    (root / "未跟踪.tmp").write_bytes(b"another edit")
    assert protection.verify({**project, "id": made["id"], **plan}) == made
    root.rename(root.with_name("moved"))
    assert protection.verify({**project, "id": made["id"]}) == made
    root.write_bytes(b"replaced")
    assert protection.verify({**project, "id": made["id"]}) == made


@pytest.mark.parametrize("added", [False, True])
def test_windows_directory_size_changes_on_enumeration(project, monkeypatch, added):
    expected = protection.preview(project)
    folder = project["root"] / "空目录"
    original = protection._plain
    first = original(folder)
    calls = 0

    def directory_stat(path):
        nonlocal calls
        if path != folder:
            return original(path)
        calls += 1
        if calls == 2 and added:
            (folder / "新增文件.txt").touch()
        return SimpleNamespace(st_mode=first.st_mode, st_dev=first.st_dev, st_ino=first.st_ino,
                               st_mtime_ns=first.st_mtime_ns, st_size=4096 if calls == 1 else 0)

    monkeypatch.setattr(protection, "_plain", directory_stat)
    if added:
        with pytest.raises(ValueError, match="空目录"):
            protection.preview(project)
    else:
        assert protection.preview(project) == expected
    assert calls == 2


def test_native_temp_location_preserves_short_path_identity():
    # Windows 的 TEMP 可能用 ADMINI~1 等短路径，pytest 的 tmp_path 会先展开。
    with TemporaryDirectory(prefix="ambai-protection-") as temp:
        args = {"root": Path(temp) / "sample", "folder": Path(temp) / "snapshots"}
        args["root"].mkdir()
        made = protection.create({**args, **protection.preview(args)})
        with pytest.raises(ValueError, match="独立"):
            protection.recover(made["folder"], args["root"].resolve() / "child")
        args["root"].rename(args["root"].with_name("moved"))
        assert protection.verify({**args, "id": made["id"], "digest": made["digest"]}) == made
        with pytest.raises(ValueError, match="独立"):
            protection.recover(made["folder"], args["root"].resolve())
        args["root"].write_bytes(b"replacement")
        target = Path(temp) / "restored"
        plan = protection.recover(made["folder"], target)
        protection.recover(made["folder"], target, apply=plan["token"])
        assert target.is_dir() and args["root"].read_bytes() == b"replacement"


@pytest.mark.parametrize("where", ["inside", "outside", "same", "relative", "dotdot"])
def test_folder_boundaries(project, where):
    root = project["root"]
    folder = {
        "inside": root / "backup",
        "outside": root.parent,
        "same": root,
        "relative": Path("relative"),
        "dotdot": root / ".." / "elsewhere",
    }[where]
    with pytest.raises(ValueError):
        protection.preview({**project, "folder": folder})


def test_missing_and_stale_consent(project):
    plan = protection.preview(project)
    with pytest.raises(ValueError, match="先预览"):
        protection.create(project)
    (project["root"] / ".svn/wc.db").write_bytes(b"xxxx\0db")
    with pytest.raises(ValueError, match="变化"):
        protection.create({**project, **plan})
    assert not project["folder"].exists()


@pytest.mark.parametrize("tamper", ["edit", "add", "missing_directory", "receipt", "id", "digest", "origin"])
def test_verify_detects_changes(project, tamper):
    made = protection.create({**project, **protection.preview(project)})
    args = {**project, "id": made["id"]}
    saved = Path(made["folder"])
    copy = saved / "content"
    if tamper == "edit":
        (copy / "Docs/原理图.SchDoc").write_bytes(b"\x81\xfe")
    elif tamper == "add":
        (copy / "extra").mkdir()
    elif tamper == "missing_directory":
        (copy / "空目录").rename(copy / "renamed")
    elif tamper == "receipt":
        (saved / "manifest.json").write_bytes(b"{}")
    elif tamper == "id":
        args["id"] = "../" + made["id"]
    elif tamper == "digest":
        args["digest"] = "0" * 64
    else:
        args["root"] = project["root"].with_name("other")
    with pytest.raises(ValueError):
        protection.verify(args)


def test_source_changed_during_copy(project, monkeypatch):
    plan = protection.preview(project)
    original_scan = protection._scan

    def mutate_after_copy(base, root, destination=None):
        result = original_scan(base, root, destination)
        if destination:
            (root / "新增.log").write_bytes(b"edit")
        return result

    monkeypatch.setattr(protection, "_scan", mutate_after_copy)
    with pytest.raises(ValueError, match="变化"):
        protection.create({**project, **plan})
    (partial,) = project["folder"].iterdir()
    assert (partial / "content").exists() and not (partial / "manifest.json").exists()
    with pytest.raises(ValueError, match="未完成"):
        protection.verify({**project, "id": partial.name})


def test_reject_hardlinks(project):
    aliased = project["root"] / "alias"
    aliased.hardlink_to(project["root"] / "未跟踪.tmp")
    with pytest.raises(ValueError, match="硬链接"):
        protection.preview(project)


@pytest.mark.parametrize("where", ["source", "folder", "snapshot"])
def test_refuse_symlinks(project, tmp_path, where):
    outside = tmp_path / "outside"
    outside.mkdir()
    root = project["root"]
    if where == "source":
        link = root / "link"
    elif where == "folder":
        link = project["folder"].parent
    else:
        made = protection.create({**project, **protection.preview(project)})
        link = Path(made["folder"]) / "content/linked"
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(outside), str(link))
    else:
        link.symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match="链接"):
        if where == "snapshot":
            protection.verify({**project, "id": made["id"]})
        else:
            protection.preview(project)
    assert not any(outside.iterdir())


@pytest.mark.parametrize("identity", ["Board.ambaiproj", ".ambai/project-identity.json"])
def test_backup_cannot_follow_replaced_identity(project, identity):
    file = project["root"] / identity
    uid = str(uuid.uuid4())
    data = {"schema_version": 1, "project_id": uid}
    file.write_text(json.dumps(data), encoding="utf8")
    request = dict(project, uid=uid)
    first = protection.preview(request)
    file.write_text(json.dumps(dict(data, project_id=str(uuid.uuid4()))), encoding="utf8")
    with pytest.raises(ValueError, match="工程身份"):
        protection.preview(request)
    with pytest.raises(ValueError, match="工程身份"):
        protection.create(dict(request, **first))
    assert not project["folder"].exists()


def test_recover_cli_after_project_removed(project, tmp_path):
    saved = protection.create({**project, **protection.preview(project)})
    original = project["root"].rename(tmp_path / "移走的原工程")
    target = tmp_path / "新目录 有空格"
    cmd = [sys.executable, "-I", "-B", "-X", "utf8", protection.__file__, saved["folder"], target,
           "--digest", saved["digest"]]
    preview = subprocess.run(cmd, check=True, capture_output=True, encoding="utf8")
    assert "只读预览通过" in preview.stdout and not target.exists()
    token = preview.stdout.split("--apply ")[-1].strip()
    done = subprocess.run(cmd + ["--apply", token], check=True, capture_output=True, encoding="utf8")
    assert "恢复内容已核验" in done.stdout and not project["root"].exists()
    assert (target / "空目录").is_dir()
    assert {p.relative_to(target): p.read_bytes() for p in target.rglob("*") if p.is_file()} == {
        p.relative_to(original): p.read_bytes() for p in original.rglob("*") if p.is_file()
    }
    with pytest.raises(ValueError, match="尚不存在"):
        protection.recover(saved["folder"], target, digest=saved["digest"], apply=token)


def test_recovery_checks_destination_and_registration(project, tmp_path):
    saved = protection.create({**project, **protection.preview(project)})
    snapshot, target = Path(saved["folder"]), tmp_path / "restored"
    plan = protection.recover(snapshot, target, digest=saved["digest"])
    for invalid in (project["root"], project["root"] / "child", snapshot.parent / "child",
                    snapshot / "content/extra", tmp_path / "missing/child", Path("relative")):
        with pytest.raises(ValueError):
            protection.recover(snapshot, invalid)
    with pytest.raises(ValueError, match="预览"):
        protection.recover(snapshot, target, apply=plan["token"])
    with pytest.raises(ValueError, match="预览"):
        protection.recover(snapshot, tmp_path / "other", digest=saved["digest"], apply=plan["token"])
    with pytest.raises(ValueError, match="凭据"):
        protection.recover(snapshot, target, digest="0" * 64)
    assert not target.exists() and not (tmp_path / "other").exists()
    target.mkdir()
    with pytest.raises(ValueError, match="尚不存在"):
        protection.recover(snapshot, target, digest=saved["digest"], apply=plan["token"])
    assert not any(target.iterdir())


def test_recovery_rejects_redirected_parent_or_linked_data(project, tmp_path):
    saved = protection.create({**project, **protection.preview(project)})
    snapshot = Path(saved["folder"])
    target, link = tmp_path / "outside", tmp_path / "link"
    target.mkdir()
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)
    with pytest.raises(ValueError, match="链接"):
        protection.recover(snapshot, link / "child")
    (tmp_path / "alias").hardlink_to(snapshot / "content/未跟踪.tmp")
    with pytest.raises(ValueError, match="硬链接"):
        protection.recover(snapshot, target / "child")
    assert not any(target.iterdir())


def test_receipt_only_does_not_attest_origin(project, tmp_path):
    saved = protection.create({**project, **protection.preview(project)})
    snapshot, target = Path(saved["folder"]), tmp_path / "new"
    before = protection.recover(snapshot, target)
    (snapshot / "content/未跟踪.tmp").write_bytes(b"edited")
    changed = protection._scan(snapshot / "content", project["root"])
    (snapshot / "manifest.json").write_bytes(protection._receipt(project["root"], snapshot, changed))
    assert not protection.recover(snapshot, target)["independent"]
    with pytest.raises(ValueError, match="预览"):
        protection.recover(snapshot, target, apply=before["token"])
    with pytest.raises(ValueError, match="凭据"):
        protection.recover(snapshot, target, digest=saved["digest"])
    assert not target.exists()


@pytest.mark.parametrize("change", ["source", "destination"])
def test_recovery_checks_both_trees_after_copy(project, tmp_path, monkeypatch, change):
    saved = protection.create({**project, **protection.preview(project)})
    snapshot, target = Path(saved["folder"]), tmp_path / "restored"
    plan = protection.recover(snapshot, target)
    scan = protection._scan

    def change_after_copy(base, root, destination=None):
        result = scan(base, root, destination)
        if destination:
            ((base if change == "source" else destination) / "extra").mkdir()
        return result

    monkeypatch.setattr(protection, "_scan", change_after_copy)
    with pytest.raises(ValueError):
        protection.recover(snapshot, target, apply=plan["token"])
    assert target.is_dir() and not (project["root"] / "extra").exists()
