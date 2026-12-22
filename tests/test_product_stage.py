"""入口副本只验证产品配置和文件保真度，不运行用户工程。"""

import json
import os
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
import product_stage
import project
import protection


CHIP = "AT32F423RCT7"
ID = "861350c3-724a-46df-bab2-db64be58c983"
AC5 = r"5060960::V5.06 update 7 (build 960)::.\ARMCC"


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(value, bytes):
        return path.write_bytes(value)
    return path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")


def keil(path, chip=CHIP, tool=AC5):
    write(path, f"""<Project><Targets><Target><TargetName>Board</TargetName>
    <pCCUsed>{tool}</pCCUsed><TargetOption><TargetCommonOption><Device>{chip}</Device>
    </TargetCommonOption></TargetOption></Target></Targets></Project>""")


def gcc(root, role="app"):
    write(root / "CMakePresets.json", {
        "configurePresets": [{"name": "cfg", "binaryDir": "output/gcc"}],
        "buildPresets": [dict(name="fast", configurePreset="cfg", targets=["Board"],
                              vendor={"ambai/firmware/1.0": dict(role=role, device=CHIP)})],
    })


def request_for(root):
    p = project.inspect({"entry": root})
    return dict(root=str(root), entry=str(root), uid=p["uid"], folder=str(root.parent / "backups"),
                destination=str(root.parent / "new"),
                options=dict(name="本体", model="AMB500", chip=CHIP, description="234S"))


def ready(req):
    receipt = protection.create(dict(req, digest=protection.preview(req)["digest"]))
    return dict(req, digest=product_stage.draft(req)["digest"], id=receipt["id"], backupDigest=receipt["digest"])


def tree(root):
    return {item.relative_to(root): item.read_bytes() if item.is_file() else None for item in root.rglob("*")}


def test_v1_preserves_unknown_fields_and_only_drops_repository_metadata(tmp_path):
    root = tmp_path / "3_旧工程"
    targets = []
    for role in ("app", "iap"):
        filename = role.capitalize() + "工程/project/Board.uvprojx"
        keil(root / filename)
        targets.append(dict(role=role, project=filename.replace("/", "\\"), target="Board", release=True, note=role))
    write(root / ".ambai/project-identity.json", {"project_id": ID})
    write(root / "My.ambaiproj", dict(schema_version=1, name="旧名称", firmware_targets=targets[::-1],
                                      instrument_plan=".ambai/tests/instrument.json", x={"shared": True}))
    write(root / ".ambai/tests/instrument.json", {"test": 1})
    write(root / ".ambai/build/app/run.ps1", 'throw "脚本禁止执行"')
    write(root / "App工程/user/version.h", "// 旧版本\r\n#define CODE 4786U\r\n".encode("gbk"))
    write(root / "子模块/source.c", "int item;")
    write(root / "Release/old.bin", bytes(range(256)))
    (root / "空目录").mkdir()
    for item in [".svn/wc.db", ".git/config", ".gitignore", ".gitattributes", ".gitmodules", "子模块/.git"]:
        write(root / item, b"untracked")
    gcc(root)
    before = tree(root)
    req = request_for(root)
    req["options"].update(hardwareVersion="B", primary=dict(app="GCC|CMakePresets.json|fast|Board"))
    preview = product_stage.draft(req)
    assert tree(root) == before
    data = json.loads(preview["text"])
    assert data["project_id"] == ID
    assert data["schema_version"] == 2 and data["product"]["hardware_version"] == "B"
    assert data["x"] == {"shared": True} and data["instrument_plan"] == ".ambai/tests/instrument.json"
    assert [x.get("note") for x in data["firmware_targets"]] == ["iap", "app", None]
    assert [x.get("release") for x in data["firmware_targets"]] == [True, True, None]
    assert data["firmware_targets"][2] == dict(role="app", project="CMakePresets.json",
                                              target="Board", preset="fast", primary=True)
    assert preview["manifest"] == "My.ambaiproj"
    req = ready(req)
    backup_tree = tree(tmp_path / "backups")
    result = product_stage.stage(req)
    assert tree(root) == before and tree(tmp_path / "backups") == backup_tree
    assert set(result["skipped"]) == {".svn", ".git", ".gitignore", ".gitattributes", ".gitmodules", "子模块/.git"}
    expected = {k: v for k, v in before.items() if not any(part.startswith(".git") or part == ".svn" for part in k.parts)}
    expected[Path("My.ambaiproj")] = preview["text"].encode()
    assert tree(tmp_path / "new") == expected
    assert result["files"] == sum(v is not None for v in expected.values())
    app = project.inspect({"entry": result["entry"]})
    assert app["uid"] == ID and len(app["targets"]) == 3 and not app["issues"]


def test_existing_v2_retains_choices_and_hardware(tmp_path):
    root = tmp_path / "old"
    gcc(root)
    write(root / "My.ambaiproj", dict(
        schema_version=2, name="原名", project_id=ID, product=dict(
            model="AMB500", chip=CHIP, description="原说明", hardware_version="A", custom=[6]
        ),
        firmware_targets=[dict(role="app", project="CMakePresets.json", target="Board",
                               preset="fast", extra=True, release=True, primary=True)]
    ))
    req = request_for(root)
    plan = json.loads(product_stage.draft(req)["text"])
    assert plan["product"]["custom"] == [6] and plan["product"]["hardware_version"] == "A"
    assert plan["firmware_targets"][0]["primary"]
    req["options"].update(hardwareVersion="", primary={"app": ""})
    modified = json.loads(product_stage.draft(req)["text"])
    row = modified["firmware_targets"][0]
    assert "hardware_version" not in modified["product"] and "primary" not in row
    assert row["release"] and row["extra"]


def test_inferred_path_identity_is_stable_in_separate_copy(tmp_path):
    root = tmp_path / "native"
    keil(root / "App/project/Board.uvprojx")
    req = ready(request_for(root))
    result = product_stage.stage(req)
    p = project.inspect({"entry": result["entry"]})
    assert Path(result["entry"]).name == "本体.ambaiproj"
    assert p["uid"] == req["uid"] and p["product"]["identity"] == "manifest"
    assert len(p["targets"]) == 1
    assert not list(root.glob("*.ambaiproj"))


@pytest.mark.parametrize("name", ["../outside", r"App\rewrite", "C:other", "a:b", "LPT1", "CON.fw", "x.", "名" * 250])
def test_new_entry_must_be_a_valid_single_filename(tmp_path, name):
    root = tmp_path / "native"
    keil(root / "App/project/Board.uvprojx")
    req = request_for(root)
    req["options"]["name"] = name
    with pytest.raises(ValueError, match="文件名"):
        product_stage.draft(req)
    assert not Path(req["destination"]).exists()


@pytest.mark.parametrize("case", ["duplicate", "unknownRole", "chip", "tool", "missing", "role", "target", "uid"])
def test_invalid_registration_must_not_drop_a_target(tmp_path, case):
    root = tmp_path / "old"
    keil(root / "App/project/Board.uvprojx", tool="default" if case == "tool" else AC5)
    if case == "duplicate":
        keil(root / "App/project/Other.uvprojx")
    if case == "unknownRole":
        keil(root / "Backup/project/Board.uvprojx")
    if case == "chip":
        keil(root / "Iap/project/Board.uvprojx", chip="AT32F423CCT7")
    if case == "missing":
        write(root / "Old.ambaiproj", dict(schema_version=1, name="旧工程", firmware_targets=[
            dict(role="app", project="App/project/Board.uvprojx", target="Board"),
            dict(role="iap", project="Iap/project/Board.uvprojx", target="Board"),
        ]))
    req = request_for(root)
    if case == "role":
        req["options"]["primary"] = {"iap": "AC5|App/project/Board.uvprojx|Board"}
    if case == "target":
        req["options"]["primary"] = {"app": "unknown"}
    if case == "uid":
        req["uid"] = ID
    with pytest.raises(ValueError):
        product_stage.draft(req)
    assert not Path(req["destination"]).exists()


@pytest.mark.parametrize("case", ["source", "backup", "preview", "inside", "underBackup", "existing", "partial"])
def test_refuse_stale_or_unsafe_stage(tmp_path, monkeypatch, case):
    root = tmp_path / "old"
    gcc(root)
    write(root / "test.dat", b"v1")
    req = ready(request_for(root))
    destination = Path(req["destination"])
    if case == "source":
        write(root / "test.dat", b"v2")
    if case == "backup":
        write(tmp_path / "backups" / req["id"] / "content/test.dat", b"v2")
    if case == "preview":
        req["options"]["model"] = "不同型号"
    if case == "inside":
        req["destination"] = str(root / "child")
    if case == "underBackup":
        req["destination"] = str(tmp_path / "backups/child")
    if case == "existing":
        write(destination / "keep", b"protected")
    if case == "partial":
        original = product_stage._copy

        def race(*args):
            result = original(*args)
            write(destination / "test.dat", b"other")
            return result

        monkeypatch.setattr(product_stage, "_copy", race)
    saved = tree(tmp_path)
    with pytest.raises(ValueError):
        product_stage.stage(req)
    if case == "partial":
        assert (destination / "test.dat").read_bytes() == b"other"
    else:
        assert tree(tmp_path) == saved


@pytest.mark.skipif(not os.environ.get("AMBAI_STANDARD_FIXTURES"), reason="未指定隔离基准目录")
@pytest.mark.parametrize("prefix,expected", [("3_", 2), ("4545_", 4)])
def test_reference_copy(tmp_path, prefix, expected):
    source, = Path(os.environ["AMBAI_STANDARD_FIXTURES"]).glob(prefix + "*")
    root = shutil.copytree(source, tmp_path / source.name)
    req = request_for(root)
    if prefix == "4545_":
        req["options"].update(model="AMB100-TX", chip="AT32F423CCT7", description="PDU测温")
    req["options"]["name"] = root.name
    before = tree(root)
    result = product_stage.stage(ready(req))
    p = project.inspect(result)
    assert p["uid"] == req["uid"] and not p["issues"] and len(p["targets"]) == expected
    assert {b["role"] for b in p["product"]["bindings"]} == {"app", "iap"}
    assert tree(root) == before
