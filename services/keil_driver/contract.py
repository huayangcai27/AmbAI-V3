"""统一返回封套：ok / error_code / message / next_actions / risk / state / data / diagnostics。

所有 sidecar 方法只允许通过 ok()/fail() 构造返回，保证模型侧与 UI 只解析一种结构。
"""

from __future__ import annotations

import json
from typing import Any

from .errors import (
    ERROR_CODES,
    RECOVERABLE_ERRORS,
    RISK_LEVELS,
    VALID_STATES,
    DriverError,
)


def action(
    code: str,
    label: str,
    *,
    tool: str | None = None,
    args: dict[str, Any] | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {"code": code, "label": label, "tool": tool}
    if args is not None:
        item["args"] = args
    return item


def _clean_json(value: Any) -> Any:
    """拒绝 NaN/Infinity 等非标准 JSON 值，避免跨进程解析失败。"""
    json.dumps(value, ensure_ascii=False, allow_nan=False)
    return value


def _validate_next_actions(next_actions: Any) -> list[dict[str, Any]]:
    if not isinstance(next_actions, list):
        raise ValueError("next_actions 必须是数组")
    cleaned: list[dict[str, Any]] = []
    for item in next_actions:
        if not isinstance(item, dict):
            raise ValueError("next_actions 项必须是对象")
        if set(item) - {"code", "label", "tool", "args"}:
            raise ValueError("next_actions 含未知字段")
        code = item.get("code")
        label = item.get("label")
        tool = item.get("tool")
        if not isinstance(code, str) or not code:
            raise ValueError("next_actions.code 必须是非空字符串")
        if not isinstance(label, str) or not label:
            raise ValueError("next_actions.label 必须是非空字符串")
        if tool is not None and not isinstance(tool, str):
            raise ValueError("next_actions.tool 必须是字符串或 null")
        if "args" in item and not isinstance(item["args"], dict):
            raise ValueError("next_actions.args 必须是对象")
        cleaned.append(dict(item))
    return cleaned


def _validate_common(risk: str, state: str) -> None:
    if risk not in RISK_LEVELS:
        raise ValueError(f"未知 risk 等级: {risk!r}")
    if state not in VALID_STATES:
        raise ValueError(f"未知 state: {state!r}")


def ok(
    data: Any = None,
    *,
    risk: str,
    state: str,
    message: str = "",
    next_actions: list[dict[str, Any]] | None = None,
    diagnostics: dict[str, Any] | None = None,
) -> dict[str, Any]:
    _validate_common(risk, state)
    if not isinstance(message, str):
        raise ValueError("message 必须是字符串")
    result = {
        "ok": True,
        "error_code": None,
        "message": message,
        "next_actions": _validate_next_actions(next_actions or []),
        "risk": risk,
        "state": state,
        "data": data if data is not None else {},
        "diagnostics": diagnostics,
    }
    return _clean_json(result)


def fail(
    error_code: str,
    message: str,
    *,
    risk: str,
    state: str,
    next_actions: list[dict[str, Any]] | None = None,
    data: Any = None,
    diagnostics: dict[str, Any] | None = None,
) -> dict[str, Any]:
    _validate_common(risk, state)
    if error_code not in ERROR_CODES:
        raise ValueError(f"未定义的 error_code: {error_code!r}")
    if not isinstance(message, str) or not message:
        message = error_code
    actions = _validate_next_actions(next_actions or [])
    if error_code in RECOVERABLE_ERRORS and not actions:
        raise ValueError(f"{error_code} 属于可恢复错误，next_actions 不能为空")
    result = {
        "ok": False,
        "error_code": error_code,
        "message": message,
        "next_actions": actions,
        "risk": risk,
        "state": state,
        "data": data if data is not None else {},
        "diagnostics": diagnostics,
    }
    return _clean_json(result)


def from_error(err: DriverError, *, fallback_state: str | None = None) -> dict[str, Any]:
    state = err.state if err.state in VALID_STATES else (fallback_state or "error")
    return fail(
        err.error_code,
        err.message,
        risk=err.risk,
        state=state,
        next_actions=err.next_actions,
        data=err.data,
        diagnostics=err.diagnostics,
    )


def validate_envelope(result: dict[str, Any]) -> dict[str, Any]:
    """测试与边界校验：检查封套字段与类型，返回原对象。"""
    required = {"ok", "error_code", "message", "next_actions", "risk", "state", "data", "diagnostics"}
    missing = required - set(result)
    if missing:
        raise ValueError(f"封套缺字段: {sorted(missing)}")
    if set(result) - required:
        raise ValueError(f"封套含未知字段: {sorted(set(result) - required)}")
    if result["ok"] is True:
        if result["error_code"] is not None:
            raise ValueError("ok=true 时 error_code 必须为 null")
    elif result["ok"] is False:
        if result["error_code"] not in ERROR_CODES:
            raise ValueError("ok=false 时 error_code 必须属于枚举")
        if not isinstance(result["message"], str) or not result["message"]:
            raise ValueError("ok=false 时 message 不能为空")
        actions = _validate_next_actions(result["next_actions"])
        if result["error_code"] in RECOVERABLE_ERRORS and not actions:
            raise ValueError("可恢复错误缺少 next_actions")
    else:
        raise ValueError("ok 必须是布尔值")
    _validate_common(result["risk"], result["state"])
    _clean_json(result)
    return result
