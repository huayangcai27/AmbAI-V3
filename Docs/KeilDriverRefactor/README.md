# AmbAI Keil 驱动层改造：架构说明（2026-12-21）

下文保留 qa-47 的阶段记录。qa-48 的连接核验、暂停采集、断点清理和未验项见 [Keil 驱动软件验证记录](qa48-driver.md)。

方案原文：[AmbAI-Keil驱动层改造方案.md](AmbAI-Keil驱动层改造方案.md)。阶段记录：`stage0.md`–`stage5.md`（各阶段的改动清单、验收对照、偏差与遗留）。

## 1. 总体结构

```
Agent 界面（单窗口，src/ui/agent/*）
   │ 统一 IPC（src/main/main.ts → src/main/workspace.ts）
   ├─ A宝 任务（agentService → toolGroups 按需装载 → keilTools 校验/确认）
   ├─ Keil 操作工具条 / 阻断面板（KeilBar、BuildLog、KeilTree、DebugSessionPanel、Checkpoints）
   ├─ 统一权限模型（permissions.ts：decide/ensureAllowed + 单一确认渲染器）
   ├─ 任务检查点（checkpoints.ts + agentChanges.ts 写入前快照/逐轮回滚）
   └─ Keil 驱动客户端（keilDriver.ts：JSON Lines stdio、事件、自动连接门）
          │
   services/keil_driver/（Python sidecar，常驻，可重启）
     main.py（16 个 keil_* 工具/21 个方法） state.py（8 状态机） client.py（UVSOCK 127.0.0.1:4823）
     builder.py（UV4 命令行 -b/-r/-cr/-c/-f -t<target> -j0 -o <log>） uvprojx.py（只读解析） contract.py/errors.py
```

- **Keil-only**：构建、烧录、调试全部经 `services/keil_driver`；主进程不再直接调用 GCC/CMake/Ninja/GDB/J-Link/Renode。GCC/CMake 仅作为迁移与标准化的只读解析输入。
- **单窗口**：`src/main/surfaces.ts` 只绑定 `agent`；`src/ui/bootstrap.ts` → `src/ui/agent/App.tsx`；独立会话窗口由 `popout` 管理，托盘保留。IDE 视图、角色切换、Monaco 编辑器、停靠布局、目标选项页已移出到同级备份目录 `AmbAI-Next-P4-Target-removed-20261221-keil-refactor`（不直接删除）。

## 2. 关键契约

### 2.1 统一返回封套

定义于 `src/shared/keilDriver.ts`：`{ok, error_code, message, next_actions, risk, state, data, diagnostics}`。

- `error_code` 共 23 个（13 个可恢复；可恢复错误缺 `next_actions` 不合法；`UV4_BUILD_FAILED` 不是可恢复错误）。
- `risk` 6 档：`read_only` / `project_write` / `project_admin` / `debug_control` / `hardware_write` / `release`。
- 驱动、主进程工具与界面均以封套交流；Python 侧 `contract.py`/`errors.py` 与 TS 侧校验函数保持一致（`scaffold.schema.json` 与 `tests/keilDriver.test.ts`、`tests/toolGroups.test.ts`）。

### 2.2 工具装载（§6.3）

`src/shared/toolGroups.ts`：工具分组 `base/analysis/edit/verify/hardware/project/release`，`loadToolGroups(ctx)` 按任务意图、角色、只读/仅讨论约束返回 `LoadedTools{tools,prompt,groups}`。`MAX_TOOLS_PER_ROUND=16`、`MAX_SCHEMA_BYTES=8192`。A宝 每轮只能看到并使用已装载工具；`agentRoles.ts` 按动态枚举描述可用工具，主进程 `keilTools.ts` 执行前再次核对装载与参数。

已装载的 Keil 工具（16 个，与 `services/keil_driver/schema.json`、`src/shared/toolGroups.ts` 的 `KEIL_TOOLS` 三方一致）：

`keil_status`、`keil_read_build_log`、`keil_build`、`keil_flash`、`keil_enter_debug`、`keil_exit_debug`、`keil_set_breakpoint`、`keil_clear_breakpoint`、`keil_list_breakpoints`、`keil_run`、`keil_pause`、`keil_reset`、`keil_step`、`keil_read_variable`、`keil_read_registers`、`keil_read_memory`。

### 2.3 统一权限模型（§6.2）

`src/shared/permissions.ts`：三档全局模式 `ask/auto/full`，18 个动作的 `ACTION_TABLE`，项目规则 `.ambai/permissions.json`（`version/mode/rules/never`，精确匹配优先于通配；`never` 为红线；规则文件无效时回退全局档）。

- 判定：`decide(input)`；执行：`ensureAllowed(input, details)`；确认渲染唯一入口：`main.ts` 注册的 `setConfirmHandler`，业务层其它位置不直接弹确认框（`requestConfirm` 复用同一渲染器）。
- 无 confirm handler 时默认 `PERMISSION_DENIED`；用户取消返回 `CANCELLED`。
- `keil.flash`、`keil.debug.control`、`keil.enter_debug`、`agent.apply` 等按 `ACTION_TABLE` 的档位/不可逆属性要求确认；只读工具免确认但仍校验参数、装载与硬边界。
- 设置中心「权限与安全」可切换全局档位；工程页可查看/编辑 `.ambai/permissions.json`（保存属于工程写入，经 `ensureAllowed("project.write")` 确认，JSON 校验 + digest 乐观锁 + 覆盖前备份 + 回读校验）。

### 2.4 检查点（§6.1）

`src/main/checkpoints.ts`：存储于 `<storeDir>/checkpoints/<taskId>/<roundId>`，接口 `record/commit/verify/list/rollback`；冲突返回 `CHECKPOINT_CONFLICT`；回滚前自动创建反向安全点。

- `agentChanges.apply` 写入每轮文件前 `record`，每个文件写入校验通过后 `commit`（登记 `afterDigest/afterSize`），`ChangeSet.checkpoint` 记录 `{taskId, roundId, roundIndex}`。
- 回滚属不可逆 `backup.restore`，经 `ensureAllowed` 确认；界面入口：`Checkpoints.tsx`（面板与文件备份内嵌）及任务「代码变更」卡片 `TaskCheckpoint`。
- A宝 工具清单不包含检查点回滚工具（仅用户手动触发）。

### 2.5 调试计划与只读调试面板

`src/shared/keilPlan.ts` 严格校验计划（`target` 必须等于当前目标、仅 `capture/pause/run`、file 为 ASCII 标识符、line 合法、watch ≤ 8 且通过 `isWatch`）；`src/main/keilPlan.ts` 仅在 sidecar 处于 `debugging` 且必要子状态时执行。界面 `DebugSessionPanel.tsx` 仅能读寄存器/变量/断点/内存（内存 ≤ 1024 字节）及执行经 `debugControlDisabled` 守卫的控制按钮，不提供写内存/寄存器或任意命令输入。`DebugSessionPanel` 与 `Device.tsx`（计划执行）配合使用。

## 3. 界面面板（去 IDE 化后）

| 面板 | 文件 | 说明 |
|---|---|---|
| Keil 操作工具条 | `src/ui/agent/KeilBar.tsx` | 状态灯、只读目标、编译/重建/清理/烧录/进入与退出调试、权限档位与规则状态、封套结果；副作用按钮带 `risk` 与检查点说明；`next_actions` 只跳转/刷新，不自动执行写或硬件动作。 |
| 只读工程树 | `KeilTree.tsx` | 唯一 IPC `keilProjectTree`，展示目标摘要与分组/文件。 |
| 构建日志 | `BuildLog.tsx` | `keilReadBuildLog` + 构建记录、诊断、日志正文与封套结果。 |
| 调试会话 | `DebugSessionPanel.tsx`、`Device.tsx` | 只读调试面板与本地 Keil 计划执行。 |
| 任务检查点 | `Checkpoints.tsx`、`TaskPanels.tsx` | 检查点列表与逐轮回滚入口。 |
| 文件备份 | `Tools.tsx`（Backups） | 本地备份、版本与内嵌检查点。 |
| 权限与规则 | `SettingsControls.tsx`、`ProjectRules.tsx` | 三档切换、`.ambai/permissions.json` 展示/编辑。 |
| 工具面板 | `Tools.tsx`、`toolItems.ts` | 工程概览、Keil 工程树、构建日志、调试计划、调试会话、任务检查点、工具归档等。 |

## 4. 测试与验证入口

- 类型检查：`node node_modules/typescript/bin/tsc --noEmit`
- 单元/契约测试：`node node_modules/vitest/vitest.mjs run`（`tests/*.test.ts`，含 `keilDriver/keilTools/keilBuild/keilDebug/checkpoints/permissions/toolGroups/keilCleanup`）
- 界面静态验收：`node tests/keil-ui.mjs`
- Python 驱动测试：`tests/test_keil_contract.py`、`test_keil_uvprojx.py`、`test_keil_driver.py`（共 19 项）
- 未验项：真实 Electron/Keil/UVSOCK/目标板/窗口截图交互未实机验证；sidecar 尚未上报断点命中/暂停事件，计划 `run` 只推进到 `running`；真实 UVSOCK `BS` 语法与命中采集需实机联调。
