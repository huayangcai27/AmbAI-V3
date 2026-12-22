"""阶段 1 契约测试：schema.json、errors.py、contract.py 一致性与封套规则。"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE / "services"))

from keil_driver import builder, contract  # noqa: E402
from keil_driver.errors import (  # noqa: E402
    ERROR_CODES,
    RECOVERABLE_ERRORS,
    RISK_LEVELS,
    VALID_STATES,
    DriverError,
)
from keil_driver.state import KeilStateMachine  # noqa: E402


def schema():
    return json.loads((BASE / "services/keil_driver/schema.json").read_text(encoding="utf-8"))


def test_schema_matches_python_enums():
    data = schema()
    assert data["protocol"] == 1
    assert data["errorCodes"] == list(ERROR_CODES)
    assert data["riskLevels"] == list(RISK_LEVELS)
    assert data["states"] == list(VALID_STATES)
    assert len(data["groups"]) == 7


def test_tools_have_group_risk_action_and_no_write_memory():
    data = schema()
    names = {tool["name"] for tool in data["tools"]}
    assert len(names) == len(data["tools"]) == 16
    for tool in data["tools"]:
        assert tool["group"] in data["groups"]
        assert tool["risk"] in RISK_LEVELS
        assert tool["action"]
        assert tool["description"]
        assert tool["method"] in {method["name"] for method in data["methods"]}
    assert not any("write" in name.replace("read", "") for name in names)
    assert not any(name in {"keil_exec", "keil_command", "keil_write_memory"} for name in names)
    method_names = {method["name"] for method in data["methods"]}
    assert not any(name.lower() in {"writememory", "writeregister", "execcommand"} for name in method_names)
    assert "execCommand" not in method_names


def test_ok_envelope_fields_and_json_safety():
    result = contract.ok({"value": 1}, risk="read_only", state="ready")
    contract.validate_envelope(result)
    assert result["ok"] is True and result["error_code"] is None
    assert result["next_actions"] == []
    assert result["diagnostics"] is None
    with pytest.raises(ValueError):
        contract.ok({"bad": float("nan")}, risk="read_only", state="ready")
    with pytest.raises(ValueError):
        contract.ok({}, risk="not-a-risk", state="ready")


def test_fail_envelope_requires_actions_for_recoverable_errors():
    with pytest.raises(ValueError):
        contract.fail("KEIL_NOT_RUNNING", "no keil", risk="read_only", state="disconnected")
    item = contract.action("enable_uvsock", "开启 UVSOCK")
    result = contract.fail(
        "KEIL_NOT_RUNNING",
        "no keil",
        risk="read_only",
        state="disconnected",
        next_actions=[item],
        diagnostics={"portListening": False},
    )
    contract.validate_envelope(result)
    assert result["ok"] is False and result["error_code"] == "KEIL_NOT_RUNNING"

    # 不可恢复错误允许空 next_actions。
    invalid = contract.fail("INVALID_PARAM", "bad", risk="read_only", state="ready")
    contract.validate_envelope(invalid)
    assert invalid["next_actions"] == []

    with pytest.raises(ValueError):
        contract.fail("NOT_A_CODE", "bad", risk="read_only", state="ready")
    with pytest.raises(ValueError):
        contract.fail("KEIL_LOST", "lost", risk="read_only", state="disconnected", next_actions=[{"code": "", "label": "x"}])
    with pytest.raises(ValueError):
        contract.fail("KEIL_LOST", "lost", risk="read_only", state="disconnected", next_actions=[{"code": "x", "label": "y", "extra": 1}])


def test_from_error_preserves_diagnostics_and_state():
    err = DriverError(
        "UVSOCK_TIMEOUT",
        "timeout",
        risk="debug_control",
        next_actions=[contract.action("reset_connection", "复位连接")],
        diagnostics={"console": ["x"]},
        state="error",
    )
    result = contract.from_error(err)
    contract.validate_envelope(result)
    assert result["risk"] == "debug_control"
    assert result["state"] == "error"
    assert result["diagnostics"] == {"console": ["x"]}


def test_recoverable_set_is_subset_of_error_codes():
    assert RECOVERABLE_ERRORS.issubset(set(ERROR_CODES))


def test_builder_helpers_and_uv4_outcome():
    for text in ("*** Error: Flash Download failed", "Verify Failed", "Failed to program", "校验失败"):
        assert builder.uv4_outcome("flash", {"exitCode": 0, "logTail": text}) == (False, "UV4_FLASH_FAILED")
    assert builder.uv4_outcome("flash", {"exitCode": 0, "logTail": "Programming Done. Verify OK."}) == (True, None)
    assert builder.uv4_outcome("build", {"exitCode": 0, "timedOut": False}) == (True, None)
    assert builder.uv4_outcome("build", {"exitCode": 1, "timedOut": False}) == (True, None)
    assert builder.uv4_outcome("build", {"exitCode": 2, "timedOut": False}) == (False, "UV4_BUILD_FAILED")
    assert builder.uv4_outcome("flash", {"exitCode": 3, "timedOut": False}) == (False, "UV4_FLASH_FAILED")
    assert builder.uv4_outcome("flash", {"exitCode": -1, "timedOut": True}) == (False, "UV4_TIMEOUT")
    log = "main.c(12): error:  #20: identifier \"x\" is undefined\nmain.c(13): warning:  #177-D: variable \"y\" was declared but never referenced\n"
    rows = builder.parse_diagnostics(log)
    assert rows[0]["severity"] == "error" and rows[0]["line"] == 12
    assert rows[1]["severity"] == "warning"
    assert "PYTHONHOME" not in builder.sanitized_env("/tmp/py")
    assert builder.should_recover_channel(True, False) is True
    assert builder.should_recover_channel(False, False) is False


def test_builder_run_uv4_uses_expected_args_and_timeout(tmp_path, monkeypatch):
    uv4 = tmp_path / "UV4.exe"
    uv4.write_bytes(b"stub")
    project = tmp_path / "Demo.uvprojx"
    project.write_text("<Project/>", encoding="utf-8")
    captured: dict = {}

    class FakeProc:
        def __init__(self, args, **kwargs):
            captured["args"] = args
            captured["kwargs"] = kwargs

        def wait(self, timeout=None):
            log_index = captured["args"].index("-o") + 1
            Path(captured["args"][log_index]).write_bytes("main.c(1): error:  #1: boom\r\n".encode("gbk"))
            if timeout is not None and timeout < 1:
                raise __import__("subprocess").TimeoutExpired(cmd="uv4", timeout=timeout)
            return 2

        def kill(self):
            captured["killed"] = True

    monkeypatch.setattr(builder.subprocess, "Popen", FakeProc)
    result = builder.run_uv4(str(uv4), str(project), "-b", "APP", timeout=30)
    assert captured["args"][1:6] == ["-b", str(project), "-tAPP", "-j0", "-o"]
    assert result["exitCode"] == 2 and result["timedOut"] is False
    assert result["errors"] == 1 and "boom" in result["logTail"]

    result_timeout = builder.run_uv4(str(uv4), str(project), "-f", "APP", timeout=0.5)
    assert result_timeout["timedOut"] is True and result_timeout["exitCode"] == -1
    assert captured.get("killed") is True

    with pytest.raises(DriverError) as missing:
        builder.run_uv4(str(tmp_path / "missing.exe"), str(project), "-b", "APP", timeout=1)
    assert missing.value.error_code == "KEIL_NOT_RUNNING"


def test_state_machine_guards_and_transitions():
    sm = KeilStateMachine()
    assert sm.snapshot()["state"] == "disconnected"
    sm.transition("build")
    assert sm.state == "building"
    sm.transition("finish")
    assert sm.state == "disconnected"

    sm.transition("connect")
    assert sm.state == "ready"
    sm.transition("build")
    assert sm.state == "building"
    sm.transition("finish")
    assert sm.state == "ready"
    sm.transition("flash")
    assert sm.state == "flashing"
    sm.transition("finish")
    sm.transition("enterDebug")
    assert sm.state == "entering"
    sm.transition("debug_ready", substate="paused")
    assert (sm.state, sm.substate) == ("debugging", "paused")
    sm.require_read("readVariable")
    with pytest.raises(DriverError):
        sm.transition("build")
    sm.transition("run")
    assert sm.substate == "running"
    with pytest.raises(DriverError):
        sm.transition("run")
    with pytest.raises(DriverError):
        sm.require_read("readVariable")
    sm.transition("pause")
    sm.transition("step")
    sm.transition("exitDebug")
    assert sm.state == "exiting"
    sm.transition("exited")
    assert sm.state == "ready"
    sm.transition("fail")
    assert sm.state == "error"
    sm.transition("reset_connection")
    assert sm.state == "disconnected"
