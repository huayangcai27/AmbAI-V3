"""只读迁移预览。所有输入都由测试在独立临时目录创建。"""

from test_product import APP, IAP, gcc, keil, manifest, save
from standard import inspect_standard


def group(*paths, disabled=False):
    flag = "<GroupOption><CommonProperty><IncludeInBuild>0</IncludeInBuild></CommonProperty></GroupOption>"
    files = "".join(f"<File><FilePath>../{path}</FilePath></File>" for path in paths)
    return f"<Group>{flag if disabled else ''}<Files>{files}</Files></Group>"


def preview(root):
    def snapshot():
        return {p: p.read_bytes() if p.is_file() else None for p in root.rglob("*")}

    original = snapshot()
    report = inspect_standard({"entry": str(root)})
    assert snapshot() == original
    plan = {row["file"]: row for row in report["proposals"]}
    assert len(plan) == len(report["proposals"])
    return plan, [f["message"] for f in report["findings"]]


def test_preserve_unlisted_and_disabled_pairs_by_layer(tmp_path):
    folder = "Example-APP"
    for name in ("app/src/modbus.c", "app/inc/ModBus.h", "drv/modbus.c", "drv/modbus.h",
                 "app/src/old.c", "app/inc/old.h", "app/active.c", "app/active.h"):
        save(tmp_path / folder / name, "")
    keil(tmp_path / folder / "project/Board.uvprojx", groups=(
        group("drv/modbus.c", "app/active.c") + group("app/src/old.c", "app/active.c", disabled=True)
    ))
    plan, messages = preview(tmp_path)
    assert plan[folder + "/"]["kind"] == "review"
    for file in ("app/src/modbus.c", "app/inc/ModBus.h", "app/src/old.c", "app/inc/old.h"):
        item = plan[folder + "/" + file]
        assert item["kind"] == "preserve" and "destination" not in item
    assert "停用" in plan[folder + "/app/src/old.c"]["reason"]
    assert any("2 个自研源文件" in issue for issue in messages)
    for ext in ("c", "h"):
        assert plan[folder + "/drv/modbus." + ext]["kind"] == "move"
        assert plan[folder + "/app/active." + ext]["kind"] == "review"


def test_other_native_target_does_not_activate_an_unbound_pair(tmp_path):
    save(tmp_path / "Board.ambaiproj", manifest(APP))
    for name in ("App/user/extra.c", "App/user/extra.h"):
        save(tmp_path / name, "")
    native = keil(tmp_path / APP["project"])
    hidden = "<Target><TargetName>Legacy</TargetName><TargetOption><TargetCommonOption/></TargetOption>"
    hidden += f"<Groups>{group('user/extra.c')}</Groups></Target>"
    save(native, native.read_text(encoding="utf8").replace("</Targets>", hidden + "</Targets>"))
    plan, messages = preview(tmp_path)
    assert any("Legacy" in issue for issue in messages)
    assert plan["App/user/extra.c"]["kind"] == plan["App/user/extra.h"]["kind"] == "preserve"


def test_cross_firmware_conflict_extends_to_paired_header(tmp_path):
    for name in ("Iap/user/update.c", "Iap/user/update.h"):
        save(tmp_path / name, "")
    keil(tmp_path / APP["project"], groups=group("../Iap/user/update.c"))
    keil(tmp_path / IAP["project"], groups=group("user/update.c"))
    plan, messages = preview(tmp_path)
    assert plan["Iap/user/update.c"]["kind"] == plan["Iap/user/update.h"]["kind"] == "review"
    assert any("APP 引用了 IAP" in issue for issue in messages)


def test_collision_covers_case_folding_existing_files_documents_and_scripts(tmp_path):
    for name in ("App/app/src/alpha.c", "App/app/ALPHA.c", "App/app/inc/alpha.h",
                 "App/user/src/beta.c", "App/user/Beta.c", "App/user/main.c",
                 "Doc文档/record.pdf", "DOCS/notes.md", ".ambai/build/app/write.ps1", ".ambai/scripts/App/WRITE.ps1"):
        save(tmp_path / name, name)
    keil(tmp_path / APP["project"], groups=group("app/src/alpha.c", "app/ALPHA.c", "user/src/beta.c", "user/main.c"))
    plan, messages = preview(tmp_path)
    for file in ("App/app/src/alpha.c", "App/app/ALPHA.c", "App/app/inc/alpha.h", "App/user/src/beta.c",
                 "Doc文档/", ".ambai/build/app/write.ps1"):
        assert plan[file]["kind"] == "review"
    assert plan["App/user/Beta.c"]["kind"] == "preserve"
    assert plan["App/user/main.c"]["kind"] == "move"  # 唯一路径仅规范大小写。
    assert sum("候选路径冲突" in issue for issue in messages) == 5


def test_root_cmake_role_requires_real_source_reference(tmp_path):
    gcc(tmp_path / "CMakePresets.json", ("app",))
    save(tmp_path / "CMakeLists.txt", "add_executable(same Product-APP/app/src/main.c)")
    save(tmp_path / "Product-APP/app/src/main.c", "")
    save(tmp_path / "Unrelated-APP/app/src/main.c", "")
    plan, _ = preview(tmp_path)
    assert plan["Product-APP/app/src/main.c"]["destination"] == "App/user/Main.c"
    assert not any(file.startswith("Unrelated-APP") for file in plan)


def dual_product(root):
    save(root / "AMB500.ambaiproj", manifest(APP, IAP))
    for row, number in ((APP, "0x0065"), (IAP, "0x8066")):
        keil(root / row["project"])
        save(root / row["role"].capitalize() / "user/Version.h",
             "#define SOFTWARE_CODE 4660\n#define SOFTWARE_VERSION " + number + "\n")
    return root


def test_keil_include_paths_are_relative_to_project_and_never_fixed_in_place(tmp_path):
    root = dual_product(tmp_path / "3_AMB500_510_2S-4S")
    native = root / IAP["project"]
    raw = r'..\user;..\DRV\inc;..\DRV\inc;..\..\..\outside;$(SDK)\headers'
    options = "<TargetArmAds><Cads><VariousControls><IncludePath>" + raw
    options += "</IncludePath></VariousControls></Cads></TargetArmAds>"
    save(native, native.read_text(encoding="utf8").replace("</TargetOption>", options + "</TargetOption>"))
    (tmp_path / "outside").mkdir()
    _, messages = preview(root)
    assert [m for m in messages if "未找到包含目录" in m] == [r"未找到包含目录 ..\DRV\inc"]
    assert any("无法在工程内部" in m and "outside" in m for m in messages)
    assert any("动态包含目录" in m and "$(SDK)" in m for m in messages)


def test_primary_identity_uses_app_series_and_never_infers_short_project_number(tmp_path):
    valid = dual_product(tmp_path / "4660_AMB500_AT32F423RCT7_234S_V1xx")
    short = dual_product(tmp_path / "3_AMB500_510_2S-4S")
    for folder in (valid, short):
        _, messages = preview(folder)
        assert not any("目录编号" in m or "目录版本系列" in m or "清单不同" in m for m in messages)
    _, messages = preview(dual_product(tmp_path / "4786_AMB510_AT32F423RCT7_234S_T1xx"))
    for expected in ("目录编号 4786 与源码编号 4660", "APP V101 与目录版本系列 T1xx", "清单不同"):
        assert any(expected in m for m in messages)


def test_latest_release_pair_not_confused_with_current_development_version(tmp_path):
    root = dual_product(tmp_path / "4660_AMB500_AT32F423RCT7_234S_V1xx")
    release = root / "Release"
    stem = "4660_AMB500_AT32F423RCT7_234S_V100_APP"
    save(release / (stem + ".hex"), "only checking names")
    assert any("未形成唯一" in m for m in preview(root)[1])
    binary = save(release / (stem + ".bin"), "")
    assert any("未形成唯一" in m for m in preview(root)[1])
    save(binary, "binary")
    findings = [f for f in inspect_standard({"entry": root})["findings"] if f["category"] == "delivery"]
    assert len(findings) == 1 and findings[0]["level"] == "info" and "另行验证" in findings[0]["action"]
    assert stem in findings[0]["message"]
    for file in list(release.iterdir()):
        file.rename(file.with_name(file.name.replace("_APP", "_MERGE")))
    assert any("不符合 _APP" in m for m in preview(root)[1])
    (release / "V100").mkdir()
    assert any("未形成唯一" in m for m in preview(root)[1])
