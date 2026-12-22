# 阶段 5 记录：清理收口、纸面验收核对

日期：2026-12-21　状态：已完成纸面验收（未实机运行 Electron / Keil / 目标板）

## 一、移出旧模块与服务（保留在备份目录，不直接删除）

备份位置：`C:\Users\Administrator\Documents\Codex\2026-12-14\wo\outputs\AmbAI-Next-P4-Target-removed-20261221-keil-refactor`

- 主进程旧驱动/IDE 模块（9 个）：`src/main/debug.ts`、`debugAccess.ts`、`jlink.ts`、`flash.ts`、`readback.ts`、`keilImages.ts`、`managed.ts`、`keilOptions.ts`、`language.ts`。
- 共享与测试：`src/shared/debugPlan.ts`、`tests/language.integration.ts`。
- Renode 与 GCC 模板（8 个）：`services/platforms/at32f423cct7.repl`、`services/platforms/devices.py`、`uart.py`、`rs485.py`、`services/model_input.py`、`services/platforms/f423/arm-none-eabi.cmake`、`gcc.txt`、`startup-gcc.txt`。

阶段 2–4 已先行移入的 44 个旧 UI/测试/集成文件仍在同一备份目录；累计 53 个文件（31 `src` + 14 `tests` + 8 `services`）。`tests/keil-ui.mjs` 与 `tests/keilCleanup.test.ts` 验证这些路径不再存在于源码树。

## 二、修改的主要文件

| 文件 | 改动 |
|---|---|
| `src/main/workspace.ts` | 删除依赖已移出模块的旧 IDE 分发用例：`keilOptimize`、`configure`、`journal`、`recovery`、`draftCheck`、`language`、`create`、`save`、`probeList`、`debugReplay`、`eraseMainFlash`、`downloadReady`、`downloads`、`download`、`debugHistory`、`debug`、`control`、`registerValue`；移除 `language/draftCheck/clearLanguage/debug/nextAttach/checkDevice/view` 状态与 `parseProfile` 调用；`confirm()` 与拖入打开提示改为复用 `permissions.requestConfirm`（统一确认渲染器）；保留 A宝/工程/Keil/检查点/权限/迁移等能力。 |
| `src/main/main.ts` | 移除 `clearLanguage`、`eraseMainFlash` 引用；`trust` 与归档前提醒改为 `requestConfirm`；业务层不再直接弹确认框（除确认渲染器与关闭窗口提示）。 |
| `src/main/permissions.ts` | 新增 `requestConfirm`，复用唯一的 `confirmHandler` 渲染器，供尚未迁移到 `decide` 的旧业务流程使用。 |
| `src/main/agentService.ts`、`src/main/agentArtifacts.ts` | 移除对旧 `DebugRecord`/仿真调试记录的聚合；产物列表只保留构建与测试记录。 |
| `src/main/settings.ts` | 清理缓存不再扫描旧语言索引目录（`language/compile_commands.json` 等），保留常规目录统计与受控释放。 |
| `src/shared/types.ts`、`src/shared/agent.ts` | 调试模式类型收敛为 `"keil"`；移除 `Handoff.plan` 与 RequestMap 的 `eraseMainFlash`。 |
| `src/ui/store.ts`、`src/ui/language.ts`、`src/ui/SystemViewer.tsx` | 去掉旧调试模式字段与旧语言查询入口；SystemViewer 改为只读设备描述查看器（不再访问调试目标或寄存器读取 IPC）。 |
| `services/worker.py` | 移除 `simulationInputs` 分支与 `model_input` 依赖；环境检查注明 `unicorn` 仅用于产品回放。 |
| `services/project_create.py` | 新工程仅支持 Keil AC5，移除读取 GCC 模板/`CMAKE_EXPORT_COMPILE_COMMANDS` 的生成路径。 |
| `services/product_replay.py`、`replay4660.py`、`replay4545.py` | 回归链只接受 AC5 与 `.axf`，移除 GCC 链分支。 |
| `services/migration_layout.py` | 旧设备日志过滤改为扩展名/后缀匹配，不再硬编码旧调试器日志名。 |
| `src/shared/registers.ts`、`src/ui/main.css`、`src/ui/agent/personal.ts`、`SettingsControls.tsx`、`SystemViewer.tsx` 等 | 去掉旧工具名注释与残留 IDE 文案。 |
| `README.md` | 更新为单窗口 + Keil 驱动层入口说明、构建检查命令与历史文档边界。 |

## 三、新增文件

- `Docs/KeilDriverRefactor/README.md`：新架构说明（单窗口、sidecar、统一封套、权限模型、检查点、工具装载、界面面板、测试与未验项）。
- `tests/keilCleanup.test.ts`：阶段 5 静态验收（旧文件已移出、`src/services` 无旧路径残留、schema↔共享工具清单一致、worker op、确认入口唯一、契约测试与阶段文档齐备）。
- `Docs/KeilDriverRefactor/stage5.md`：本记录。

## 四、纸面验收对照

| 验收项 | 结果 | 证据 |
|---|---|---|
| 1. 全局 grep 无旧路径残留（历史文档除外） | 通过 | `tests/keilCleanup.test.ts` 遍历 `src` 与 `services` 的所有源码/配置，旧调试器/仿真器/编辑器/旧模块关键词命中 0；`tests/keil-ui.mjs` 另查 `monaco-editor/dockview-react/switchMode/toIDE/open-ide` 命中 0。`Docs/V1`、`Docs/ProjectStandard*`、`Docs/DualMode.md` 等历史记录保留原文。 |
| 2. `services/worker.py` op 列表与 §1.3.4 一致；schema 与 `keilDriver.ts`/`keilTools.ts`/`agentRoles.ts` 工具清单三方一致 | 通过 | worker.py 只保留 `inspect/fingerprint/inventory/ports/replay/bench/simulation/find/environment/library/svnTeam/svd/catalog/hostCheck/productReplay/pointTable/projectCreate/schematic/standard/productDraft/productStage/migration*/copy*`，`simulationInputs` 已移除；`tests/toolGroups.test.ts` 校验 `schema.json` 与 `KEIL_TOOLS` 16 工具及动作表一致；`tests/keilCleanup.test.ts` 断言工具名 16 项一致、`agentRoles.ts` 使用同一份动态清单并含面板导航 `keilTree/checkpoints`。 |
| 3. 保留能力有测试或未验说明 | 通过 | 49 个 vitest 测试文件 / 361 通过 + 2 既有跳过；`tests/keil-ui.mjs` 10 项 PASS；Python Keil 驱动测试 19 passed / 0 failed；未实机项（真实 Keil/UVSOCK/目标板/窗口截图、断点命中事件、真实 `BS` 语法）在 `Docs/KeilDriverRefactor/README.md` 与 `stage3.md/stage4.md` 中列明。 |
| 4. §6 收口：除 `permissions.ts` 统一渲染外无业务层直接确认对话框；检查点/权限/工具装载/返回封套契约测试全部在测试面，文档齐备 | 通过 | `workspace.ts` 确认改走 `requestConfirm`；`main.ts` 仅保留 `setConfirmHandler` 渲染与窗口关闭提示两处 `showMessageBox`；`tests/keilCleanup.test.ts` 检查 `src/main` 其他文件不得含 `showMessageBox`；`checkpoints.test.ts`、`permissions.test.ts`、`toolGroups.test.ts`、`keilDriver.test.ts`、`keilBuild.test.ts`、`keilTools.test.ts`、`keilDebug.test.ts`、`keilCleanup.test.ts` 均在测试面；`Docs/KeilDriverRefactor/README.md` 与 `stage0.md`–`stage5.md` 齐备。 |

## 五、验证命令与结果

- `node node_modules/typescript/bin/tsc --noEmit`：通过（0 错误）。
- `node node_modules/vitest/vitest.mjs run`：49 个测试文件，361 passed / 2 skipped。
- `node tests/keil-ui.mjs`：10 项全部 PASS。
- Python Keil 驱动测试（uv Python 3.12 + 临时 pytest runner）：`passed=19 failed=0`。
- 清理：测试生成的 `services/keil_driver/__pycache__/*.pyc` 已删除；未改动用户未提交的 `main.ts`、`agentService.ts` 等文件的既有功能逻辑，仅在上述范围内做了兼容修改。

## 六、遗留问题

1. 未实机运行 Electron/Keil/UVSOCK/目标板：界面布局、确认弹窗渲染、KeilBar/截图等仅通过类型检查、静态断言与共享纯函数测试验证。
2. `keil_driver` 尚无断点命中/暂停事件；计划动作 `run` 只推进到 `running`（stage3 已记）。真实 UVSOCK `BS` 语法与事件采集待实机联调。
3. `src/ui/store.ts` 与 `RequestMap` 仍留有部分已不再被界面使用的旧 IDE 辅助函数/类型（如旧 `debug/control/startDebug` 流程），以及 `main.ts` 的旧 IDE 阻断清单；它们已无 UI 入口，调用会得到“当前版本已移除 IDE 工作区”错误，可在后续一并删除以进一步缩小类型面。
4. 设置页「恢复本页默认」不会重置全局权限档位；`KeilBar` 的自动连接门在无 Keil/UVSOCK 环境下会按驱动错误封套提示。
5. 无 pnpm/打包环境：未重新生成 `out/` 构建产物，发布包体积与安装版升级未验证。
