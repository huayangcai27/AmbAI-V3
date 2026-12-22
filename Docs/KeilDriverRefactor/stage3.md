# Keil 驱动层改造 · 阶段 3 记录

- 日期：2026-12-21
- 范围：调试会话工具、只读调试面板、Keil 调试计划、Keil 窗口截图
- 方案：`AmbAI-Keil驱动层改造方案.md` §5 阶段 3、§3、§4
- 前置核对：阶段 2 验收 1-5 已对照（见 `stage2.md`），tsc/vitest/keilBuild/keilTools 测试通过后进入本阶段。

## 1. 新增文件

| 文件 | 职责 |
|---|---|
| `src/shared/keilDebug.ts` | 只读调试面板的状态守卫与按钮禁用逻辑（`debugControlDisabled`）、命令标签、动作/风险映射 |
| `src/shared/keilPlan.ts` | Keil 调试计划类型与严格校验：仅 `capture / pause / run(文件+行+≤8 watch)`、`mode=keil`，拒绝任何额外字段（地址/命令文本） |
| `src/main/keilPlan.ts` | 调试计划执行：执行前查询 sidecar 状态（`STATE_CONFLICT` 校验）、暂停态设置一次性断点并运行、只读采集寄存器/断点 |
| `src/ui/agent/DebugSessionPanel.tsx` | 只读调试会话面板：状态、寄存器、断点、watch 变量、只读内存块；控制按钮按状态机守卫禁用；无写内存/写寄存器/任意命令输入 |
| `tests/keilDebug.test.ts` | 守卫矩阵、计划校验、计划执行状态校验、调试工具装载与 `TOOL_NOT_LOADED`、截图窗口匹配与静态验收 |

## 2. 修改文件

| 文件 | 改动 |
|---|---|
| `src/main/keilTools.ts` | 接入 12 个调试工具（enter/exit/run/pause/reset/step/set/clear/list breakpoint/read variable/registers/memory）的参数校验与执行；动作/风险沿用白名单（`keil.enter_debug=hardware_write`、其余调试控制 `debug_control`、读数为 `read_only`）；均经 `permissions.decide` |
| `src/main/keilDriver.ts` | 新增异步事件订阅 `on(event, listener)`（解析无 id 的 `{event,payload}` 行，不影响请求-响应关联）；调试方法入口已在阶段 2 提供 |
| `src/main/workspace.ts` | 新增 IPC：`keilDebugSnapshot`（只读快照：状态/断点/寄存器/watch/只读内存）、`keilDebugControl`（enter 等控制，经 `ensureAllowed`）、`keilPlanRun`（计划校验+确认+执行）；无写内存/写寄存器/任意命令 IPC |
| `src/shared/types.ts` | RequestMap 新增上述 3 个 IPC 的统一封套类型 |
| `src/main/main.ts` | 新增 `agentKeilWindows`（窗口列表带进程/时间元数据）与 `agentKeilSnapshot`（窗口截图+元数据）；`keilDebugControl/keilPlanRun/keilDebugSnapshot` 纳入受保护命令 |
| `src/shared/agent.ts` | RequestMap 新增 `agentKeilWindows`/`agentKeilSnapshot` |
| `src/shared/capture.ts` | 新增 `isKeilWindow`/`matchKeilWindows`/`keilWindowProcess`/`keilCaptureName`（窗口标题匹配与元数据命名） |
| `src/main/screenCapture.ts` | 新增 `listKeilWindows`/`captureKeilWindow`，复用 `desktopCapturer` 窗口源与截图链路（保留既有选区截图代码） |
| `src/ui/agent/Composer.tsx` / `PlusDialog.tsx` | 添加“Keil 窗口截图”入口，列出并筛选 Keil 窗口，截图附带标题/进程/时间命名 |
| `src/ui/agent/Device.tsx` | 调试计划改为本地 `mode=keil`，校验后经 `keilPlanRun` 由主进程确认并执行，不再跳转 IDE/切换经典模式 |
| `src/ui/agent/toolItems.ts` / `Tools.tsx` | 工具清单新增“调试会话”面板与挂载 |

## 3. 移入备份目录的旧测试

移至 `AmbAI-Next-P4-Target-removed-20261221-keil-refactor/tests/`（未删除）：

- `debug.integration.ts`、`debugPlan-ui.mjs`、`probe-ui.mjs`、`inspect-ui.mjs`、`jlink.test.ts`
- 原因：面向 J-Link/Renode/GDB 旧调试与探针流程，已由 `tests/keilDebug.test.ts` 与 `keil*` 测试替代。

## 4. 验证结果

| 项 | 命令 | 结果 |
|---|---|---|
| TS 类型检查 | `node node_modules/typescript/bin/tsc --noEmit` | 通过（exit 0） |
| 完整 vitest | `node node_modules/vitest/vitest.mjs run` | 48 文件 / 358 通过 + 2 跳过（既有跳过项） |
| 阶段 3 新测试 | `vitest run tests/keilDebug.test.ts` | 7 用例通过 |
| Python 驱动测试 | 沿用阶段 2 的 19 用例 | 本阶段未改 sidecar 逻辑，结果保持通过 |

未验项：未启动真实 Keil/UVSOCK；断点命中事件与真实 BS 语法（`file:line` 形式）需实机联调确认。

## 5. 阶段 3 验收对照（方案 §5 阶段 3 纸面标准 1-6）

| # | 验收项 | 对照结果 |
|---|---|---|
| 1 | 调试状态机（`ready/entering/debugging(running\|paused)/exiting/error`）与守卫表一致；`build/flash` 在调试期间被拒绝 | sidecar `state.py`：`COMMAND_SOURCES` 限定 build/flash 仅 `ready`；debugging 子状态限制 run/pause/read；`tests/keilBuild.test.ts`+阶段 1 `test_state_machine_guards_and_transitions` 覆盖；面板禁用逻辑 `tests/keilDebug.test.ts` 覆盖同构矩阵 |
| 2 | 所有调试工具对应驱动方法与返回结构；断点/寄存器文本解析失败路径有明确错误码与窗口原文，不静默成功 | `keilTools.ts` 12 个工具映射到驱动方法；`client.py` 未知断点表格式/寄存器格式抛 `BP_PARSE_OR_REJECTED`/`PARSE_FAILED` 带 `diagnostics.console` 原文（阶段 1 Python 测试覆盖）；统一封套透传 |
| 3 | 调试计划仍只允许 `capture/pause/run(文件+行+≤8 watch)`，不带地址/命令文本；执行前有确认与状态校验 | `checkedKeilPlan` 对额外字段（如 `address`/`command`）直接拒绝；`runKeilPlan` 先查状态，非调试/子状态不符返回 `STATE_CONFLICT`+`next_actions`；`workspace.keilPlanRun` 对 pause/run 走 `ensureAllowed` 确认；`tests/keilDebug.test.ts` 覆盖 |
| 4 | 只读面板不出现写内存、写寄存器、任意命令输入；每个控制按钮有状态禁用逻辑 | `DebugSessionPanel.tsx` 仅调用 `keilDebugSnapshot`/`keilDebugControl`（命令枚举限定 enter/exit/run/pause/reset/step），按钮 `disabled={busy \|\| debugControlDisabled(status, command)}`；静态断言禁止写内存/写寄存器/execCommand |
| 5 | Keil 窗口截图链路复用既有 `agentWindows/agentSnapshot/agentCapture`，新增测试覆盖窗口匹配与图片进入模型 | `screenCapture.ts` 新函数复用 `desktopCapturer.getSources` 窗口源；`agentKeilWindows/agentKeilSnapshot` 与既有截图 API 并存；`tests/keilDebug.test.ts` 覆盖标题匹配/元数据命名；图片经既有附件链路进入模型（`capture.test.ts`/`agentImageFlow.test.ts` 保持通过） |
| 6 | 调试类工具的 `risk`、确认行为与 §6.2 矩阵一致；失败结果为统一封套；未装载的调试工具不可调用 | 白名单 `spec.risk/action` → `ensureAllowed`；`keil_enter_debug` 为 `hardware_write`，auto/full 下均需确认；任务只读硬边界拒绝；未装载返回 `TOOL_NOT_LOADED`；`tests/keilDebug.test.ts`+`tests/keilTools.test.ts` 覆盖 |

## 6. 说明与遗留

- 调试计划 `run` 仅执行“暂停态设置一次性断点 + 继续运行”，首版 sidecar 状态机不含断点命中/暂停事件，故命中后的 watch 自动采集未接入；面板与调试工具已可显式暂停后采集读数。已记录为实机联调项。
- 旧的 `src/shared/debugPlan.ts`、`src/main/debug.ts`、`workspace` 的 `debug/control` 等旧路径仍在（阶段 2 起 UI 入口已隐藏），将在阶段 5 随 `debug.ts` 等一并移入备份目录。
- 未做 `enterDebug` 前的自动工程检查点（方案中列为“可选”，由后续规则文件开关决定）。
- `DebugSessionPanel` 暂无独立样式文件，沿用既有 `tool-doc`/`actionrow` 类；阶段 4 视觉收口时统一。
