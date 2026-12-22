"""Keil 驱动 sidecar 入口：stdio JSON Lines，常驻串行，统一封套返回。

运行：python -I -B -X utf8 services/keil_driver/main.py
仅允许 mdk_agent_mcp 思路下的最小命令集；不提供任意命令窗口命令/写内存/写寄存器。
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from typing import Any, Callable, Iterable, TextIO

if __package__ in (None, ""):
    # 允许 `python services/keil_driver/main.py` 直接运行。
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from keil_driver import DRIVER_VERSION, PROTOCOL_VERSION
    from keil_driver import builder, uvprojx
    from keil_driver.client import UVClient
    from keil_driver.contract import action, fail, from_error, ok
    from keil_driver.errors import DriverError
    from keil_driver.state import KeilStateMachine
else:
    from . import DRIVER_VERSION, PROTOCOL_VERSION, builder, uvprojx
    from .client import UVClient
    from .contract import action, fail, from_error, ok
    from .errors import DriverError
    from .state import KeilStateMachine

METHOD_RISK: dict[str, tuple[str, str, str]] = {
    # method -> (risk, action, state-on-success or "")
    "startup": ("read_only", "project.read", ""),
    "status": ("read_only", "project.read", ""),
    "connect": ("read_only", "project.read", "ready"),
    "projectTree": ("read_only", "project.read", ""),
    "build": ("project_write", "project.build", "ready"),
    "flash": ("hardware_write", "keil.flash", "ready"),
    "readBuildLog": ("read_only", "project.read", ""),
    "enterDebug": ("hardware_write", "keil.enter_debug", "debugging"),
    "exitDebug": ("debug_control", "keil.debug.control", "ready"),
    "run": ("debug_control", "keil.debug.control", "debugging"),
    "pause": ("debug_control", "keil.debug.control", "debugging"),
    "reset": ("debug_control", "keil.debug.control", "debugging"),
    "step": ("debug_control", "keil.debug.control", "debugging"),
    "setBreakpoint": ("debug_control", "keil.breakpoint", "debugging"),
    "clearBreakpoint": ("debug_control", "keil.breakpoint", "debugging"),
    "listBreakpoints": ("read_only", "project.read", "debugging"),
    "readVariable": ("read_only", "project.read", "debugging"),
    "readRegisters": ("read_only", "project.read", "debugging"),
    "readMemory": ("read_only", "project.read", "debugging"),
    "cancel": ("read_only", "project.read", ""),
    "shutdown": ("read_only", "project.read", ""),
}


def _parse_int(value: Any, name: str) -> int:
    if isinstance(value, bool):
        raise DriverError("INVALID_PARAM", f"{name} 必须是整数", risk="read_only")
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        try:
            return int(value.strip(), 0)
        except ValueError as exc:
            raise DriverError("INVALID_PARAM", f"{name} 不是合法整数: {value!r}", risk="read_only") from exc
    raise DriverError("INVALID_PARAM", f"{name} 必须是整数", risk="read_only")


class KeilDriver:
    def __init__(
        self,
        *,
        uv4: str | None = None,
        python_dir: str | None = None,
        client_factory: Callable[[], Any] | None = None,
    ) -> None:
        self.uv4 = uv4 or os.environ.get("AMBIA_UV4_PATH") or "UV4.exe"
        self.python_dir = python_dir or os.path.dirname(sys.executable)
        self.sm = KeilStateMachine()
        self._client_factory = client_factory or UVClient
        self.client: Any | None = None
        self.debug_binding: dict[str, str] | None = None
        self.last_build_log: str | None = None
        self._shutdown = False

    # ---- 辅助 ----

    def _client(self, params: dict[str, Any]) -> Any:
        if self.client is None:
            host = params.get("host") or "127.0.0.1"
            port = int(params.get("port") or 4823)
            try:
                self.client = self._client_factory(host=host, port=port)
            except TypeError:
                self.client = self._client_factory()
        return self.client

    def _require_paused(self, method: str, risk: str) -> None:
        if self.sm.state != "debugging" or self.sm.substate != "paused":
            raise DriverError(
                "STATE_CONFLICT",
                f"{method} 需要处于调试暂停态（当前 {self.sm.state}/{self.sm.substate or '-'}）",
                risk=risk,
                next_actions=[
                    action("check_status", "先查询当前 Keil 状态", tool="keil_status"),
                    action("enter_debug", "进入调试并停在暂停态", tool="keil_debug"),
                ],
                data=self.sm.snapshot(),
                state=self.sm.state,
            )

    def _client_failure(self, method: str, err: DriverError, risk: str) -> dict[str, Any]:
        if err.error_code in {"UVSOCK_TIMEOUT", "KEIL_LOST"} and self.sm.state not in {"disconnected"}:
            try:
                self.sm.transition("fail", detail={"lastError": err.error_code})
            except DriverError:
                pass
        elif err.state in {"debugging"} and self.sm.state == "debugging":
            pass
        return from_error(
            DriverError(
                err.error_code,
                err.message,
                risk=risk,
                next_actions=err.next_actions,
                diagnostics=err.diagnostics,
                data=err.data,
                state=self.sm.state,
            )
        )

    # ---- 分发 ----

    def dispatch(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method not in METHOD_RISK:
            return fail(
                "INVALID_PARAM",
                f"未知驱动方法: {method}",
                risk="read_only",
                state=self.sm.state,
                next_actions=[action("startup", "重新握手并查看方法清单")],
            )
        handler = getattr(self, f"_m_{method}", None)
        if handler is None:
            return fail(
                "INVALID_PARAM",
                f"方法未实现: {method}",
                risk="read_only",
                state=self.sm.state,
                next_actions=[action("startup", "查看驱动方法清单")],
            )
        try:
            if self.sm.state == "debugging" and method not in {
                "startup", "shutdown", "cancel", "connect", "projectTree", "readBuildLog", "build", "flash"
            }:
                self._refresh_debug()
            return handler(params)
        except DriverError as err:
            if err.error_code in {"KEIL_LOST", "UVSOCK_TIMEOUT", "PARSE_FAILED"} and self.sm.state == "debugging":
                self.sm.transition("fail", detail={"lastError": err.error_code})
                self.debug_binding = None
            return from_error(
                DriverError(
                    err.error_code,
                    err.message,
                    risk=METHOD_RISK[method][0],
                    next_actions=err.next_actions,
                    diagnostics=err.diagnostics,
                    data=err.data,
                    state=err.state if err.state else self.sm.state,
                )
            )

    # ---- 基础方法 ----

    def _m_startup(self, _params: dict[str, Any]) -> dict[str, Any]:
        return ok(
            {
                "protocol": PROTOCOL_VERSION,
                "driverVersion": DRIVER_VERSION,
                "methods": sorted(METHOD_RISK),
                "uvsockVersionHex": None,
                "keil": self.sm.snapshot(),
            },
            risk="read_only",
            state=self.sm.state,
        )

    def _m_status(self, _params: dict[str, Any]) -> dict[str, Any]:
        return ok(
            {
                "keil": self.sm.snapshot(),
                "allowedCommands": self.sm.allowed_commands(),
                "instances": builder.list_uvision_instances() if self.sm.state == "disconnected" else [],
                # 状态轮询不额外开关 TCP 探测连接，避免干扰尚未进入调试的 Keil。
                "channel": {"host": "127.0.0.1", "port": 4823,
                            "portListening": True if self.sm.state in {"ready", "debugging"} else None},
            },
            risk="read_only",
            state=self.sm.state,
        )

    def _m_connect(self, params: dict[str, Any]) -> dict[str, Any]:
        if self.sm.state not in ("ready", "debugging", "disconnected", "error"):
            raise self.sm._reject("connect")
        client = self._client(params)
        try:
            version = client.get_version()
            verified = {}
            if self.sm.state == "debugging":
                self._refresh_debug()
            if "project" in params or "target" in params or "connectionId" in params:
                verified = self._verify_target(params)
        except DriverError as err:
            if self.sm.state in ("ready", "debugging") and err.error_code != "STATE_CONFLICT":
                self.sm.transition("fail", detail={"lastError": err.error_code})
            return fail(
                err.error_code,
                err.message,
                risk="read_only",
                state=self.sm.state,
                next_actions=err.next_actions,
                diagnostics=err.diagnostics,
            )
        if self.sm.state in ("disconnected", "error"):
            self.sm.transition("connect")
        return ok({"uvsockVersionHex": version, "keil": self.sm.snapshot(), **verified},
                  risk="read_only", state=self.sm.state)

    def _verify_target(self, params: dict[str, Any]) -> dict[str, str]:
        project, target = params.get("project"), params.get("target")
        if not isinstance(project, str) or not os.path.isabs(project) or not isinstance(target, str) or not target:
            raise DriverError("INVALID_PARAM", "需要工程绝对路径和目标名")
        connection = self._client({}).verify_target(project, target, params.get("connectionId"))
        return {"project": project, "target": target, "connectionId": connection}

    def _refresh_debug(self) -> None:
        # 会话中的所有动作都复核绑定，禁止把旧连接上的授权用于重连后的目标。
        if not self.debug_binding:
            raise DriverError("STATE_CONFLICT", "缺少已核实的调试目标")
        try:
            self._verify_target(self.debug_binding)
            current = self._client({}).get_status()
            if current not in ("running", "paused"):
                raise DriverError("STATE_CONFLICT", "Keil 已退出调试，请重新确认目标")
            self.sm.substate = current
        except DriverError as err:
            self.sm.transition("fail", detail={"lastError": err.error_code})
            self.debug_binding = None
            raise

    def _m_projectTree(self, params: dict[str, Any]) -> dict[str, Any]:
        path = params.get("path")
        if not isinstance(path, str):
            raise DriverError("INVALID_PARAM", "projectTree 需要 path", risk="read_only")
        target = params.get("target")
        if target is not None and (not isinstance(target, str) or not target.strip()):
            raise DriverError("INVALID_PARAM", "请选择有效的工程目标", risk="read_only")
        return ok(uvprojx.read_project(path, target), risk="read_only", state=self.sm.state)

    # ---- 构建/烧录 ----

    def _run_uv4_method(self, method: str, params: dict[str, Any], kind: str) -> dict[str, Any]:
        risk, _action, _state = METHOD_RISK[method]
        project = params.get("project")
        target = params.get("target")
        if not isinstance(project, str) or not isinstance(target, str) or not target:
            raise DriverError("INVALID_PARAM", f"{method} 需要 project 与 target", risk=risk)
        timeout = float(params.get("timeout") or (600 if kind == "build" else 120))
        log_path = params.get("logPath")
        if log_path is not None and (not isinstance(log_path, str) or not log_path.strip()):
            raise DriverError("INVALID_PARAM", "logPath 必须是非空路径字符串", risk=risk)
        self.sm.transition(method, risk=risk)
        try:
            if kind == "build":
                result = builder.build_project(
                    self.uv4, project, target, action=str(params.get("action") or "build"),
                    timeout=timeout, python_dir=self.python_dir, log_path=log_path,
                )
            else:
                result = builder.flash_download(
                    self.uv4, project, target, timeout=timeout, python_dir=self.python_dir, log_path=log_path,
                )
        except (DriverError, OSError) as problem:
            err = problem if isinstance(problem, DriverError) else DriverError(
                "DRIVER_UNAVAILABLE", f"UV4 无法启动：{problem}", risk=risk,
                next_actions=[action("configure_uv4", "核对 UV4 路径和执行权限")])
            self.sm.transition("finish", detail={"lastError": err.error_code})
            return from_error(
                DriverError(err.error_code, err.message, risk=risk, next_actions=err.next_actions,
                            diagnostics=err.diagnostics, data=err.data, state=self.sm.state)
            )
        if kind == "build":
            self.last_build_log = result.get("logPath")
        passed, error_code = builder.uv4_outcome(kind, result)
        if result.get("timedOut"):
            self.sm.transition("fail", detail={"lastError": error_code})
        else:
            self.sm.transition("finish", detail={"lastBuild": result.get("logPath") if kind == "build" else None})
        if passed:
            return ok(result, risk=risk, state=self.sm.state,
                      message="UV4 下载命令已返回，未独立回读目标板。" if kind == "flash" else "")
        assert error_code is not None
        if error_code == "UV4_TIMEOUT":
            message = "UV4 执行超时，已终止子进程"
            actions = [
                action("open_build_log", "查看构建日志尾部", tool="keil_build_log"),
                action("retry_build", "确认工程无模态弹窗后重试"),
            ]
        elif kind == "build":
            message = f"Keil 构建失败（退出码 {result.get('exitCode')}）"
            actions = [
                action("open_build_log", "查看构建日志与诊断", tool="keil_build_log"),
                action("fix_errors", "修复列出的错误后重试构建"),
            ]
        else:
            message = f"Keil Flash Download 失败（退出码 {result.get('exitCode')}）"
            actions = [
                action("open_build_log", "查看 UV4 日志尾部", tool="keil_build_log"),
                action("check_flash_settings", "在 Keil Utilities/Flash Download 检查算法与勾选项"),
            ]
        return fail(error_code, message, risk=risk, state=self.sm.state, next_actions=actions, data=result)

    def _m_build(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._run_uv4_method("build", params, "build")

    def _m_flash(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._run_uv4_method("flash", params, "flash")

    def _m_readBuildLog(self, params: dict[str, Any]) -> dict[str, Any]:
        path = params.get("path") or self.last_build_log
        if not isinstance(path, str) or not path:
            raise DriverError(
                "INVALID_PARAM",
                "没有可读取的构建日志（尚未构建且未指定 path）",
                risk="read_only",
                next_actions=[action("build_first", "先执行一次构建", tool="keil_build")],
            )
        text = builder.read_log(path)
        return ok(
            {"path": path, "text": text, "diagnostics": builder.parse_diagnostics(text)},
            risk="read_only",
            state=self.sm.state,
        )

    # ---- 调试会话 ----

    def _m_enterDebug(self, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["enterDebug"][0]
        if not self.sm.can("enterDebug"):
            raise self.sm._reject("enterDebug", risk)
        if not params.get("connectionId"):
            raise DriverError("INVALID_PARAM", "需要当前已核实的 Keil 连接", risk=risk)
        binding = self._verify_target(params)
        self.sm.transition("enterDebug", risk=risk)
        client = self._client(params)
        try:
            client.enter_debug()
            ready = client.wait_debugging(float(params.get("timeout") or 6.0))
            if ready not in ("paused", "running"):
                raise DriverError(
                    "UVSOCK_TIMEOUT",
                    "Keil 未在限定时间内进入调试就绪状态",
                    risk=risk,
                    next_actions=[
                        action("check_keil_dialog", "查看并关闭 Keil 模态对话框"),
                        action("retry_enter_debug", "确认调试器与目标板连接后重试"),
                    ],
                    state="error",
                )
            # 调试初始化可能触发脚本或切换目标，不能沿用进入前的状态。
            self._verify_target(binding)
        except DriverError as err:
            try:
                self.sm.transition("fail", detail={"lastError": err.error_code})
            except DriverError:
                pass
            return from_error(
                DriverError(err.error_code, err.message, risk=risk, next_actions=err.next_actions,
                            diagnostics=err.diagnostics, data=err.data, state=self.sm.state)
            )
        self.debug_binding = binding
        snap = self.sm.transition("debug_ready", substate=ready)
        return ok({"entered": True, "keil": snap}, risk=risk, state=self.sm.state)

    def _m_exitDebug(self, _params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["exitDebug"][0]
        self.sm.transition("exitDebug", risk=risk)
        client = self._client({})
        try:
            client.exit_debug()
        except DriverError as err:
            try:
                self.sm.transition("fail", detail={"lastError": err.error_code})
            except DriverError:
                pass
            return self._client_failure("exitDebug", err, risk)
        self.sm.transition("exited")
        self.debug_binding = None
        return ok({"exited": True, "keil": self.sm.snapshot()}, risk=risk, state=self.sm.state)

    def _debug_control(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK[method][0]
        self.sm.transition(method, risk=risk)
        client = self._client(params)
        try:
            if method == "run":
                client.run()
            elif method == "pause":
                client.pause()
            elif method == "reset":
                client.reset_target()
            elif method == "step":
                client.step(str(params.get("kind") or "instruction"))
        except DriverError as err:
            try:
                self.sm.transition("fail", detail={"lastError": err.error_code})
            except DriverError:
                pass
            return self._client_failure(method, err, risk)
        self._refresh_debug()
        if method in ("pause", "step", "reset") and self.sm.substate != "paused":
            raise DriverError("STATE_CONFLICT", "目标尚未暂停，请刷新调试状态", risk=risk, state="debugging")
        return ok({"keil": self.sm.snapshot()}, risk=risk, state=self.sm.state)

    def _m_run(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._debug_control("run", params)

    def _m_pause(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._debug_control("pause", params)

    def _m_reset(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._debug_control("reset", params)

    def _m_step(self, params: dict[str, Any]) -> dict[str, Any]:
        return self._debug_control("step", params)

    # ---- 断点 ----

    def _m_setBreakpoint(self, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["setBreakpoint"][0]
        location = params.get("location")
        if not isinstance(location, str):
            raise DriverError("INVALID_PARAM", "setBreakpoint 需要 location", risk=risk)
        self._require_paused("setBreakpoint", risk)
        client = self._client(params)
        try:
            row = client.set_breakpoint(location, hardware=bool(params.get("hardware")))
        except DriverError as err:
            return self._client_failure("setBreakpoint", err, risk)
        return ok({"breakpoint": row}, risk=risk, state=self.sm.state)

    def _m_clearBreakpoint(self, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["clearBreakpoint"][0]
        identifier = params.get("identifier", params.get("number"))
        if identifier is None:
            raise DriverError("INVALID_PARAM", "clearBreakpoint 需要 identifier", risk=risk)
        if isinstance(identifier, str) and not identifier.lower().startswith("0x"):
            identifier = _parse_int(identifier, "identifier")
        self._require_paused("clearBreakpoint", risk)
        client = self._client(params)
        try:
            result = client.clear_breakpoint(identifier)
        except DriverError as err:
            return self._client_failure("clearBreakpoint", err, risk)
        return ok(result, risk=risk, state=self.sm.state)

    def _m_listBreakpoints(self, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["listBreakpoints"][0]
        self.sm.require_read("listBreakpoints", risk=risk)
        self._require_paused("listBreakpoints", risk)
        client = self._client(params)
        try:
            rows = client.list_breakpoints()
        except DriverError as err:
            return self._client_failure("listBreakpoints", err, risk)
        return ok({"breakpoints": rows}, risk=risk, state=self.sm.state)

    # ---- 只读调试数据 ----

    def _m_readVariable(self, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["readVariable"][0]
        expression = params.get("expression")
        if not isinstance(expression, str):
            raise DriverError("INVALID_PARAM", "readVariable 需要 expression", risk=risk)
        self._require_paused("readVariable", risk)
        try:
            result = self._client(params).read_variable(expression)
        except DriverError as err:
            return self._client_failure("readVariable", err, risk)
        self._refresh_debug()
        self._require_paused("readVariable", risk)
        return ok(result, risk=risk, state=self.sm.state)

    def _m_readRegisters(self, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["readRegisters"][0]
        self._require_paused("readRegisters", risk)
        try:
            result = self._client(params).read_registers()
        except DriverError as err:
            return self._client_failure("readRegisters", err, risk)
        return ok(result, risk=risk, state=self.sm.state)

    def _m_readMemory(self, params: dict[str, Any]) -> dict[str, Any]:
        risk = METHOD_RISK["readMemory"][0]
        if "address" not in params or "length" not in params:
            raise DriverError("INVALID_PARAM", "readMemory 需要 address 与 length", risk=risk)
        address = _parse_int(params["address"], "address")
        length = _parse_int(params["length"], "length")
        self._require_paused("readMemory", risk)
        try:
            result = self._client(params).read_memory(address, length)
        except DriverError as err:
            return self._client_failure("readMemory", err, risk)
        self._refresh_debug()
        self._require_paused("readMemory", risk)
        return ok(result, risk=risk, state=self.sm.state)

    # ---- 控制 ----

    def _m_cancel(self, _params: dict[str, Any]) -> dict[str, Any]:
        if self.sm.state in {"building", "flashing", "entering"} and self.sm.can("cancel"):
            snap = self.sm.transition("cancel")
            return ok({"cancelled": True, "keil": snap}, risk="read_only", state=self.sm.state)
        return ok({"cancelled": False, "keil": self.sm.snapshot()}, risk="read_only", state=self.sm.state)

    def _m_shutdown(self, _params: dict[str, Any]) -> dict[str, Any]:
        self._shutdown = True
        if self.client is not None and hasattr(self.client, "close"):
            try:
                self.client.close()
            except Exception:
                pass
        return ok({"shutdown": True}, risk="read_only", state=self.sm.state)


def serve(stdin: Iterable[str], stdout: TextIO, driver: KeilDriver | None = None) -> None:
    drv = driver or KeilDriver()
    for line in stdin:
        if not line.strip():
            continue
        req_id: Any = None
        method = ""
        params: dict[str, Any] = {}
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("请求必须是 JSON 对象")
            req_id = req.get("id")
            method = req.get("method") if isinstance(req.get("method"), str) else ""
            raw_params = req.get("params")
            params = raw_params if isinstance(raw_params, dict) else {}
            if not method:
                envelope = fail(
                    "INVALID_PARAM",
                    "缺少 method",
                    risk="read_only",
                    state=drv.sm.state,
                    next_actions=[action("startup", "发送 startup 请求查看方法清单")],
                )
            else:
                envelope = drv.dispatch(method, params)
        except (json.JSONDecodeError, ValueError) as exc:
            envelope = fail(
                "INVALID_PARAM",
                f"请求无法解析: {exc}",
                risk="read_only",
                state=drv.sm.state,
                next_actions=[action("startup", "检查 JSON Lines 请求格式")],
            )
        except Exception as exc:  # 顶层兜底：不把 traceback 写进 stdout/模型
            traceback.print_exc(file=sys.stderr)
            envelope = fail(
                "INTERNAL_ERROR",
                f"驱动内部错误: {type(exc).__name__}",
                risk="read_only",
                state=drv.sm.state,
                data={},
            )
        response = {"id": req_id, **envelope}
        stdout.write(json.dumps(response, ensure_ascii=False, allow_nan=False) + "\n")
        stdout.flush()
        if drv._shutdown:
            break


def main() -> None:
    stdin = sys.stdin
    if hasattr(sys.stdin, "buffer"):
        import io

        stdin = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8")
    stdout = sys.stdout
    if hasattr(sys.stdout, "buffer"):
        import io

        stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", line_buffering=True)
    driver = KeilDriver()
    serve(stdin, stdout, driver)


if __name__ == "__main__":
    main()
