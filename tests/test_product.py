"""产品入口回归。仅在 pytest 临时目录创建合成工程，不调用编译器。"""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
from project import inspect

ID = "40de652f-1aa9-439a-ba91-f06bc92ae07c"
AC5 = r"5060960::V5.06 update 7 (build 960)::.\ARMCC"
CHIP = "AT32F423RCT7"
APP = dict(role="app", project="App/project/Board.uvprojx", target="Board")
IAP = dict(role="iap", project="Iap/project/Board.uvprojx", target="Board")
GCC = dict(role="app", project="App/project/gcc/CMakePresets.json", target="same", preset="app")


def save(file, content):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
    return file


def keil(file, compiler=AC5, groups=""):
    return save(file, f"""<Project><Targets><Target><TargetName>Board</TargetName>
    <pCCUsed>{compiler}</pCCUsed><TargetOption><TargetCommonOption><Device>{CHIP}</Device>
    </TargetCommonOption></TargetOption><Groups>{groups}</Groups></Target></Targets></Project>""")


def gcc(file, roles=("app", "iap")):
    return save(file, {
        "configurePresets": [dict(name=r, binaryDir="out/" + r) for r in roles],
        "buildPresets": [
            dict(name=r, configurePreset=r, targets=["same"], vendor={"ambai/firmware/1.0": dict(role=r)})
            for r in roles
        ],
    })


def manifest(*rows):
    return dict(
        schema_version=2, project_id=ID, name="产品", firmware_targets=rows,
        product=dict(model="AMB500", chip=CHIP, description="234S", hardware_version="B"),
    )


def opened(path):
    return inspect({"entry": path})


def assert_blocked(path, detail):
    p = opened(path)
    assert p["product"]["selectionBlocked"] and not p["targets"] and not p["product"]["bindings"]
    assert any(detail in msg for msg in p["product"]["issues"])
    assert "keep.c" in p["files"]


def test_v1_legacy_identity_and_native_entries(tmp_path):
    save(tmp_path / ".ambai/project-identity.json", dict(schema_version=1, project_id=ID))
    m = save(tmp_path / "AMB500.ambaiproj", dict(
        schema_version=1, name="AMB500_510_2S-4S", firmware_targets=[APP, IAP],
    ))
    a, b = [keil(tmp_path / row["project"]) for row in (APP, IAP)]
    backup = keil(tmp_path / "Unused/project/Copy.uvprojx")
    keil(tmp_path / ".ambai/tests/.work/Fake.uvprojx")
    for entry in (tmp_path, m, a, b):
        p = opened(entry)
        assert p["uid"] == ID and p["product"]["identity"] == "legacy" and not p["issues"]
        assert len(p["targets"]) == 2
        assert [x["role"] for x in p["product"]["bindings"]] == ["app", "iap"]
        assert all(".work" not in f for f in p["files"])
    other = opened(backup)
    assert other["product"]["selectionBlocked"] and any("未登记" in s for s in other["issues"])
    assert len(other["targets"]) == 2


def test_v1_missing_keil_preserves_root_gcc(tmp_path):
    save(tmp_path / "Demo.ambaiproj", dict(schema_version=1, name="Demo", firmware_targets=[APP]))
    gcc(tmp_path / "CMakePresets.json", ("app",))
    p = opened(tmp_path)
    assert [x["backend"] for x in p["targets"]] == ["GCC"]
    assert p["product"]["selectionBlocked"]
    assert p["product"]["bindings"][0]["source"] == "preset"
    assert any("Board.uvprojx" in s for s in p["issues"])


def test_v1_missing_app_keeps_iap_available_only_for_manual_selection(tmp_path):
    m = save(tmp_path / "Board.ambaiproj", dict(schema_version=1, name="Board", firmware_targets=[APP, IAP]))
    b = keil(tmp_path / IAP["project"])
    for entry in (tmp_path, m, b):
        p = opened(entry)
        assert p["product"]["selectionBlocked"]
        assert not p["product"].get("identityBlocked")
        assert [t["project"] for t in p["targets"]] == [IAP["project"]]
        assert [x["role"] for x in p["product"]["bindings"]] == ["iap"]
        assert any(APP["project"] in issue for issue in p["issues"])


def test_v1_explicit_missing_gcc_does_not_select_another_preset(tmp_path):
    row = dict(GCC, project="CMakePresets.json", preset="gone")
    save(tmp_path / "Legacy.ambaiproj", dict(schema_version=1, name="Demo", firmware_targets=[row]))
    g = gcc(tmp_path / "CMakePresets.json")
    p = opened(g)
    assert not p["targets"] and p["product"]["selectionBlocked"]


def test_legacy_id_works_from_native_without_cmake_or_manifest(tmp_path):
    save(tmp_path / ".ambai/project-identity.json", dict(project_id=ID))
    a = keil(tmp_path / APP["project"])
    assert opened(a)["uid"] == opened(tmp_path)["uid"] == ID


def test_native_file_respects_nearest_product_identity(tmp_path):
    save(tmp_path / "Outer.ambaiproj", manifest(APP))
    keil(tmp_path / APP["project"])
    nested = tmp_path / "Supplier"
    sid = "36e647cf-4952-4c72-bba4-822be4efbe99"
    save(nested / ".ambai/project-identity.json", dict(project_id=sid))
    a = keil(nested / APP["project"])
    g = gcc(nested / "CMakePresets.json", ("app",))
    keil(nested / ".ambai/tests/tools/.work/Fixture.uvprojx")
    for entry in (a, g):
        p = opened(entry)
        assert p["uid"] == sid and Path(p["root"]) == nested
        assert len(p["targets"]) == 2
        assert all(".ambai/tests" not in t["project"] for t in p["targets"])


def test_keil_group_and_file_exclusions_preserve_browsing(tmp_path):
    def flag(tag, value):
        return f"<{tag}><CommonProperty><IncludeInBuild>{value}</IncludeInBuild></CommonProperty></{tag}>"

    save(tmp_path / "Board.ambaiproj", manifest(APP))
    for name in ("on", "off", "group", "plain"):
        save(tmp_path / f"App/user/{name}.c", "")
    a = keil(tmp_path / APP["project"], groups=f"""
        <Group><GroupName>User</GroupName><Files>
        <File><FilePath>../user/on.c</FilePath>{flag('FileOption', 1)}</File>
        <File><FilePath>../user/off.c</FilePath>{flag('FileOption', 0)}</File>
        </Files></Group>
        <Group><GroupName>Group</GroupName>{flag('GroupOption', 0)}<Files>
        <File><FilePath>../user/group.c</FilePath></File></Files></Group>
        <Group><GroupName>Plain</GroupName><Files>
        <File><FilePath>../user/plain.c</FilePath></File></Files></Group>""")
    first, second, plain = opened(a)["targets"][0]["groups"]
    assert first["files"] == ["App/user/on.c", "App/user/off.c"]
    assert first["excludedFiles"] == ["App/user/off.c"]
    assert second["files"] == second["excludedFiles"] == ["App/user/group.c"]
    assert plain == dict(name="Plain", files=["App/user/plain.c"])


def test_managed_gcc_exclusions_preserve_browsing(tmp_path):
    g = gcc(tmp_path / "CMakePresets.json", ("app",))
    data = json.loads(g.read_text(encoding="utf-8"))
    meta = data["buildPresets"][0]["vendor"]["ambai/firmware/1.0"]
    files = [dict(file="Main.c", excluded=False), dict(file="Other.c", excluded=True)]
    for row in files:
        save(tmp_path / row["file"], "")
    meta.update(format="ambai-gcc/1", managed=dict(
        groups=[dict(name="App", files=files), dict(name="On", files=files[:1])],
        defines=[], includes=[],
    ))
    save(g, data)
    groups = opened(g)["targets"][0]["groups"]
    assert groups[0] == dict(name="App", files=["Main.c", "Other.c"], excludedFiles=["Other.c"])
    assert "excludedFiles" not in groups[1]


def test_native_only_two_compilers_and_same_keil_name(tmp_path):
    a = keil(tmp_path / "AMB100-TX-APP/project/Board.uvprojx")
    b = keil(tmp_path / "AMB100-TX-IAP/project/Board.uvprojx")
    gcc(tmp_path / "CMakePresets.json")
    p = opened(tmp_path)
    assert p["product"]["schema"] == 0 and p["product"]["identity"] == "path"
    assert len(p["targets"]) == 4
    bindings = p["product"]["bindings"]
    assert {(row["role"], row["source"]) for row in bindings} == {
        (role, source) for role in ("app", "iap") for source in ("path", "preset")
    }
    assert len({row["targetId"] for row in bindings}) == 4
    assert opened(a)["product"] == opened(b)["product"] == p["product"]
    keil(tmp_path / "App/project/other.uvprojx")
    keil(tmp_path / "backup/App/project/test.uvprojx")
    keil(tmp_path / "application/project/test.uvprojx")
    ambiguous = opened(tmp_path)
    assert len(ambiguous["targets"]) == 7
    assert len(ambiguous["product"]["bindings"]) == 3
    assert any("APP 有多个 Keil" in s for s in ambiguous["issues"])


def test_v2_explicit_presets_flags_and_nested_native_paths(tmp_path):
    m = save(tmp_path / "Board.ambaiproj", manifest(dict(APP, release=True), IAP, dict(GCC, primary=True)))
    save(tmp_path / ".ambai/project-identity.json", dict(project_id=ID))
    a, b = [keil(tmp_path / row["project"]) for row in (APP, IAP)]
    g = gcc(tmp_path / GCC["project"])
    c = save(g.with_name("CMakeLists.txt"), "")
    save(tmp_path / "backup/Copy.uvprojx", "invalid XML")
    original = {f: f.read_bytes() for f in tmp_path.rglob("*") if f.is_file()}
    for entry in (tmp_path, m, a, b, g, c):
        p = opened(entry)
        product = p["product"]
        assert p["uid"] == ID and product["identity"] == "manifest" and not p["issues"]
        assert product["hardwareVersion"] == "B" and product["chip"] == CHIP
        assert len(p["targets"]) == 3 and not product["selectionBlocked"]
        assert p["hiddenTargets"] == [dict(
            id="GCC|App/project/gcc/CMakePresets.json|iap|same", backend="GCC", project=GCC["project"],
            binaryDir="App/project/gcc/out/iap", listingDir="App/project/gcc/out/iap", stem="same", label="iap",
        )]
        assert sum(bool(x.get("release")) for x in product["bindings"]) == 1
        assert [x["targetId"] for x in product["bindings"] if x.get("primary")] == [
            "GCC|App/project/gcc/CMakePresets.json|app|same"
        ]
    assert {f: f.read_bytes() for f in tmp_path.rglob("*") if f.is_file()} == original


def test_only_same_native_file_exposes_hidden_output_metadata(tmp_path):
    save(tmp_path / "Board.ambaiproj", manifest(APP))
    keil(tmp_path / "Backup/Other.uvprojx")
    a = keil(tmp_path / APP["project"])
    old = a.read_text(encoding="utf-8")
    other = old.split("<Targets>")[1].split("</Targets>")[0].replace(">Board<", ">Test<")
    save(a, old.replace("</Targets>", other + "</Targets>"))
    p = opened(a)
    assert [t["name"] for t in p["targets"]] == ["Board"]
    assert p["hiddenTargets"] == [dict(
        id="AC5|App/project/Board.uvprojx|Test", backend="AC5", project=APP["project"],
        binaryDir="App/project", listingDir="App/project", stem="Test", label="Test",
    )]


@pytest.mark.parametrize("role", ["iap", dict(type="STRING", value="iap")])
def test_vendor_and_inherited_firmware_role_must_agree(tmp_path, role):
    save(tmp_path / "Board.ambaiproj", manifest(GCC))
    g = gcc(tmp_path / GCC["project"], ("app",))
    data = json.loads(g.read_text(encoding="utf-8"))
    configs = data["configurePresets"]
    configs.append(dict(name="base", hidden=True, cacheVariables=dict(FIRMWARE_ROLE=role)))
    configs[0].update(inherits="base", cacheVariables={"OTHER": "1"})
    save(g, data)
    p = opened(tmp_path)
    assert not p["targets"] and p["product"]["selectionBlocked"]
    assert any("FIRMWARE_ROLE 冲突" in msg for msg in p["issues"])
    configs[0]["cacheVariables"]["FIRMWARE_ROLE"] = "app"
    save(g, data)
    assert opened(tmp_path)["product"]["bindings"][0]["role"] == "app"


def test_v2_does_not_bind_preset_display_name_as_target(tmp_path):
    save(tmp_path / "keep.c", "")
    save(tmp_path / GCC["project"], {"configurePresets": [dict(name="same", binaryDir="out")]})
    save(tmp_path / "Board.ambaiproj", manifest(dict(role="app", project=GCC["project"], target="same")))
    assert_blocked(tmp_path, "未找到目标")


def test_v2_ambiguous_or_malformed_native_metadata(tmp_path):
    save(tmp_path / "keep.c", "")
    g = gcc(tmp_path / GCC["project"])
    save(tmp_path / "Board.ambaiproj", manifest(GCC))
    doc = json.loads(g.read_text(encoding="utf-8"))
    doc["buildPresets"][1]["name"] = "app"
    save(g, doc)
    assert_blocked(tmp_path, "未找到目标")
    assert any("预设名称重复" in s for s in opened(tmp_path)["issues"])
    doc["buildPresets"][1]["name"] = "iap"
    doc["buildPresets"][0]["vendor"]["ambai/firmware/1.0"]["device"] = 1
    save(g, doc)
    assert_blocked(tmp_path, "未找到目标")
    assert any("器件或芯片包" in s for s in opened(tmp_path)["issues"])


@pytest.mark.parametrize("document,reason", [
    ("{", "Board.ambaiproj"),
    ('{"schema_version":1,"schema_version":2}', "字段 schema_version 重复"),
    (dict(manifest(APP), schema_version=3), "schema_version"),
    (dict(manifest(APP), schema_version=True), "schema_version"),
    (dict(manifest(APP), project_id="invalid"), "project_id"),
    (manifest(), "firmware_targets"),
    (manifest(APP, APP), "重复声明"),
    (manifest(APP, dict(APP, role="iap")), "重复绑定"),
    (manifest(dict(APP, role="wrong")), "role"),
    (manifest(dict(APP, project="../outside.uvprojx")), "相对路径"),
    (manifest(dict(APP, project=r"C:\outside.uvprojx")), "相对路径"),
    (manifest(dict(APP, primary="false")), "布尔值"),
    (manifest(dict(APP, primary=True), dict(GCC, primary=True)), "重复指定 primary"),
    (manifest(dict(APP, release=True), dict(GCC, release=True)), "重复指定 release"),
    (manifest(APP, IAP), "Iap/project/Board.uvprojx"),
    (manifest(dict(APP, target="unknown")), "未找到目标"),
    (manifest(dict(GCC, preset="unknown")), "未找到目标"),
    (manifest(dict(GCC, role="iap")), "角色与 CMake"),
    (manifest(dict(role="app", project=GCC["project"], target="same")), "多个目标"),
])
def test_invalid_manifest_does_not_pick_another_target(tmp_path, document, reason):
    save(tmp_path / "keep.c", "")
    keil(tmp_path / APP["project"])
    gcc(tmp_path / GCC["project"])
    save(tmp_path / "Board.ambaiproj", document)
    assert_blocked(tmp_path, reason)


def test_conflicting_identity_and_multiple_manifests(tmp_path):
    save(tmp_path / "keep.c", "")
    keil(tmp_path / APP["project"])
    m = save(tmp_path / "Board.ambaiproj", manifest(APP))
    identity = tmp_path / ".ambai/project-identity.json"
    save(identity, dict(project_id="7bc77cd3-c2fd-4262-99e2-298304df346c"))
    assert_blocked(m, "冲突")
    assert opened(m)["product"]["identityBlocked"]
    save(identity, dict(project_id=123))
    assert_blocked(tmp_path, "project_id")
    assert opened(tmp_path)["product"]["identityBlocked"]
    save(identity, dict(project_id=ID))
    save(tmp_path / "Other.ambaiproj", manifest(APP))
    assert_blocked(tmp_path, "多个 .ambaiproj")
    assert_blocked(m, "多个 .ambaiproj")
    assert opened(m)["product"]["identityBlocked"]


@pytest.mark.parametrize("bad", ["{", dict(manifest(APP), schema_version=7), dict(manifest(APP), project_id="")])
def test_identity_failures_are_distinct_from_target_or_display_errors(tmp_path, bad):
    m = save(tmp_path / "Board.ambaiproj", bad)
    assert opened(m)["product"]["identityBlocked"]
    save(m, dict(manifest(APP), name=""))
    p = opened(m)
    assert p["uid"] == ID and p["product"]["selectionBlocked"] and not p["product"].get("identityBlocked")


@pytest.mark.parametrize("compiler", ["", AC5.replace("5060960", "5060959"), AC5.replace("960)", "961)"), "ARMCLANG"])
def test_compiler_pin_applies_to_v2_not_native_browsing(tmp_path, compiler):
    save(tmp_path / "keep.c", "")
    keil(tmp_path / APP["project"], compiler)
    assert len(opened(tmp_path)["targets"]) == 1
    save(tmp_path / "Board.ambaiproj", manifest(APP))
    assert_blocked(tmp_path, "build 960")
