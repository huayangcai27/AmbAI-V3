# Keil 驱动层改造 · 阶段 0 记录

- 日期：2026-12-21
- 范围：基线快照 + 设计契约冻结（不改业务源码）
- 方案文档：`Docs/KeilDriverRefactor/AmbAI-Keil驱动层改造方案.md`（与 `C:\Users\Administrator\Documents\Trae-CN\ambai-keil-refactor\AmbAI-Keil驱动层改造方案.md` 同版复制）

## 1. 改前独立快照

| 项 | 值 |
|---|---|
| 快照目录 | `C:\Users\Administrator\Documents\Codex\2026-12-14\wo\outputs\AmbAI-Next-P4-Target-backup-20261221-stage0-keil-driver` |
| 文件数 | 1087 |
| 总字节 | 16,885,705（约 16.1 MB） |
| 完整性 | 与源目录逐文件 SHA256 比对：缺失 0、多余 0、哈希不一致 0；清单 `SNAPSHOT-MANIFEST.json`（152,511 字节） |
| 排除项 | `node_modules`、`out`、`local-data`、`runtime`、`.git`（均为依赖/构建产物/本地运行数据） |
| 与旧备份 `AmbAI-Next-P4-Target-backup-20261221` 的关系 | 独立新目录，不覆盖、不移动旧备份 |

用户已有未提交改动（已在快照中保留，后续改动前逐文件读取当前版本）：截图/看图链路相关 `src/main/screenCapture.ts`、`main.ts`、`agentService.ts`、`agentRoles.ts`、`preload.ts`、`desktop.ts`、`src/shared/agent.ts`、`src/shared/capture.ts`、`src/ui/public/capture.*`、`src/ui/agent/Composer*.tsx`、`session.ts`、`PlusDialog.tsx` 及对应测试；`native/` 不在本次范围。

旧模块删除方式：统一先移动到 `C:\Users\Administrator\Documents\Codex\2026-12-14\wo\outputs\AmbAI-Next-P4-Target-removed-20261221-keil-refactor\`（保持相对路径），不直接删除。

## 2. 阶段 0 冻结的契约

1. 状态机对外状态：`disconnected / ready / building / flashing / entering / debugging(running|paused) / exiting / error`（见方案 §2.3）。
2. 统一返回封套：`{ ok, error_code, message, next_actions, risk, state, data, diagnostics }`（方案 §6.4）；`ok` 为唯一成功判据；`error_code` 使用枚举；可恢复错误 `next_actions` 非空。
3. `risk` 枚举：`read_only / project_write / project_admin / debug_control / hardware_write / release`（方案 §6.2、§6.4）。
4. 权限动作表与项目规则文件 `.ambai/permissions.json`（version 1）schema（方案 §6.2）。
5. 检查点存储布局 `<store>/checkpoints/<taskId>/<roundId>/{manifest.json, files/...}` 与逐轮回滚语义（方案 §6.1）。
6. 工具分组：`base / analysis / edit / verify / hardware / project / release`（方案 §6.3）。
7. 最小命令集（方案 §2.4）：`status/connect/build/flash/enterDebug/exitDebug/run/pause/reset/step/setBreakpoint/clearBreakpoint/listBreakpoints/readVariable/readMemory/readRegisters`，不提供写内存、写寄存器、任意命令窗口命令。

## 3. 验收对照

- 保留/删除/新增清单：方案 §1.3 覆盖四目录与 `src/shared`；删除项均有替代或“无替代”说明。
- 状态表/命令表/错误码表/工具表一致：阶段 1 由 `services/keil_driver/schema.json`、`contract.py`、`state.py` 与 TS 类型共同固化，并以单测校验。
- 未确认项：方案 §7 共 11 项（含 5 项子项），均注明验证方法与边界。
- 本阶段无业务源码改动；旧 qa 产物与确认弹窗行为未变。
