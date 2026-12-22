# Keil 驱动层改造 · 阶段 1 记录

- 日期：2026-12-21
- 范围：Keil 驱动 sidecar（`services/keil_driver/`）+ §6 四项工程化补课的独立模块与契约、单测；不改现有调用点
- 方案：`Docs/KeilDriverRefactor/AmbAI-Keil驱动层改造方案.md` §5 阶段 1、§6.1-6.4
- 原则：全部为新增文件，未修改用户既有源码/未提交改动；旧确认弹窗、旧备份/SVN、旧 qa 产物不变

## 1. 新增文件

### 1.1 Keil 驱动 sidecar `services/keil_driver/`

| 文件 | 职责 |
|---|---|
| `__init__.py` | `DRIVER_VERSION="0.1.0-stage1"`、`PROTOCOL_VERSION=1` |
| `errors.py` | 23 个 `error_code` 枚举（13 个可恢复）、`RISK_LEVELS`、`VALID_STATES/SUBSTATES`、`DriverError` |
| `contract.py` | 统一封套构造器 `ok/fail/action/from_error`、`validate_envelope`；可恢复错误缺 `next_actions` 直接抛错 |
| `state.py` | `KeilStateMachine`：8 状态 + 子状态、命令守卫表、非法迁移抛 `STATE_CONFLICT` |
| `uvsock.py` | UVSOCK 帧编解码（32 字节小端头 `<IIIQQI`）、命令码、错误号 145/72/57、流式拆包 |
| `client.py` | UVSOCK 客户端：懒连接/空闲断开/串行请求/超时复位/`BS|BK|BL` 窗口校验、断点/变量/内存/寄存器/表达式白名单 |
| `builder.py` | `UV4.exe` 调用（`-b/-r/-cr/-c/-f -t<target> -j0 -o <log>`）、退出码映射、超时终止、隐藏窗口、环境净化、日志解析 |
| `uvprojx.py` | `.uvprojx` 只读解析：编码探测（UTF-8 BOM/UTF-8/GBK）、目标/分组/文件/配置/Flash 摘要，不写回 |
| `main.py` | JSON Lines stdio 服务、方法路由、状态机守卫、统一封套、异常不外泄 traceback |
| `schema.json` | 协议版本、7 组/8 状态/6 风险/23 错误码、16 个 `keil_*` 工具、21 个方法 |

### 1.2 共享契约与主进程模块（仅新增，未接入调用点）

| 文件 | 职责 |
|---|---|
| `src/shared/keilDriver.ts` | 状态/错误码/可恢复集合、`KeilResult<T>` 封套类型与结构校验 |
| `src/shared/permissions.ts` | 三档权限、18 个动作 `ACTION_TABLE`、动作模式匹配、规则文件常量 |
| `src/main/permissions.ts` | 规则文件加载/严格校验/保存、`decide()` 判定矩阵、`setConfirmHandler/ensureAllowed`、审计 |
| `src/shared/checkpoints.ts` | 检查点 manifest/记录/回滚结果类型 |
| `src/main/checkpoints.ts` | `record/commit/verify/list/rollback`、sha256 字节级校验、外部修改 `CHECKPOINT_CONFLICT`、回滚安全点 |
| `src/shared/toolGroups.ts` | 7 组 + 18 个面板、16 个 Keil 工具、`loadToolGroups(ctx)`、预算常量 |
| `src/main/toolGroups.ts` | `loadDriverSchema`、`validateToolCatalog`（schema 与 TS 表三方一致）、`loadForRound` |

### 1.3 测试

| 文件 | 覆盖 |
|---|---|
| `tests/test_keil_contract.py` | 封套构造/校验、枚举与 schema 一致、状态机守卫、无写内存/任意命令 |
| `tests/test_keil_uvprojx.py` | UTF-8/GBK/BOM、目标/分组、不写回、非法输入 |
| `tests/test_keil_driver.py` | 方法流程、JSON Lines 服务、帧编解码、表达式白名单、断点表解析、窗口错误号 |
| `tests/checkpoints.test.ts` | 写前记录失败中止、多轮逐轮回滚字节级一致（GBK/BOM/CRLF）、不依赖 SVN、外部改动检测、安全点 |
| `tests/permissions.test.ts` | 三档 × risk 矩阵、硬边界、任务当次只读、规则文件校验与损坏回退 `ask` |
| `tests/toolGroups.test.ts` | 分组清单与 schema 一致、场景装载、只读/复核不装载写/硬件、`TOOL_NOT_LOADED` |
| `tests/keilDriver.test.ts` | 封套类型守卫、可恢复错误判断 |

## 2. 验证结果（纸面/本地可运行项）

| 项 | 命令 | 结果 |
|---|---|---|
| TS 类型检查 | `node node_modules/typescript/bin/tsc --noEmit` | 通过（exit 0） |
| 阶段 1 vitest | `node node_modules/vitest/vitest.mjs run tests/checkpoints.test.ts tests/permissions.test.ts tests/toolGroups.test.ts tests/keilDriver.test.ts` | 4 文件 / 18 用例全部通过 |
| Python 测试 | 环境无 pytest，使用临时最小 runner（模拟 `pytest.raises/tmp_path/monkeypatch`）以 uv Python 3.12 运行 3 个 `test_keil_*.py` | 19 用例全部通过（修复 GBK 样本含中文后） |

未验项：未连真实 Keil/UVSOCK/UV4，未实机烧录或调试（按用户要求不做实机验证）。

## 3. 阶段 1 验收对照（方案 §5 阶段 1 纸面标准 1-10）

| # | 验收项 | 对照结果 |
|---|---|---|
| 1 | UVSOCK 帧头/命令码/错误号与参考一致，编解码往返测试 | `uvsock.py`：32 字节 `<IIIQQI` 小端、0x2000/0x200A/0x200B/0x2020/0x2028/0x5020；`test_uvsock_pack_unpack_and_stream` 覆盖往返与半包/粘包 |
| 2 | 状态机与迁移表一致，非法迁移固定错误码，互斥守卫单测 | `state.py` 8 状态 + 命令守卫；`test_state_machine_guards_and_transitions`：非 ready 调 build/flash/enterDebug、debugging 中调 build/flash 均 `STATE_CONFLICT` 且带 `next_actions` |
| 3 | builder 覆盖参数、退出码、超时、隐藏窗口、环境净化 | `builder.py` `run_uv4` 固定 `-t<target> -j0 -o <log>`，退出码 0/1 成功、2 错误、≥3 不完整、-1 超时；`CREATE_NO_WINDOW`；`sanitized_env` 剥离 `PYTHONHOME`；`test_builder_*` 覆盖 |
| 4 | client 懒连接/空闲断开/串行/超时复位/窗口校验/`status=0` 非成功 | `client.py`：`_connect` 懒建、空闲断开、单锁串行、`reset_connection`；`parse_breakpoint_table` 未知格式抛 `BP_PARSE_OR_REJECTED`；`test_window_errors_detect_codes`、`test_parse_breakpoint_table_and_errors` 覆盖 145/72 与未知格式 |
| 5 | uvprojx 只读解析、GBK/UTF-8 BOM 不破坏、不写回 | `uvprojx.py` 只读；`test_read_project_utf8_and_gbk`（UTF-8 与含中文 GBK 样本分别正确识别）与 `test_bom_and_targets` 覆盖；读前后字节一致 |
| 6 | 无任意命令窗口/写内存/写寄存器暴露 | schema 与 `METHOD_RISK` 仅含 16 个白名单工具；`test_tools_have_group_risk_action_and_no_write_memory`、`test_no_write_memory_or_arbitrary_command_methods` 断言不存在 |
| 7 | §6.4 全方法统一封套，枚举/可恢复/风险一致，无裸异常 | `main.py` 所有 handler 经 `contract.ok/fail`；`dispatch` 捕获异常转 `INTERNAL_ERROR`；`test_fail_envelope_requires_actions_for_recoverable_errors`、`test_ok_envelope_fields_and_json_safety`、`test_driver_flow_envelopes` 覆盖 |
| 8 | §6.1 检查点写前失败中止、逐轮回滚字节级一致、不依赖 SVN、外部改动检测与安全点 | `tests/checkpoints.test.ts` 4 用例覆盖上述全部，含 GBK/UTF-8 BOM/CRLF 文件与 `CHECKPOINT_CONFLICT`、`rollback-safety` 撤销回滚 |
| 9 | §6.2 三档 × risk 矩阵、硬边界优先、当次只读、规则文件严格校验与损坏回退 `ask` | `tests/permissions.test.ts` 覆盖；`loadRuleFile` 拒绝符号链接/超 64KB/未知字段并回退 `ask` |
| 10 | §6.3 分组与 schema 一致、无重名、每组有 risk/action、场景装载与 `TOOL_NOT_LOADED` | `tests/toolGroups.test.ts` 与 `main/toolGroups.ts::validateToolCatalog` 校验工具名/动作/风险/错误码/状态；复核与只读上下文不装载写/硬件工具 |

## 4. 与方案的偏差说明

- 工具预算常量取 `MAX_TOOLS_PER_ROUND=16`、`MAX_SCHEMA_BYTES=8192`（方案建议 12 / 4KB）：当前白名单共 16 个工具且工具 schema 精简，16/8KB 可容纳全量工具而不强制截断；按需装载规则与超预算截断逻辑已按方案实现，后续如需收紧仅改两个常量并跑 `toolGroups.test.ts`。

## 5. 与阶段 2 的衔接点

- `src/main/keilDriver.ts` 将 spawn `services/keil_driver/main.py`，复用 `src/shared/keilDriver.ts` 的封套校验。
- `src/shared/permissions.ts` 动作表将被 `workspace.ts`/`agentService.ts`/`keilTools.ts` 的确认路径引用。
- `src/main/checkpoints.ts` 将被 `agentChanges.apply` 在写盘前调用。
- `src/main/toolGroups.ts::loadForRound` 将被 `agentRoles.ts/agentService.ts` 用于本轮工具与提示词生成。
- `services/keil_driver/schema.json` 的 16 个工具是 `keilTools.ts` 白名单与 `agentRoles.ts` 工具枚举的唯一来源。
