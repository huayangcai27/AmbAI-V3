# Keil 驱动层改造 · 阶段 2 记录

- 日期：2026-12-21
- 范围：主进程 Keil 接入、Keil-only 构建与验证链、A宝 工具白名单首次接线、§6 四项补课首次接入
- 方案：`AmbAI-Keil驱动层改造方案.md` §5 阶段 2、§1.3、§6
- 前置核对：阶段 1 验收项 1-10 已逐项对照（见 `stage1.md`），tsc/vitest/Python 测试通过后进入本阶段。

## 1. 新增文件

| 文件 | 职责 |
|---|---|
| `src/main/keilDriver.ts` | spawn sidecar / JSON Lines 请求关联 / 超时与重启 / 响应封套校验；`KeilDriverClient`（status/build/flash/readBuildLog/projectTree/调试方法）；`KeilBuildPort`；`failEnvelope/okEnvelope`、`uv4ExitOutcome`、`parseKeilDiagnostics` |
| `src/main/keilTools.ts` | A宝 Keil 白名单执行层：装载校验（`TOOL_NOT_LOADED`）、参数校验、`ensureAllowed` 确认、驱动调用、模型侧结果裁剪 `clipToolResult` |
| `tests/keilBuild.test.ts` | UV4 退出码映射、armcc/armclang 日志诊断解析、封套校验、单工具链静态验收断言 |
| `tests/keilTools.test.ts` | 未装载拒绝、只读直通、写/硬件确认、任务只读硬边界、模型侧裁剪 |

## 2. 修改文件

| 文件 | 改动 |
|---|---|
| `services/keil_driver/builder.py` / `main.py` | build/flash 支持可选 `logPath`，日志写入主进程指定位置，便于构建记录与 `keil_read_build_log` 复用 |
| `src/main/build.ts` | **Keil-only**：删除 GCC/CMake/armclang 分支、`translateCommand`、`checkDraft`、`compile_commands`；`validateTarget` 仅允许 AC5 `V5.06 update 7 (build 960)`；UV4 执行改为 `job.driver.build()`；保留产物登记、编译日志复核、输入/配置哈希 |
| `src/main/agentVerify.ts` | 删除 Renode `boot()` 步骤、DebugSession 引用、GDB/Renode 依赖检查、GCC compile_commands 编译单元分支；构建经 `driver` 单入口；启动代码变更改为提示在 Keil 中确认，自动验证不连实物 |
| `src/main/tools.ts` | `detect()` 与 `Tools` 收缩为 python/uv4/svn/codex；`ToolName` 同步收缩（`src/shared/types.ts`） |
| `src/main/platformCheck.ts` | 删除 GCC/CMake/Ninja/clangd/J-Link/GDB 检查；新增 UVSOCK 4823 端口探测与开启指引、UV4/AC5/DFP 检查 |
| `src/main/productBuild.ts` / `migrationCheck.ts` / `migration.ts` | 构建 job 注入 `driver`；迁移副本编译检查只接受 AC5（旧 GCC 工程仅只读解析与迁移） |
| `src/main/workspace.ts` | `hooks.keil` 注入；新增 IPC 用例 `keilStatus/keilBuild/keilFlash/keilReadBuildLog/keilProjectTree/checkpoints/checkpointRollback`；`build` 经 `requireKeil()` + `permissions.decide`；`draftCheck` 返回已移除；迁移会话接入驱动端口 |
| `src/shared/types.ts` | RequestMap 新增 keil 系列/检查点 IPC 的封套类型 |
| `src/main/main.ts` | 创建 `KeilDriverClient` 并注入 workspace/AgentService；注册 `setConfirmHandler` 统一确认弹窗；工具路径变化 `keil.reset()`；退出 `keil.dispose()`；`keilBuild/keilFlash/checkpointRollback` 纳入受保护命令 |
| `src/main/agentRoles.ts` | `Input.loaded`/`taskLimits`；`tools` 枚举按本轮装载结果动态生成（含新增面板 id 与 keil 工具名）；`args` 字段；协议明确“只能输出结构化回复，由主进程校验、确认并执行”；提示词按装载结果生成 |
| `src/main/agentService.ts` | 按场景 `loadForRound` 生成工具装载；模型提议的 `keil_*` 工具经 `KeilTools` 执行并写入 `toolCalls` 记录；`trial/apply` 确认改走 `ensureAllowed`（`project.build`/`agent.apply`）；`/mdk_guide` 支持新 Keil 工具目录 |
| `src/shared/agent.ts` / `src/shared/agentChanges.ts` | `AgentTask.toolCalls` 记录字段；`ChangeSet.checkpoint` 字段 |
| `src/main/agentChanges.ts` | `apply` 写入前 `checkpoints.record`（失败直接中止不写盘）、每个文件写后 `commit` |
| `src/main/agentRoles.ts`、UI 小范围 | IDE 侧非 AC5 目标禁用构建/烧录、单文件编译入口移除、Renode 入口隐藏（完整去 IDE 化在阶段 4） |
| `src/main/debug.ts`/`jlink.ts`/`language.ts`/`projectMetrics.ts`、`Preferences.tsx`/`commands.tsx`/`Dialogs.tsx`/`Editor.tsx`/`TargetPages.tsx` | 删除 `ToolName` 旧键后的编译兼容补丁与旧入口隐藏（`debug/jlink/language` 等文件在阶段 5 整体移入备份目录） |
| `tests/agentVerify.test.ts`、`buildInputs.test.ts`、`standardBuild.test.ts`、`agentKnowledge.test.ts`、`core.test.ts` | 适配 Keil-only 路径与驱动注入，移除 Renode/GCC 断言 |

## 3. 移入备份目录的旧测试

移至 `AmbAI-Next-P4-Target-removed-20261221-keil-refactor/tests/`（未删除）：

- `agentVerify.integration.ts`、`build.integration.ts`、`debugPlan.integration.ts`、`probe.integration.ts`、`inspect.integration.ts`、`independent.integration.ts`、`svn-server.integration.ts`、`v1-probe.ts`
- 原因：内容为 GCC/CMake/Renode/GDB/J-Link 旧执行链或依赖已移除工具键，无法在 Keil-only 路径下成立；对应新覆盖见 `tests/keilBuild.test.ts`、`tests/keilTools.test.ts` 与既有单测。

## 4. 验证结果

| 项 | 命令 | 结果 |
|---|---|---|
| TS 类型检查 | `node node_modules/typescript/bin/tsc --noEmit` | 通过（exit 0） |
| 完整 vitest | `node node_modules/vitest/vitest.mjs run` | 48 文件 / 356 用例全部通过 |
| 阶段 2 新测试 | `vitest run tests/keilBuild.test.ts tests/keilTools.test.ts` | 5 + 6 用例通过 |
| Python 驱动测试 | uv Python 3.12 + 临时最小 runner（环境无 pytest） | 19 用例全部通过（含早先修复与 logPath 变更复核） |

未验项：未启动真实 Keil/UV4/UVSOCK，未实机烧录/调试（按要求不做实机验证）。

## 5. 阶段 2 验收对照（方案 §5 阶段 2 纸面标准 1-5）

| # | 验收项 | 对照结果 |
|---|---|---|
| 1 | `build.ts` 不再引用 `cmake/ninja/gcc/gcc 标签/arm-none-eabi/armclang/compile_commands`；`agentVerify.ts` 不再引用 `renode/gdb/boot()`；`ToolName` 无被删工具 | 由 `tests/keilBuild.test.ts` 静态断言源码文件与 `ToolName`；`build.ts` 仅 `UV4/AC5` 单路径（`driver.build` + `checkKeilLog` + `armcc` 960）；`agentVerify.ts` 已删 Renode/DebugSession/GCC 编译单元分支 |
| 2 | 构建、烧录、读日志全部经 `keilDriver` 单入口；GCC/CMake 分支只存在 `services/` 只读解析/迁移 | `build.ts` 的 UV4 执行改为 `job.driver.build()`；`workspace.ts` 的 `build/keilBuild/keilFlash/keilReadBuildLog` 均走 `hooks.keil`；`migrationCheck` 只接受 AC5；`services/` 未删只读解析/迁移 |
| 3 | A宝 工具协议文档与 `keilTools.ts` 白名单一致；烧录/进入调试必须经主进程确认；模型仍不能直接调 shell/MCP | 白名单与提示词唯一来源 `shared/toolGroups.ts`（`validateToolCatalog` 在 `main/toolGroups.ts` 与驱动 schema 三方核对）；`agentRoles.ts` 动态枚举仅含本轮已装载工具；`keilTools.execute` 写/硬件动作走 `ensureAllowed`（`permissions.decide`），`keil_flash` 在 auto/full 档以外均需确认，ask 档无处理器默认拒绝；`tests/keilTools.test.ts` 覆盖 |
| 4 | 旧测试（`build.integration/standardBuild/buildInputs/agentVerify*`）改写或明确删除；新增 `tests/keilBuild.test.ts` 覆盖日志解析与退出码 | `build.integration/agentVerify.integration` 等移入备份目录并在 §3 记录；`standardBuild/buildInputs/agentVerify.test.ts` 已适配；`keilBuild.test.ts` 覆盖退出码 0/1/2/≥3/-1 与 armcc/armclang 诊断解析 |
| 5 | §6 首次接线：A宝 写入前有检查点（失败不写文件，成功记录提交摘要）；构建/写入/烧录/恢复确认无绕过 `permissions.decide`；模型只看到本轮装载工具（`TOOL_NOT_LOADED`）；`keil_*` 结果统一封套并可回放 | `agentChanges.apply` 写前 `checkpoints.record`（失败抛出即中止）+ 逐文件 `commit`；`workspace.build/keilBuild/keilFlash/checkpointRollback` 与 `agentService.trial/apply` 均经 `decide/ensureAllowed`；`main.ts` 统一 `setConfirmHandler`；`agentRoles` 动态工具枚举 + `KeilTools` 装载校验；工具结果写入任务 `toolCalls` 且统一封套 |

## 6. 说明与遗留

- 旧 `debug.ts/jlink.ts/flash.ts/readback.ts/keilImages.ts/managed.ts/keilOptions.ts/language.ts` 在本阶段保留可编译（通过旧工具键兼容读取），将在阶段 5 整体移入备份目录；本阶段已使其不再被 Keil-only 构建/验证链依赖。
- 阶段 2 仅将 `keil_status/keil_build/keil_read_build_log/keil_flash` 真正接到 A宝 执行层；调试类工具参数校验与执行在阶段 3 接入（白名单已在阶段 1 定义）。
- `tests/classic-ui.mjs` 等 E2E 脚本与 `native/` 未改动；阶段 4 处理 UI 入口与依赖。
- 遗留风险：旧 IDE 仍可经 `download/debug/control` 触发 J-Link/Renode 路径（已隐藏入口但命令未删），阶段 5 删除对应模块与分发用例。
