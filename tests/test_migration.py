"""基础迁移只对隔离树写出新副本，保留调试、参编和历史资料边界。"""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
import migration
import project


def plan(tmp_path):
    root = tmp_path / "isolated"
    old = "Iap工程/project/Core.uvprojx"
    options = "Iap工程/project/Core.uvoptx"
    text = r"""<Project><Targets><Target><TargetName>Core</TargetName>
<pCCUsed>5060960::V5.06 update 7 (build 960)::.\ARMCC</pCCUsed>
<TargetOption><TargetCommonOption><Device>AT32F423RCT7</Device>
<OutputDirectory>..\output\</OutputDirectory><ListingPath>..\listings\</ListingPath>
</TargetCommonOption><TargetArmAds><Cads><VariousControls>
<IncludePath>..\APP\inc;..\DRV\inc</IncludePath>
</VariousControls></Cads></TargetArmAds></TargetOption>
<Groups><Group><GroupName>APP</GroupName><Files>
<File><FileName>main.c</FileName><FileType>1</FileType><FilePath>..\APP\src\main.c</FilePath></File>
<File><FileName>wdt.c</FileName><FileType>1</FileType><FilePath>..\APP\src\wdt.c</FilePath><FileOption><CommonProperty><IncludeInBuild>0</IncludeInBuild></CommonProperty></FileOption></File>
</Files></Group></Groups></Target></Targets></Project>"""
    # 旧调试索引漏掉 wdt.c，不能为修复索引而在原生工程中改变其启用状态。
    opt = r"""<ProjectOpt><Target><TargetName>Core</TargetName></Target>
<Group><GroupName>APP</GroupName><RteFlg>0</RteFlg>
<File><GroupNumber>1</GroupNumber><FileNumber>1</FileNumber><FileType>1</FileType>
<PathWithFileName>..\app\src\main.c</PathWithFileName><FilenameWithoutPath>main.c</FilenameWithoutPath></File>
</Group></ProjectOpt>"""
    uid = "b227358d-3d0f-4044-9208-4d4d403572e1"
    data = {
        ".ambai/project-identity.json": json.dumps({"project_id": uid}).encode(),
        old: text.replace("\n", "\r\n").encode("utf-8-sig"),
        options: opt.encode(),
        "Iap工程/app/src/main.c": '// 入口\r\n#include "board.h"\r\n'.encode("gbk"),
        "Iap工程/app/src/wdt.c": b"static int wdt;\r\n",
        "Iap工程/app/inc/board.h": b"#define A 1\r\n",
        "Doc文档/previous.bin": b"\x00\xff",
    }
    paths = {}
    for src, raw in data.items():
        (root / src).parent.mkdir(parents=True, exist_ok=True)
        (root / src).write_bytes(raw)
        paths[src] = src.replace("Iap工程/", "Iap/").replace("app/src/", "user/").replace("app/inc/", "user/").replace("Doc文档/", "Docs/")
    return dict(root=str(root), destination=str(tmp_path / "new"), uid=uid, paths=paths,
                inputs={k: hashlib.sha256(v).hexdigest() for k, v in data.items()},
                options=dict(name="Core", model="AMB", description="UART", chip="AT32F423RCT7"))


def test_isolated_cli_preview(tmp_path):
    spec = plan(tmp_path)
    config = tmp_path / "迁移计划.json"
    config.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf8")
    cli = [sys.executable, "-I", "-B", "-X", "utf8", migration.__file__, str(config)]
    result = subprocess.run(cli, cwd=tmp_path, capture_output=True, check=True, encoding="utf8")
    assert json.loads(result.stdout) == migration.migrate(spec)
    assert not Path(spec["destination"]).exists()


def test_migrate_order_debug_and_reference_preservation(tmp_path):
    spec = plan(tmp_path)
    preview = migration.migrate(spec)
    dst = Path(spec["destination"])
    assert not dst.exists()
    result = migration.migrate(spec, confirm=preview["digest"])
    p = project.inspect(result)
    assert len(p["targets"]) == 1 and p["uid"] == spec["uid"] and not p["issues"]
    target = p["targets"][0]
    assert target["groups"][0]["excludedFiles"] == ["Iap/user/wdt.c"]
    assert target["includes"] == [r"..\user"]
    assert target["binaryDir"] == ".ambai/build/iap/keil/output"
    assert b"<FileNumber>2</FileNumber>" in (dst / "Iap/project/Core.uvoptx").read_bytes()
    xml = (dst / "Iap/project/Core.uvprojx").read_bytes()
    assert xml.startswith(b"\xef\xbb\xbf") and not xml.replace(b"\r\n", b"").count(b"\n")
    for src, target in spec["paths"].items():
        assert hashlib.sha256((Path(spec["root"]) / src).read_bytes()).hexdigest() == spec["inputs"][src]
        if src not in preview["adapted"]:
            assert (dst / target).read_bytes() == (Path(spec["root"]) / src).read_bytes()


@pytest.mark.parametrize("case", ["outside", "collision", "copy", "changed", "original", "backup", "missing"])
def test_refuse_unsafe_or_unreviewed_layout(tmp_path, case):
    spec = plan(tmp_path)
    digest = migration.migrate(spec)["digest"]
    if case == "outside":
        spec["paths"]["Doc文档/previous.bin"] = "../previous.bin"
    elif case == "collision":
        spec["paths"]["Doc文档/previous.bin"] = "iap/USER/main.c"
    elif case == "copy":
        spec["paths"]["Iap工程/app/src/main.c"] = "App/user/main.c"
    elif case == "changed":
        (Path(spec["root"]) / "Iap工程/app/src/main.c").write_bytes(b"updated")
    elif case == "original":
        (tmp_path / "old/.svn").mkdir(parents=True)
        spec["destination"] = str(tmp_path / "old/new")
    elif case == "backup":
        (tmp_path / "protected").mkdir()
        spec["protected"] = [str(tmp_path / "protected")]
        spec["destination"] = str(tmp_path / "protected/new")
    else:
        spec["paths"].pop("Doc文档/previous.bin")
    with pytest.raises(ValueError):
        migration.migrate(spec)
    with pytest.raises(ValueError):
        migration.migrate(spec, confirm=digest)
    assert not Path(spec["destination"]).exists() and not (tmp_path / "previous.bin").exists()

