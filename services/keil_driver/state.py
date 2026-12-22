"""Keil 驱动状态机：disconnected/ready/building/flashing/entering/debugging/exiting/error。"""

from __future__ import annotations

from typing import Any

from .contract import action
from .errors import VALID_STATES, VALID_SUBSTATES, DriverError

# 可执行的变更命令 -> 允许的源状态。
COMMAND_SOURCES: dict[str, set[str]] = {
    "connect": {"disconnected", "error"},
    "build": {"ready", "disconnected"},
    "flash": {"ready", "disconnected"},
    "enterDebug": {"ready"},
    "exitDebug": {"debugging"},
    "run": {"debugging"},
    "pause": {"debugging"},
    "reset": {"debugging"},
    "step": {"debugging"},
    "cancel": {"building", "flashing", "entering"},
    "fail": {"ready", "building", "flashing", "entering", "debugging", "exiting", "error"},
    "reset_connection": {"error", "disconnected", "ready"},
    "disconnect": set(VALID_STATES),
}

# 异步/内部事件（不由外部请求直接触发）。
EVENT_SOURCES: dict[str, set[str]] = {
    "finish": {"building", "flashing"},
    "debug_ready": {"entering"},
    "exited": {"exiting"},
}

# 只读命令各状态可用性。
READ_COMMANDS: dict[str, set[str]] = {
    "status": set(VALID_STATES),
    "readBuildLog": set(VALID_STATES),
    "projectTree": {"disconnected", "ready", "error"},
    "listBreakpoints": {"debugging"},
    "readVariable": {"debugging"},
    "readRegisters": {"debugging"},
    "readMemory": {"debugging"},
}


class KeilStateMachine:
    def __init__(self) -> None:
        self.state = "disconnected"
        self.substate: str | None = None
        self.detail: dict[str, Any] = {}
        self._after_uv4 = "disconnected"

    def snapshot(self) -> dict[str, Any]:
        return {"state": self.state, "substate": self.substate, "detail": dict(self.detail)}

    def _reject(self, command: str, risk: str = "read_only") -> DriverError:
        allowed = self.allowed_commands()
        return DriverError(
            "STATE_CONFLICT",
            f"当前状态 {self.state}{'/' + self.substate if self.substate else ''} 不允许执行 {command}",
            risk=risk,
            next_actions=[action("check_status", "先查询当前 Keil 状态", tool="keil_status")],
            data={"state": self.state, "substate": self.substate, "allowed": allowed},
        )

    def allowed_commands(self) -> list[str]:
        result = [cmd for cmd, sources in COMMAND_SOURCES.items() if self.state in sources]
        result.extend(cmd for cmd, sources in EVENT_SOURCES.items() if self.state in sources)
        if self.state == "debugging":
            if self.substate == "running":
                result = [c for c in result if c != "run"]
            if self.substate == "paused":
                result = [c for c in result if c != "pause"]
        return sorted(set(result))

    def can(self, command: str) -> bool:
        if command in READ_COMMANDS:
            return self.state in READ_COMMANDS[command]
        return self.state in COMMAND_SOURCES.get(command, EVENT_SOURCES.get(command, set()))

    def require_read(self, command: str, risk: str = "read_only") -> None:
        if command not in READ_COMMANDS:
            raise ValueError(f"{command} 不是只读命令")
        if self.state not in READ_COMMANDS[command]:
            raise self._reject(command, risk=risk)
        if self.state == "debugging" and self.substate != "paused":
            raise self._reject(command, risk=risk)

    def transition(
        self,
        command: str,
        *,
        substate: str | None = None,
        detail: dict[str, Any] | None = None,
        risk: str = "read_only",
    ) -> dict[str, Any]:
        if command in EVENT_SOURCES:
            if self.state not in EVENT_SOURCES[command]:
                raise self._reject(command, risk=risk)
        elif command not in COMMAND_SOURCES:
            raise DriverError(
                "INVALID_PARAM",
                f"未知状态命令: {command}",
                risk=risk,
                next_actions=[action("check_status", "查询当前 Keil 状态", tool="keil_status")],
            )
        elif self.state not in COMMAND_SOURCES[command]:
            raise self._reject(command, risk=risk)

        if command == "connect":
            self.state, self.substate = "ready", None
        elif command in ("build", "flash"):
            self._after_uv4 = self.state
            self.state, self.substate = ("building" if command == "build" else "flashing"), None
        elif command == "enterDebug":
            self.state, self.substate = "entering", None
        elif command == "exitDebug":
            self.state, self.substate = "exiting", None
        elif command == "debug_ready":
            sub = substate or "paused"
            if sub not in VALID_SUBSTATES:
                raise ValueError(f"非法子状态: {sub!r}")
            self.state, self.substate = "debugging", sub
        elif command == "run":
            if self.substate != "paused":
                raise self._reject(command, risk=risk)
            self.substate = "running"
        elif command == "pause":
            if self.substate != "running":
                raise self._reject(command, risk=risk)
            self.substate = "paused"
        elif command in {"reset", "step"}:
            if self.substate != "paused":
                raise self._reject(command, risk=risk)
            self.substate = "paused"
        elif command == "finish":
            self.state, self.substate = self._after_uv4, None
        elif command == "exited":
            self.state, self.substate = "ready", None
        elif command == "cancel":
            self.state, self.substate = "ready", None
        elif command == "fail":
            self.state, self.substate = "error", None
        elif command == "reset_connection":
            self.state, self.substate = "disconnected", None
        elif command == "disconnect":
            self.state, self.substate = "disconnected", None
        if detail is not None:
            self.detail = dict(detail)
        else:
            self.detail = {}
        return self.snapshot()


def state_of_error(exc: DriverError) -> str:
    return exc.state if exc.state in VALID_STATES else "error"
