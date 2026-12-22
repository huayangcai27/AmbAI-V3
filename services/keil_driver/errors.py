"""Keil 驱动错误码、风险等级、状态枚举与异常类型。"""

from __future__ import annotations

from typing import Any

ERROR_CODES: tuple[str, ...] = (
    "KEIL_NOT_RUNNING",
    "UVSOCK_DISABLED",
    "PORT_CLOSED",
    "UVSOCK_TIMEOUT",
    "KEIL_LOST",
    "KEIL_MULTI_INSTANCE",
    "STATE_CONFLICT",
    "INVALID_PARAM",
    "BP_PARSE_OR_REJECTED",
    "BP_NOT_FOUND",
    "PARSE_FAILED",
    "UV4_TIMEOUT",
    "UV4_BUILD_FAILED",
    "UV4_FLASH_FAILED",
    "DRIVER_UNAVAILABLE",
    "DRIVER_PROTOCOL_MISMATCH",
    "CANCELLED",
    "PERMISSION_ASK_NEEDED",
    "PERMISSION_DENIED",
    "TOOL_NOT_LOADED",
    "CHECKPOINT_FAILED",
    "CHECKPOINT_CONFLICT",
    "INTERNAL_ERROR",
)

# 这些错误属于可恢复失败：封套要求至少给出一个 next_actions。
RECOVERABLE_ERRORS: frozenset[str] = frozenset(
    {
        "KEIL_NOT_RUNNING",
        "UVSOCK_DISABLED",
        "PORT_CLOSED",
        "UVSOCK_TIMEOUT",
        "KEIL_LOST",
        "KEIL_MULTI_INSTANCE",
        "BP_PARSE_OR_REJECTED",
        "BP_NOT_FOUND",
        "UV4_TIMEOUT",
        "CHECKPOINT_CONFLICT",
        "DRIVER_UNAVAILABLE",
        "DRIVER_PROTOCOL_MISMATCH",
        "PERMISSION_ASK_NEEDED",
    }
)

RISK_LEVELS: tuple[str, ...] = (
    "read_only",
    "project_write",
    "project_admin",
    "debug_control",
    "hardware_write",
    "release",
)

VALID_STATES: tuple[str, ...] = (
    "disconnected",
    "ready",
    "building",
    "flashing",
    "entering",
    "debugging",
    "exiting",
    "error",
)

VALID_SUBSTATES: tuple[str, ...] = ("running", "paused")


class DriverError(Exception):
    """驱动内部可预期错误；由 main.py 用 contract.fail 转成统一封套。"""

    def __init__(
        self,
        error_code: str,
        message: str,
        *,
        risk: str = "read_only",
        next_actions: list[dict[str, Any]] | None = None,
        diagnostics: dict[str, Any] | None = None,
        data: Any = None,
        state: str = "error",
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.risk = risk
        self.next_actions = next_actions or []
        self.diagnostics = diagnostics
        self.data = data
        self.state = state
