"""阶段 1 测试：uvprojx 只读解析（UTF-8/GBK、目标/分组/读取不写回）。"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE / "services"))

from keil_driver import uvprojx  # noqa: E402
from keil_driver.errors import DriverError  # noqa: E402

SAMPLE = """<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<Project xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Targets>
    <Target>
      <TargetName>APP</TargetName>
      <ToolsetName>ARM-ADS</ToolsetName>
      <TargetOption>
        <TargetCommonOption>
          <Device>AT32F423CCT7</Device>
          <Cpu>IRAM(0x20000000,0x00024000) IROM(0x08000000,0x00040000) CPUTYPE("Cortex-M4")</Cpu>
          <OutputName>app</OutputName>
          <OutputDirectory>.\\Objects\\</OutputDirectory>
          <ListingPath>.\\Listings\\</ListingPath>
        </TargetCommonOption>
        <TargetArmAds>
          <Cads>
            <Optim>1</Optim>
            <VariousControls>
              <pCCUsed>ARMCC V5.06 update 7 (build 960)</pCCUsed>
            </VariousControls>
          </Cads>
          <ArmAdsMisc>
            <uAC6>0</uAC6>
            <useUlib>1</useUlib>
          </ArmAdsMisc>
          <LDads>
            <ScatterFile>.\\app.sct</ScatterFile>
          </LDads>
        </TargetArmAds>
        <Debug>
          <UpdateFlashBeforeDebugging>1</UpdateFlashBeforeDebugging>
        </Debug>
      </TargetOption>
    </Target>
    <Target>
      <TargetName>GCC_Demo</TargetName>
      <ToolsetName>GCC</ToolsetName>
      <TargetOption>
        <TargetCommonOption>
          <Device>AT32F423CCT7</Device>
          <OutputName>demo</OutputName>
        </TargetCommonOption>
      </TargetOption>
    </Target>
  </Targets>
  <Groups>
    <Group>
      <GroupName>Source</GroupName>
      <Files>
        <File><FileName>main.c</FileName><FilePath>.\\Src\\main.c</FilePath><FileType>1</FileType></File>
        <File><FileName>uart.c</FileName><FilePath>.\\Src\\uart.c</FilePath><FileType>1</FileType></File>
      </Files>
    </Group>
  </Groups>
</Project>
"""


def test_per_target_groups_and_missing_target(tmp_path):
    file = tmp_path / "multi.uvprojx"
    nodes = "".join(
        f"<Target><TargetName>{name}</TargetName><Groups><Group><GroupName>{name}</GroupName>"
        f"<Files><File><FileName>{name}.c</FileName></File></Files></Group></Groups></Target>"
        for name in ["APP", "IAP"]
    )
    file.write_text(f"<Project><Targets>{nodes}</Targets></Project>", encoding="utf-8")
    for name in ("APP", "IAP"):
        groups = uvprojx.read_project(str(file), name)["groups"]
        assert len(groups) == 1 and groups[0]["files"][0]["name"] == name + ".c"
    with pytest.raises(DriverError):
        uvprojx.read_project(str(file), "missing")


def test_read_project_utf8_and_gbk(tmp_path):
    utf8_file = tmp_path / "Demo.uvprojx"
    utf8_file.write_text(SAMPLE, encoding="utf-8")
    before = utf8_file.read_bytes()
    project = uvprojx.read_project(str(utf8_file))
    assert project["readOnly"] is True
    assert project["encoding"] == "UTF-8"
    assert [t["name"] for t in project["targets"]] == ["APP", "GCC_Demo"]
    app = project["targets"][0]
    assert app["toolset"] == "AC5"
    assert app["device"] == "AT32F423CCT7"
    assert app["outputName"] == "app"
    assert app["flash"]["updateBeforeDebugging"] == 1
    assert app["writeFields"]["microlib"] is True
    assert project["targets"][1]["toolset"] == "GCC"
    assert [g["name"] for g in project["groups"]] == ["Source"]
    assert [f["name"] for f in project["groups"][0]["files"]] == ["main.c", "uart.c"]
    assert utf8_file.read_bytes() == before

    # GBK 样本必须含非 ASCII 字符，否则字节流同时是合法 UTF-8，无法区分解码分支。
    gbk_sample = SAMPLE.replace("<GroupName>Source</GroupName>", "<GroupName>源码</GroupName>")
    gbk_file = tmp_path / "中文工程.uvprojx"
    gbk_file.write_bytes(gbk_sample.encode("gbk"))
    gbk = uvprojx.read_project(str(gbk_file))
    assert gbk["encoding"] == "GBK"
    assert gbk["targets"][0]["device"] == "AT32F423CCT7"
    assert gbk["groups"][0]["name"] == "源码"


def test_bom_and_targets(tmp_path):
    file = tmp_path / "Bom.uvprojx"
    file.write_bytes(b"\xef\xbb\xbf" + SAMPLE.encode("utf-8"))
    targets = uvprojx.list_targets(str(file))
    assert targets[0]["encoding"] == "UTF-8 BOM"
    assert len(targets) == 2


def test_rejects_bad_input(tmp_path):
    with pytest.raises(DriverError) as wrong_suffix:
        uvprojx.read_project(str(tmp_path / "Demo.c"))
    assert wrong_suffix.value.error_code == "INVALID_PARAM"

    missing = tmp_path / "missing.uvprojx"
    with pytest.raises(DriverError) as missing_err:
        uvprojx.read_project(str(missing))
    assert missing_err.value.error_code == "INVALID_PARAM"

    broken = tmp_path / "broken.uvprojx"
    broken.write_text("<Project><Targets>", encoding="utf-8")
    with pytest.raises(DriverError) as parse_err:
        uvprojx.read_project(str(broken))
    assert parse_err.value.error_code == "PARSE_FAILED"
    assert parse_err.value.next_actions
