# 阶段 4 记录：去 IDE 化（UI 收缩 + 权限/检查点界面显露）

日期：2026-12-21　状态：已完成纸面验收（未实机运行 Electron）

## 一、移出旧 IDE 模块（保留在备份目录，不直接删除）

备份位置：`C:\Users\Administrator\Documents\Codex\2026-12-14\wo\outputs\AmbAI-Next-P4-Target-removed-20261221-keil-refactor`

阶段 4 移入 `src/ui/`：

- `index.tsx`、`Workspace.tsx`、`Editor.tsx`、`TargetPages.tsx`、`ProjectItems.tsx`、`Panels.tsx`、`commands.tsx`、`quickDebug.ts`、`DebugPlan.tsx`、`Inspect.tsx`、`ProjectMenu.tsx`、`Review.tsx`
- `monaco-nls.d.ts`、`modern.css`、`ide-switch.css`、`target-options.css`、`project-items.css`、`inspect.css`
- `components/JLinkSettings.tsx`、`components/KeilDialog.tsx`、`components/KeilDialog.css`

（阶段 2/3 已先移入的 `tests/*.integration.ts`、`tests/*-ui.mjs`、`tests/jlink.test.ts`、`tests/v1-probe.ts` 仍在同目录。）

## 二、新增文件

| 文件 | 作用 |
|---|---|
| `src/ui/agent/KeilBar.tsx` | 工程区 Keil 操作工具条：状态灯（未连接/已连接/编译中/烧录中/进入调试中/调试中/退出调试中/异常）、只读目标下拉、编译/重建/清理/烧录/进入调试/退出调试、权限档位与项目规则状态、统一封套结果（`ok/error_code/risk/state/message/next_actions/diagnostics`）；副作用按钮带 `data-risk` 与检查点说明；`next_actions` 只跳转只读面板/刷新，不自动执行写或硬件动作。 |
| `src/ui/agent/KeilTree.tsx` | 只读 Keil 工程树：唯一的 IPC 是 `keilProjectTree`，展示目标摘要与分组/文件清单，无保存/写 uvprojx/配置入口。 |
| `src/ui/agent/BuildLog.tsx` | 构建日志面板：经 `keilReadBuildLog` 读取驱动最近一次 UV4 日志并展示诊断与封套结果；同时列出 `records.builds` 构建记录（日志正文、问题列表）。 |
| `src/ui/agent/Checkpoints.tsx` | 任务检查点与逐轮回滚面板：`checkpoints` 列表（轮次/标签/状态/编码/EOL/前后 digest/时间）+ `checkpointRollback` 按钮（风险 `project_admin`，不可逆，主进程确认后先建安全点）；也以内嵌形式出现在「文件备份」面板。 |
| `src/ui/agent/keil-panels.css` | 工具条、状态灯、结果块与检查点面板的轻量样式。 |
| `tests/keil-ui.mjs` | 阶段 4 界面验收脚本（10 项：单窗口、无 monaco/dockview/旧 IDE 引用、面板入口、KeilBar 确认边界、只读工程树、构建日志、调试面板禁用逻辑、权限档位/项目规则、检查点回滚、旧快捷键兼容）。 |

## 三、修改文件

- 启动与窗口：`src/ui/bootstrap.ts` 改为单入口（`surface` → `agent/App.tsx`，独立会话窗口走 `ConversationWindow`，无语言包预载/角色切换）；`src/main/surfaces.ts` 重写为单窗口（只绑定 `agent`，无 IDE 视图/角色切换/双窗口停靠，保留托盘、独立会话弹窗、布局保存）；`src/main/main.ts` 移除 `switches/ide()/dirty()/dirtyChecks/endDebug`、`switchMode`、`dirtyFiles` 改为报错、`closeWindow` 单窗口化、启动与 `second-instance` 统一把工程路径交给 `agent` 窗口、`recordEvent` 固定 `Agent`、`dirty: async () => []`。
- 运行时接口：`src/shared/agent.ts` 删除 `SwitchOptions` 与 `switchMode`；新增 `AgentTask.checkpointInfo`（来自 `ChangeSet.checkpoint`）；`src/main/workspace.ts` 的 `debugEnded` 改为可选。
- UI 入口：`src/ui/agent/session.ts` 删 `toIDE`；`App.tsx` 删除 IDE 菜单项并挂载 `<KeilBar/>`；`CenterPage.tsx`/`ProjectActions.tsx` 的「在 IDE 打开」改为「查看 Keil 工程树」；`WorkbenchTools.tsx` 删除 IDE 切换/独立显示菜单，仅保留面板折叠与任务工具轨。
- 面板挂载：`src/ui/agent/toolItems.ts` 增加 `keilTree`（Keil 工程树（只读））、`build`（构建日志）、`checkpoints`（任务检查点）；`Tools.tsx` 路由四个新面板并在「文件备份」中内嵌检查点；`src/main/agentRoles.ts` 面板导航枚举增加 `keilTree`。
- 编辑器/停靠去依赖：`src/ui/store.ts` 删除 `DockviewApi`/`monaco-editor` 类型导入，`env.editor/env.dock` 改为最小可选桥接，移除 `receiveProject` 对已移除 `DebugPlan` 的动态导入；`Bench.tsx` 与 `store.ts` 的可选调用改为 `?.`；`package.json` 移除 `monaco-editor`、`dockview-react`；`src/ui/main.css` 的 monaco/dockview 选择器替换为 `legacy-editor`/`legacy-dock` 占位（对应旧 IDE 样式块待阶段 5 收敛）。
- 权限档位与项目规则（§6.2）：`src/shared/permissions.ts` 新增 `PermissionRuleDoc`/`PermissionPolicyView`；`src/main/projectRules.ts` 新增 `readPermissionRules`/`savePermissionRules`（JSON 校验、`version/mode/rules/never` 白名单、digest 乐观锁、覆盖前备份、写入后回读校验、`.ambai` 目录与普通文件校验）；`src/main/workspace.ts` 新增 `permissionMode`（全局档位读写，不依赖工程）、`permissionRules`（项目规则读取）、`permissionRulesSave`（经 `ensureAllowed("project.write")` 确认后保存）；`src/shared/types.ts` 与 `src/main/main.ts`（guarded 集合）同步；`SettingsControls.tsx` 在「权限与安全」增加三档选择并广播 `ambai:permissions`；`ProjectRules.tsx` 增加 `.ambai/permissions.json` 展示/编辑区（草稿、digest 冲突、错误列出、保存后广播刷新）。
- 检查点界面（§6.1）：`src/main/agentService.ts` 的 `present()` 输出 `checkpointInfo`；`src/ui/agent/TaskPanels.tsx` 在「代码变更」面板增加「本轮检查点 / 回滚到本轮之前」按钮（仅用户可点，主进程 `backup.restore` 确认，展示封套结果）。
- 旧 IDE 设置/快捷键清理：`src/ui/agent/personal.ts` 去掉 `ide` 设置页与 `Ctrl+J` 快捷键，并在 `read()` 中过滤旧版本遗留的 `ide` 键位（保留其余自定义快捷键）；`SettingsControls.tsx` 移除 `IDEChoice` 与 IDE 提示文案；`Preferences.tsx` 反馈模块列表与提示文案去 IDE。
- 衔接修补（阶段 2/3 缺口）：`src/main/keilDriver.ts` 新增 `readyForAction`——`build/flash/enterDebug` 在 sidecar 状态为 `disconnected/error` 时先执行只读 `connect`（UVSOCK），再发动作；调试中仍由状态机返回 `STATE_CONFLICT`。此前主进程路径未调用 `connect`，会导致真实流程首次构建/烧录被状态机拒绝。

## 四、纸面验收对照

| 验收项 | 结果 | 证据 |
|---|---|---|
| 1. `src/ui` 无 `monaco-editor`/`dockview`/`TargetPages`/`Editor`/`Workspace`/`Inspect`/`quickDebug` 引用；`package.json` 依赖已移除 | 通过 | `tests/keil-ui.mjs` 第 2 项遍历 `src/` 与 `package.json`；被移出文件在 `src/ui` 不存在；`tsc --noEmit` 通过。 |
| 2. 单窗口启动路径 `index.html → bootstrap → agent/App.tsx`；无 `switchMode`/`toIDE`/`open-ide` 残留 | 通过 | `keil-ui.mjs` 第 1 项；`surfaces.ts` 仅 `bind("agent", …)`，`main.ts` `new Surfaces("agent", …)`；全局 grep 三类标识为 0。 |
| 3. 交互层只保留 §4.2 面板；工程树/目标摘要只读（无保存/写 uvprojx IPC） | 通过 | `KeilTree.tsx` 仅调用 `keilProjectTree`；`workspace.ts` 该分支只走 `requireKeil().projectTree(...)`；`keil-ui.mjs` 第 3、5 项。 |
| 4. 新面板均有测试：`keil-ui.mjs`（单窗口、KeilBar 确认、只读树、构建日志、调试面板禁用逻辑） | 通过 | `node tests/keil-ui.mjs` 10/10 PASS。 |
| 5. UI 无绕过权限模型的确认/自动执行入口；副作用按钮展示 `risk` 与检查点信息；权限档位/项目规则即时生效可见；每轮检查点可从界面回滚 | 通过 | `KeilBar` 所有动作走 `invoke → workspace ensureAllowed → main.ts confirm`，带 `data-risk` 与检查点说明；`PermissionModeControl`/`PermissionRules` 修改后广播 `ambai:permissions` 刷新工具条；`Checkpoints` 与「代码变更」卡片回滚经 `ensureAllowed("backup.restore", { irreversible: true })`；`keil-ui.mjs` 第 4、6、8、9 项。 |

## 五、验证命令与结果

- `node node_modules/typescript/bin/tsc --noEmit`：通过（0 错误）。
- `node node_modules/vitest/vitest.mjs run`：48 个文件 / 358 通过 + 2 既有跳过。
- `node tests/keil-ui.mjs`：10 项全部 PASS。
- Python Keil 驱动测试（uv python 3.12 + 临时 pytest runner）：19 passed / 0 failed。

## 六、偏差与遗留（移交阶段 5）

- 权限档位重置：设置页「恢复本页默认」暂不重置全局权限档位（需在「权限与安全」手动切回 Ask），后续可在恢复默认时一并处理。
- `src/ui/main.css` 仍留有 `legacy-editor`/`legacy-dock` 等旧 IDE 选择器块与 `.workspace` 等样式，阶段 5 统一收敛。
- `src/main/windowPreferences.ts`、`src/main/preload.ts`、`src/main/dialogText.ts`、`src/ui/language.ts` 中的旧 IDE 字段/文案（如 `layout.first/active` 兼容读取）尚未精简，随阶段 5 清理。
- 未实机运行 Electron：UI 行为通过类型检查、静态断言与共享纯函数测试验证；真实 Keil/UVSOCK/窗口截图交互仍为未验项。
- 阶段 4 未做 `out/ui` 重新打包与体积对比（无打包环境），留待阶段 5/发布环节。
