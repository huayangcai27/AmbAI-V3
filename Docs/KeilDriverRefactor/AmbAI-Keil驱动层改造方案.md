# AmbAI Keil 驱动层改造方案

> 性质：**纸面推演稿**。只读分析现有源码与参考仓库，未实机验证、未运行构建、未修改任何现有工程文件。
> 对象工程：`C:\Users\Administrator\Documents\Codex\2026-12-14\wo\outputs\AmbAI-Next-P4-Target`
> 参考仓库：<https://github.com/xw1998/mdk_agent_mcp>（下称 `mdk_agent_mcp`，仅引用机制与代码位置，不照搬其全部工具）
> 日期：2026-12-21

---

## 0. 结论摘要

1. **去掉的**：GCC/CMake 构建执行路径、Renode 软件仿真、J-Link + GDB 调试与烧录、Monaco 编辑器、目标选项十页签、整个 IDE 形态；连同 `debug.ts`、`debugAccess.ts`、`jlink.ts`、`flash.ts`、`readback.ts`、`keilImages.ts`、`managed.ts`、`keilOptions.ts`、`language.ts` 及相关 UI/测试一并移除。
2. **保留的**：A宝 多角色 Agent（Codex CLI 隔离调用 + 结构化 JSON 协议 + 隔离副本验证 + 本地版本）、知识库/资料授权/工程规则、图片输入与截图看图、工程标准化/迁移/解析（含对旧 GCC/CMake 工程的**只读解析与迁移**，只是不再执行 GCC/CMake 构建）、SVN 与团队同步、测试中心/产品双固件回归（仅 AC5 执行链）/SIM-RTU/实物仪表测试/报文分析、资源中心、管理后台 `admin/`、设置中心。
3. **新增的**：Electron 主进程 `keilDriver.ts` + 常驻 Python sidecar `services/keil_driver/`，经由 **UV4.exe 命令行**（编译/清理/烧录）与 **UVSOCK TCP 协议**（调试会话、断点、变量、内存、寄存器）驱动本机 Keil µVision；A宝 新增受控的 `keil_*` 白名单工具；交互层新增只读工程树、构建日志、只读调试面板与 Keil 连接/操作工具条。
4. **关键约束**：Keil 必须开启 UVSOCK（`Edit → Configuration → Other → UVSOCK Enabled`，端口 4823，重启 Keil 生效，见参考 `README.md` L902-913）；A宝 仍不直接持有 shell/MCP/设备权限，所有 `keil_*` 工具由主进程鉴权、二次确认后经 sidecar 执行；调试观测尽量走 UVSOCK 结构化接口，命令窗口文本解析只作为驱动内部兜底并做窗口级校验，绝不直接暴露给模型。
5. **阶段 1 附带的工程化补课**（详见 §6）：改前快照与逐轮回滚（不依赖 Git/SVN）、统一权限模型（Ask/自动/完全访问三档 + 项目级规则文件）、工具按场景按需装载、工具返回统一结构化封套（`ok/error_code/next_actions/risk`，Keil 驱动层自设计起即按此返回）。四项随阶段 1 定义接口与验收，自阶段 2 起逐步接入既有流程。

---

## 1. 现状与目标架构对比

### 1.1 现状一句话

Electron 主进程（`src/main`）同时承载两种窗口角色 `ide` 与 `agent`（`src/main/workspace.ts` L150-155、`surfaces.ts`），渲染层分 `src/ui`（IDE：Monaco 编辑器、dockview 面板、目标选项十页签、J-Link/Renode 调试界面）和 `src/ui/agent`（A宝工作台）；`src/main/worker.py` 是**每次请求拉起一次**的只读分析子进程（stdin 一个 JSON、stdout 一个 JSON，`services/worker.py` L134-140），负责解析、迁移、标准化、SVD、回放、模拟；构建由 `build.ts` 直接调用 `UV4.exe`（AC5）或 CMake/Ninja/GCC，调试由 `debug.ts` 拉起 J-Link GDB Server（或连 Renode）再走 GDB MI2，烧录由 `flash.ts` 调用 `JLink.exe` 命令脚本并回读校验。

### 1.2 目标架构一句话

单一 Agent 窗口；`src/main` 只保留工程编排、Agent 调度、权限与工具白名单；构建/烧录/调试全部经新增的**长连接** Python sidecar `services/keil_driver` 转发给本机 Keil：编译/清理/烧录用 `UV4.exe -b/-r/-cr/-c/-f -t<target> -j0 -o <log>`，调试用 UVSOCK（127.0.0.1:4823）的 `UV_DBG_*` 命令；编辑与目标配置交回 Keil 界面，AmbAI 侧只读展示 Keil 解析结果。

```
┌──────────────────────────────── Electron 主进程 (Node/TS) ────────────────────────────────┐
│ 窗口/托盘(surfaces)  Agent 调度(agentService/agentRoles/agentCli)  验证链(agentVerify)     │
│ 工具白名单与确认(keilTools)  截图/图片(screenCapture/attachments)                            │
│ KeilDriver 客户端(keilDriver.ts)：spawn / 请求关联 / 事件广播 / 超时 / 重启 / 状态缓存       │
│ 只读分析仍走 worker.py（每次一进程，JSON stdin/stdout）                                      │
└───────────────┬──────────────────────────────────────────────────────────────┬─────────────┘
                │ stdio JSON Lines（长连接，请求 id + 异步事件）                 │ worker.py（按需）
                ▼                                                              ▼
┌──────────────── services/keil_driver（Python 3.12，常驻，单实例串行） ───────┐   services/*.py
│ main.py  JSON-RPC 路由 / 状态机 state.py / 参数校验                          │   inspect/migration/
│ builder.py  UV4.exe -b/-r/-cr/-c/-f, -o 日志, 退出码, 隐藏窗口, 通道自愈       │   standard/replay/svd…
│ client.py   UVSOCK 客户端（懒连接/空闲断开/命令串行/断线复位/窗口级校验）       │
│ uvsock.py   UVSOCK 帧编解码（32 字节头，小端）                                │
│ uvprojx.py  .uvprojx 只读解析（目标/分组/文件/配置/输出，编码安全）             │
└───────────────┬──────────────────────────────────────────┬──────────────────┘
                │ TCP 127.0.0.1:4823 (UVSOCK)              │ 子进程（隐藏窗口）
                ▼                                          ▼
        Keil µVision 5.x GUI（已开工程、UVSOCK 已启用）    UV4.exe -b/-r/-c/-f -t… -j0 -o <log>
        （调试会话、断点、变量、内存、寄存器、Flash Download）
```

### 1.3 保留 / 删除 / 新增清单

> 处置口径：**保留**=不改或仅随接口微调；**改造**=保留文件但职责收缩/接口更换；**删除**=文件移除，注明替代者；**新增**=目标架构需要的新文件。
> `src/shared` 虽不在用户点名的四个目录内，但类型契约决定主进程与 UI 能否编译衔接，故单列。

#### 1.3.1 `src/main`

| 文件 | 现状职责（源码依据） | 处置 | 替代 / 说明 |
|---|---|---|---|
| `main.ts` | Electron 入口、窗口与 IPC；`agentWindows/agentSnapshot/agentCapture` 截图（L375-382） | 改造 | 只保留 Agent 窗口与托盘；新增 Keil 驱动相关 IPC；截图保留并增加 Keil 窗口绑定 |
| `workspace.ts` | 巨型命令分发：打开/保存/草稿/语言/目标选项/构建/烧录/调试/迁移/SVN/公共工具（L286 起各 `case`；导入 `DebugSession` L32、`download/eraseMain` L36、`saveOptimization` L25、`managed` L26、J-Link L37） | 改造 | 删除 IDE 命令：`create/save/journal/recovery/draftCheck/language/keilOptimize/configure/probeList/debug/control/download/eraseMainFlash/debugReplay`；保留项目管理、标准化/迁移、SVN、公共工具、资料授权；构建/烧录/调试改走 `keilDriver.ts` |
| `build.ts` | 双路径构建：AC5 走 UV4（L359 起，L451 `-t… -j0 -o <log>.uv4`），GCC/CMake 走 `cmake/ninja/gcc`（`translateCommand` L125-175、`checkDraft` L178、`validateBuild` L331-338、`sourceHash` L274-285 含 GCC binaryDir）；`checkArmcc` 锁定 armcc V5.06u7（L18-19、L316） | 改造 | **只保留 UV4/AC5 路径**；删除 GCC/CMake 分支、`armclang` 分支、编辑器 `checkDraft` 单文件编译；保留 `build/validateBuild/configHash/checkKeilLog/diagnostics`；产物证据继续写 `Build` 记录 |
| `productBuild.ts` | IAP+APP 两段联编，共享一次授权/占用期（L7-54） | 保留 | 底层 `build()` 改 Keil-only 后自然生效；两段顺序仍由 `shared/keil.ts` 的 `productOrder` 决定 |
| `agentVerify.ts` | 隔离副本验证：构建→回放→模拟→Renode 启动（`boot` L139-180，L298-307 检查 `tools.gdb/renode`）；GCC 编译单元取自 `compile_commands.json`（L110-120） | 改造 | 删除 Renode 启动步骤与 GDB/Renode 依赖；删除 GCC 编译单元分支；保留 Keil 构建→产品/通用回放→SIM-RTU 模拟。调试上板确认改为显式 `keil_*` 工具+用户确认，不再在自动验证里连设备 |
| `agentRoles.ts` | 多角色提示词、JSON 协议、工具枚举（L39-55 仅页面导航 id）、`protocol` 声明“无法运行命令、修改文件、连接设备…”（L188）、`tool` 字段说明（L606-617）、图片输入（L352-383） | 改造 | 保留只读/复核/候选替换机制；在协议中增加“可提议 `keil_*` 白名单工具，由主进程校验并执行”；工具枚举增加构建/调试面板 id；`tool` 仍只允许可点开的 UI 面板 |
| `agentService.ts` | 任务调度；`trial` 隔离副本（L1928-1957）、`verify`（L1958-1976）、`apply`（L1977-2036）；`/mdk_guide` 离线说明（L1626-1635）；图片附件收集（L1658-1670） | 改造 | 保留调度/隔离/应用骨架；`verify` 不再含 Renode；新增 Keil 工具执行与确认环（读状态/构建/烧录/调试/断点/读值） |
| `agentCli.ts` | 隔离调用 Codex CLI：禁用 `shell_tool`/`view_image`/`computer_use`/MCP 等（L318-339），`mcp_servers={}`（L340-351）；`mdkdebug` 只作为离线说明目录（L646-652）；明确不把 MCP 交给模型（L667） | 改造 | 保留隔离配置与图片透传；离线说明改为新 Keil 工具手册（或保留原离线文档作参考并注明非执行入口） |
| `agentMcp.ts` | 以 stdio MCP 握手调用 `services/agent_mcp.py`，只有一个只读 `mdk_guide` 工具（L11-138） | 改造 | 改为/新增查询新 Keil 驱动工具清单与离线说明；仍然只读、不启动设备服务 |
| `platformCheck.ts` | 环境检查：GCC L13、CMake L14、Ninja L15、UV4 L26、Codex L56、clangd L57、J-Link/JLink.exe/Arm GDB L60-62、SVN L67-70 | 改造 | 删除 GCC/CMake/Ninja/clangd/J-Link/GDB/Renode 检查；新增 Keil 安装、UV4 可执行、DFP/Pack、UVSOCK 端口 4823 与开启状态的检查与指引 |
| `tools.ts` | 工具路径配置与子进程辅助（`Worker`、`detect`、`spawn` 封装） | 改造 | `ToolName` 去掉 `cmake/ninja/gcc/gdb/jlink/renode/clangd`，保留 `python/uv4/svn/codex`（见 `src/shared/types.ts` L78-89）；`Worker` 供 worker.py 继续使用 |
| `screenCapture.ts` | 屏幕/选区截图（`desktopCapturer` L34-46、`capture.html` 桥接） | 保留 | 扩展“Keil 窗口截图”与元数据（进程/窗口标题/时间），供 A宝 看图与留证 |
| `attachments.ts` | 附件解析、图片读取 | 保留 | 与截图通道配合 |
| `agentAnswer.ts` / `agentComparison.ts` / `agentFacts.ts` / `agentFactValues.ts` / `agentJobs.ts` / `agentKnowledge.ts` / `agentMemory.ts` / `agentSide.ts` / `agentTopic.ts` / `agentVerifiedCache.ts` / `agentArtifacts.ts` / `designReview.ts` / `taskContext.ts` / `taskTrace.ts` / `modelProgress.ts` / `modelSession.ts` / `newApi.ts` / `externalApi.ts` | A宝 多角色、话题、事实缓存、分项任务、侧边对话、记忆、模型账号、进度 | 保留 | 不改；仅 `agentVerify` 结果字段随验证链变化 |
| `agentChanges.ts` | 隔离副本、写入、本地 SVN 保存（`protect` L218-228、`apply` L253-291、`complete` L294-315；`writeVerified` 写前备份到 `backups/` L275-287） | 改造（保留本地 SVN 链路，新增检查点） | 写入前调用 `checkpoints.record`、写后 `commit`，提供不依赖 Git/SVN 的逐轮回滚（§6.1）；Keil 同时打开源码可能覆盖磁盘改动的风险见 §7 |
| `migration.ts` / `migrationCheck.ts` | 迁移会话、迁移后编译检查（`migration.ts` L7 引 `checkMigration`） | 保留 / 改造 | 迁移计划与副本流程不变；`migrationCheck` 的编译检查走 Keil-only `build()` |
| `handoff.ts` / `svn.ts` / `svnTeam.ts` / `store.ts` / `settings.ts` / `workspaceLocks.ts` / `files.ts` | SVN 交接、本地版本、团队同步、持久化、设置、工程占用锁、文件原子操作 | 保留 | `store.ts` 清理 IDE 偏好键（`desktop.ide`、`debugBoard/*` 等仅在旧路径使用） |
| `product.ts` / `productDelivery.ts` / `reports.ts` / `productReplay.ts` / `publicTools.ts` / `trace.ts` | 产品身份与发布、交付记录、回放/模拟/台架报告、公共工具、报文分析 | 保留（局部改造） | `productReplay.ts` 与 `services/product_replay.py` 同步去掉 GCC 执行链；`reports.ts` 的构建来源改 Keil 构建记录 |
| `projectDocs.ts` / `projectEvidence.ts` / `projectIndex.ts` / `projectMetrics.ts` / `projectResources.ts` / `projectRules.ts` / `resources.ts` / `sharedResources.ts` / `sheetContext.ts` / `materials.ts` / `learning.ts` / `inbox.ts` / `blueprint.ts` / `memoryConflict.ts` / `support.ts` / `review.ts` / `firmware.ts` / `dialogText.ts` | 资料、知识、指标、图纸上下文、蓝图、学习、收件箱、反馈、复盘、镜像解析 | 保留 | `projectMetrics.ts` L85 的 GCC→cmake 分支改只认 UV4；`firmware.ts` 的 `armImage/hexImage/hexRange` 继续服务构建产物、回归与交付校验 |
| `surfaces.ts` / `preload.ts` / `windowPreferences.ts` / `desktop.ts` | 窗口/托盘/自定义协议、预加载桥、窗口偏好 | 改造 | 移除 IDE surface、独立 IDE 窗口与“双模式”偏好，只保留 Agent 主窗口/托盘/启动恢复 |
| `debug.ts` | J-Link/Renode 调试会话：GDB MI2、`probeArgs`（L101-133）、`symbolCommands`（L167-178）、`DebugSession`（L180 起）、硬件断点/观察点（L458-543）、`start`（L555-611）、变量/内存/寄存器刷新（L762-885） | **删除** | 替代：`keilDriver.ts` + `services/keil_driver`（UVSOCK 调试、断点、变量、内存、寄存器）；只读观测 UI 见 §4 |
| `debugAccess.ts` | 调试内存访问、看门狗冻结、`locationExpression/conditionText/scalarBytes` | **删除** | 替代：sidecar `read_variable/read_memory/read_registers`；看门狗冻结改由 Keil 目标设置或代码处理（未确认，见 §7） |
| `jlink.ts` | `JLink.exe` 定位、探针枚举、芯片识别、速率/连接选择 | **删除** | 替代：Keil 工程内 Debug/Utilities 已配置的调试器（J-Link/CMSIS-DAP/ST-Link 等）由 Keil 自己连接；AmbAI 不再管理探针 |
| `flash.ts` | J-Link 擦除主区（`eraseMain` L37-49，`erase.jlink` 命令文件）、下载与保护范围、与 `keilImages/readback` 配合 | **删除** | 替代：Keil driver `keil_flash`（`UV4 -f`，Flash Download）；能力损失见 §7.4 |
| `keilImages.ts` | 产品双镜像/调试镜像的下载前核对（`productImages/debugImages`，依赖 `readback.expectedImage`） | **删除** | 替代：构建产物清单由 `build.ts` 的 `collect()` 产出；下载前核对改为 Keil Flash Download 自身配置+日志，可选调试态回读抽样 |
| `readback.ts` | J-Link 下载后回读校验（`expectedImage/memoryBytes/verifyImage`） | **删除** | 替代：Keil Flash Download 的擦/写/校验设置与日志；如需要，可在进入调试后用 `UV_DBG_MEM_READ` 抽样回读（列为可选，不计入首版验收） |
| `managed.ts` | 新建/配置 GCC/CMake 受管工程（`configure/parseProfile`） | **删除** | 替代：Keil 工程由 Keil 创建与维护；AmbAI 只读解析 `uvprojx`；“新建产品工程”模板只保留 Keil 模板（`services/platforms/f423/keil.txt`、`startup-keil.txt` 等） |
| `keilOptions.ts` | 目标选项页保存优化等级（`saveOptimization`，`workspace.ts` L25、L619） | **删除** | 替代：用户在 Keil `Options for Target` 自行修改；AmbAI 只读展示解析结果 |
| `language.ts` | 基于 clangd/compile_commands 的编辑器语言服务（L38-130） | **删除** | 替代：编辑交给 Keil；A宝 读源码走现有知识库/`projectIndex` |
| `src/main/keilDriver.ts` | — | **新增** | sidecar 进程管理、JSON Lines 请求/响应、异步事件（状态/日志）、取消与超时、崩溃重启、状态缓存；对 `workspace`/`agentService` 暴露 `keilStatus/build/flash/enterDebug/exitDebug/setBreakpoint/readVariable/...` |
| `src/main/keilPlan.ts` | — | **新增** | 调试计划执行器：校验计划（沿用 `shared/debugPlan.ts` 白名单思路）→ 请求用户确认 → 调 driver → 采集暂停现场 |
| `src/main/keilTools.ts` | — | **新增** | A宝 工具白名单：工具名→driver 方法映射、参数校验、会话前置条件、审计记录；权限判定委托 `permissions.ts`（§6.2），返回统一封套（§6.4） |
| `src/main/checkpoints.ts` | — | **新增** | 改前快照与逐轮回滚：`record/commit/list/rollback`，存于 `store.folder(p)/checkpoints/...`，不依赖 Git/SVN（§6.1） |
| `src/main/permissions.ts` | — | **新增** | 统一权限判定：Ask/自动/完全访问三档 + 项目级规则文件 `.ambai/permissions.json` + 硬边界/任务当次限制，替代散落单点确认（§6.2） |
| `src/main/toolGroups.ts` | — | **新增** | 工具按场景分组与装载器：根据任务意图、工程、角色、当前状态生成本轮装载的工具子集与提示词片段（§6.3） |

#### 1.3.2 `src/shared`（契约层，随主进程同步改造）

| 文件 | 处置 | 说明 |
|---|---|---|
| `types.ts` | 改造 | `ToolName`（L78-89）收缩；`DebugSnapshot`（L326-356）的 `mode: "jlink"\|"renode"`、`status: starting/running/paused/closing/closed` 改为 Keil 会话视图（见 §2.4）；`DebugOptions/DebugView`（L363-379）去探针参数/内存写；`Request` 的 `debug/control/download` 换为 `keil*` 系列 |
| `debugPlan.ts` | 改造 | `DebugPlan.mode` 改为 `"keil"`；`run` 动作仍限定“文件+行号+≤8 个只读 watch”，不携带地址/命令文本；执行由 `keilPlan.ts` 完成 |
| `keil.ts` | 保留 | `firmwareRole/productOrder/keilView` 继续用于 IAP/APP 顺序与目标展示 |
| `target.ts` | 改造 | 目标配置只读展示；`backend` 仍可识别 AC5/AC6/GCC 供迁移解析，但可执行目标仅 AC5（与现 `keilView` 一致） |
| `registers.ts` | 保留 | `isWatch` 表达式白名单用于 watch/变量校验 |
| `keilDriver.ts` | **新增** | 驱动请求/响应/事件/错误码/状态枚举类型，以及统一返回封套 `KeilResult<T>`（`ok/error_code/message/next_actions/risk/state/data/diagnostics`，§6.4），供主进程与渲染层共用 |
| `permissions.ts` | **新增** | 权限档位（`ask/auto/full`）、动作表、`risk` 等级、`next_actions` 项类型、项目规则文件 JSON schema（§6.2、§6.4） |
| `checkpoints.ts` | **新增** | 检查点/轮次/回滚请求与记录的共享类型（§6.1） |
| `toolGroups.ts` | **新增** | 工具分组、场景名与 `ToolSpec` 类型，与 `keil_driver/schema.json` 单一来源对齐（§6.3） |
| 其余 `agent.ts/agentChanges.ts/agentKnowledge.ts/attachments.ts/blueprint.ts/capture.ts/contextUsage.ts/inbox.ts/learning.ts/materials.ts/modelRates.ts/product.ts/productReplay.ts/projectDocs.ts/projectMetrics.ts/publicTools.ts/review.ts/rounds.ts/settings.ts/sharedResources.ts/support.ts/svn.ts` | 保留 | 仅 `productReplay.ts` 去掉 GCC 文案/分支，其余不动 |

#### 1.3.3 `src/ui`

| 文件 | 现状职责 | 处置 | 替代 / 说明 |
|---|---|---|---|
| `index.tsx` | IDE 入口：Header、`DebugPlanBar`、`Workspace`、`Status`、Dialogs | **删除** | 单一入口改为 `src/ui/agent/App.tsx`；`index.html` 只挂 Agent |
| `Workspace.tsx` | dockview IDE 布局与面板注册（editor/project/output/history/symbols/breaks/inspector/watch/memory/registers/assembly/stack，L20-190） | **删除** | 替代：Agent 内新增只读面板（见 §4） |
| `Editor.tsx` / `monaco-nls.d.ts` | Monaco 编辑器、C/C++ hover/completion、`MonacoEnvironment` | **删除** | 编辑交给 Keil；`package.json` 移除 `monaco-editor` |
| `TargetPages.tsx` / `target-options.css` | 目标选项十页签（器件/目标/输出/清单/用户/C/C++/汇编/链接/调试/工具） | **删除** | 配置交给 Keil；需要展示时只读摘要放在工程树/“固件与目标”页 |
| `ProjectItems.tsx` / `ProjectItems` 样式 | 目标选项窗口、文件/分组项交互、J-Link 设置入口 | **删除** | 只读工程树替代 |
| `Panels.tsx` | IDE 面板集合与文件树菜单 | **删除** | 只读工程树 + 构建日志/调试面板替代 |
| `commands.tsx` | IDE 菜单、工具栏、快捷键命令 | **删除** | 新 `KeilBar` 只保留 6 个动作与连接状态（见 §4） |
| `quickDebug.ts` | IDE 一键构建+下载+调试（J-Link/Renode） | **删除** | Keil driver 的 `build → flash/debug` 显式动作替代 |
| `DebugPlan.tsx` / `debug-plan.css` | 旧调试计划条（`shared/debugPlan.ts`，jlink/renode） | **删除** | 新 `agent/DebugSessionPanel.tsx` + 改造后的 `shared/debugPlan.ts` |
| `Inspect.tsx` / `inspect.css` | IDE 调试检查器（变量、寄存器、内存、调用栈，绑定 `DebugSnapshot`） | **删除** | 新只读调试面板（driver 直读）或 Keil 自身窗口+截图 |
| `Dialogs.tsx` | 模态宿主（复用 `ReviewContent`、`SystemViewer`、`TraceReader`、`BenchForm` 等） | 改造 | 移除目标选项/J-Link/旧调试相关对话框，保留复盘、报文、图纸、系统查看、测试等共享弹窗 |
| `store.ts`（ui 根） | 渲染层全局 store（`useIDE` 被 Agent 大量引用） | 改造 | 保留 `p/host/records/busy/error/modal/confirm` 等共享状态；移除编辑器文档、草稿、布局、语言、调试快照轮询；重命名可选，但需同步 agent 引用 |
| `components/JLinkSettings.tsx` | J-Link 探针设置 | **删除** | 无替代（探针配置在 Keil） |
| `components/KeilDialog.tsx` / `KeilDialog.css` | 目标选项字段弹窗（grep 仅见目标页相关引用） | **删除** | 只读信息用普通面板展示 |
| `ProjectMenu.tsx` | IDE 工程树右键菜单（仅 `Panels.tsx` 引用） | **删除** | 新只读树不提供写操作菜单 |
| `public/popout.html` | IDE 面板弹出窗 | **删除** | 单窗口 + 右侧面板可折叠 |
| `Bench.tsx` / `components/CheckTable.tsx` / `Versions.tsx` / `SvnTeam.tsx` / `Review.tsx` / `Trace.tsx` / `TracePlot.tsx` / `SystemViewer.tsx` / `components/Button.tsx` / `components/Controls.stories.tsx` | 测试中心/回放/台架表单、版本管理、SVN 面板、复盘、报文读取、SVD 只读视图、基础控件 | 保留 | 已被 `src/ui/agent/Tools.tsx`（L4-6）与 `Dialogs.tsx`（L28-36）复用；去掉依赖旧 store 的 IDE 分支即可 |
| `language.ts` / `clipboard.ts` / `Icon.tsx` / `theme.ts` / `skin.ts` | 文案/剪贴板/图标/主题 | 保留（精简） | IDE 中英切换随 IDE 删除；Agent 固定中文，保留 `tr/english` 兼容共享组件 |
| `bootstrap.ts` / `index.html` | 启动引导（当前含 Monaco 中文资源加载等） | 改造 | 去掉 Monaco 资源与 IDE 路由，直接进入 Agent |
| `main.css` / `modern.css` / `ide-switch.css` / `project-items.css` | IDE 专属样式 | **删除** | 仅保留 Agent/共享组件样式 |
| `agent/App.tsx` | Agent 主工作台：项目选择、通用工具、任务对话（L221-440 等） | 改造 | 去掉“在 IDE 打开当前工程/IDE 窗口选项”入口（L511、`WorkbenchTools.tsx` L72-80）；接入 `KeilBar`/只读工程树/构建日志入口 |
| `agent/WorkbenchTools.tsx` | IDE 切换/独立显示/面板折叠（L67-89） | 改造 | 移除 IDE 按钮与相关菜单，保留面板折叠 |
| `agent/Composer.tsx` | 附件、窗口/选区截图入草稿（L268-325）、添加菜单（L361-388：文件/截图/目标/计划/绘图/资料/原理图/手册/日志） | 改造 | 增加“Keil 窗口截图”；保留图片输入与看图全链路 |
| `agent/Device.tsx` | 调试计划面板：当前只能填写计划并 `switchMode` 到 IDE 让人审批（L52-56） | 改造 | 改为在 Agent 内直接执行：校验计划→展示目标/动作/watch→用户确认→`keilPlan` 调 driver→回显暂停快照 |
| `agent/Tools.tsx` / `agent/toolItems.ts` | 工具面板路由与清单（`toolItems.ts` L3-57 五组） | 改造 | 新增“构建日志”“Keil 工程树（只读）”“调试会话”入口（可并入“当前任务/验证与发布”组）；“调试计划”保留 id `device`；“固件与目标”去掉编辑入口 |
| `agent/TaskPanels.tsx` / `TaskDesk.tsx` / `TaskRail` / `Conversation.tsx` / `Assistant*.tsx` / `Companion.tsx` / `SideChat.tsx` / `Planning.tsx` / `JobPlan.tsx` / `Knowledge.tsx` / `MemoryBook.tsx` / `Learning.tsx` / `Materials.tsx` / `Standard.tsx` / `standardScan.ts` / `Engineering.tsx` / `Project*.tsx` / `ProductCopies.tsx` / `MigrationPreview.tsx` / `ResourceCenter.tsx` / `PublicTools.tsx` / `Settings*.tsx` / `Preferences.tsx` / `Account.tsx` / `Inbox.tsx` / `Assistant*.tsx` / `CenterPage.tsx` / `WorkspaceStart.tsx` / `Studio.tsx` / `Sketch.tsx` / `PlusDialog.tsx` / `AskFinding.tsx` / `CheckAdvice.tsx` / `ArtifactIndex.tsx` / `Auxiliary.tsx` / `session.ts` / `personal.ts` / `taskInsights.ts` / `ComposerIcon.tsx` | 对话、任务、知识库、资料、标准化/迁移、资源中心、公共工具、设置、账号、收件箱、画板等 | 保留 | 非 IDE 能力，除被点名的入口（IDE 切换、目标编辑、旧调试引用）外不动 |
| `agent/KeilBar.tsx` | — | **新增** | 连接状态灯（未连接/已连接/编译中/调试中/异常）、目标选择（只读）、编译/重建/清理/烧录/进入调试/退出调试、确认对话框入口 |
| `agent/KeilTree.tsx` | — | **新增** | 只读工程树：目标、分组、源文件、RTE 组件、输出产物、只读目标摘要（器件/工具链/Flash 区间/调试器），数据来自 Keil 解析 |
| `agent/BuildLog.tsx` | — | **新增** | 构建日志与诊断列表（Keil `.uv4`/日志原文 + 结构化诊断），带时间、目标、退出码、警告/错误计数 |
| `agent/DebugSessionPanel.tsx` | — | **新增** | 只读调试会话面板：状态/停止原因/PC/调用栈（可得时）、断点列表、watch 变量、寄存器、内存块；运行控制按钮带状态守卫与确认；不提供写内存/写寄存器/任意命令输入；错误按统一封套的 `error_code/next_actions` 展示 |
| `agent/Checkpoints.tsx` | — | **新增** | 任务检查点与逐轮回滚面板：列出每轮修改的文件/前后 digest/时间/关联验证结果，支持“回滚到本轮之前”，二次确认并展示回滚前反向安全点（§6.1） |
| `src/ui/agent/agent.css` 等 | 现有样式 | 改造 | 新增面板样式；删除 IDE 样式后统一到 Agent 主题 |

#### 1.3.4 `services/`

| 文件 / 目录 | 现状职责（源码依据） | 处置 | 替代 / 说明 |
|---|---|---|---|
| `worker.py` | 单次请求分发（L58-131：`environment/library/svnTeam/svd/catalog/simulationInputs/hostCheck/productReplay/pointTable/projectCreate/schematic/standard/productDraft/productStage/migration*/copy*/inspect/fingerprint/inventory/ports/replay/bench/simulation/find`），stdin/stdout JSON（L134-140） | 改造 | 保留；删除 `simulationInputs`（Renode 虚拟输入）；`environment` 依赖检查去掉 unicorn 等仿真项（若回放仍需 unicorn 则保留并注明仅回放用） |
| `project.py` | 只读解析 Keil 与 CMake 工程：`parse_keil` L386、`cmake_groups` L512、`gcc_options` L540、`parse_gcc` L595、`inspect` L710、`fingerprint` L775、Keil RTE 组件 L133、目标选项解析 L160-336 | 保留（Keil 部分为主） | 继续提供工程树/身份/指纹；GCC/CMake 解析仅供标准化/迁移的输入核对，不再驱动构建 |
| `migration.py` / `migration_session.py` / `migration_layout.py` / `migration_keil.py` / `migration_cmake.py` / `migration_aux.py` / `migration_aux_4660.json` | 迁移预览/应用/检查/恢复；`migration_keil.rewrite_keil` L160 改 Keil 目标与调试索引；`migration_cmake` 同步 CMake 声明；`migration_layout` 映射 | 保留 | 迁移仍可能以 GCC/CMake 工程为**源**生成 Keil 副本，属于“工程标准化/迁移”保留能力 |
| `standard.py` / `firmware_check.py` / `build_inputs.py` / `cmake_image.py` / `product.py` / `product_stage.py` / `project_create.py` / `recipe.py` / `protection.py` / `pack_catalog.py` / `svd.py` | 结构检查与固件检查（`standard.py` L200 有 GCC 后端分支；`firmware_check._gcc_region` L234）；构建输入扫描；CMake 镜像解析；产品草稿/副本；新建工程与模板；保护副本；Pack 目录；SVD 解析 | 保留（源模板/解析） | 解析与标准化/迁移能力保留；`product_stage.py` L54 的编译器限制仍接受 GCC/AC5 作为**源工程复制**；新建产品工程模板只保留 Keil 版本；构建输入不再纳入 GCC/CMake 构建文件作为执行依赖 |
| `product_replay.py` / `replay4660.py` / `replay4545.py` | 产品双固件回归；`replay4660.py` 用 unicorn 指令级回放（L11、L81-83，支持 `chain in ("AC5","GCC")`） | 改造 | 保留 AC5 执行链；去掉 GCC 链（`product_replay.py` L21、`replay4660.py` L82-83） |
| `protocol.py` / `trace_benchmark.py` 等 | Modbus 分帧、SIM-RTU/台架回放 | 保留 | 协议级模拟，与 Renode 无关 |
| `attachments.py` / `schematic.py` / `electrical.py` / `sheet_archive.py` / `sheet.js` / `konium.cjs` / `point_table.py` / `host_check.py` / `library_svn.py` / `svn_team.py` | 附件解析、原理图/电气/图纸、点位表、宿主自检、资源库/团队 SVN | 保留 | 不在本次范围 |
| `agent_mcp.py` | 离线 `mdk_guide` 只读说明（校验本机 mdkdebug SHA，不启动服务） | 保留 / 改造 | 改成新 Keil 工具离线说明书，或保留作参考文档；仍不连接设备 |
| `platforms/at32f423cct7.repl` / `platforms/devices.py` / `platforms/uart.py` / `platforms/rs485.py` / `model_input.py` | Renode 虚拟平台描述、虚拟外设模型、UART/RS485 桥、虚拟设备初始输入 | **删除** | 无替代（去掉 Renode 软件仿真）；`worker.py` 移除对应 op |
| `platforms/f423/arm-none-eabi.cmake` / `gcc.txt` / `startup-gcc.txt` | GCC 工程模板与启动代码 | **删除**（待核对引用后） | 无替代；新建工程仅用 Keil 模板。其余 `keil.txt/startup-keil.txt/layout.txt/master.txt/slave.txt/storage.txt/upgrade.txt/watchdog.txt/fifo.txt/log.txt/iap-lock.json` 保留（被 `recipe.py`/`project_create.py` 引用） |
| `services/keil_driver/`（新增目录：`__init__.py`、`main.py`、`state.py`、`uvsock.py`、`client.py`、`builder.py`、`uvprojx.py`、`errors.py`、`contract.py`） | — | **新增** | 常驻 Keil 驱动 sidecar（详见 §2）；所有方法统一返回封套 `{ok, error_code, message, next_actions, risk, state, data, diagnostics}`（`contract.py`/`errors.py`，§6.4）；只依赖 Python 3.12 标准库（如需 `pyelftools` 解析 `.axf`，复用工程已有 Python 环境依赖） |
| `services/keil_driver/schema.json`（或 `tools.py` 内常量） | — | **新增** | 驱动方法/参数/返回/错误码/`risk` 等级及对应权限 action 的机器可读清单，并带工具分组标签（`group`）供 `toolGroups.ts` 按场景装载与离线说明书生成（§6.3、§6.4） |

#### 1.3.5 `tests/`

| 文件 | 测什么 | 处置 | 说明 |
|---|---|---|---|
| `tests/debug.integration.ts` | `DebugSession`（J-Link/Renode + GDB） | **删除** | 被新 `keilDriver`/`keilPlan` 测试替代 |
| `tests/jlink.test.ts` | J-Link 探针/芯片逻辑 | **删除** | 无替代 |
| `tests/probe.integration.ts` / `tests/probe-ui.mjs` | 探针连接、下载前核对（`DebugSession` + `readback.expectedImage`） | **删除** | J-Link 专用；下载核对改由 Keil 设置/日志与可选回读验证 |
| `tests/editor.mjs` / `tests/project-items.mjs` / `tests/layout.mjs` / `tests/menu-states.mjs` / `tests/classic-ui.mjs` / `tests/workspace-ui.mjs` / `tests/dual-mode.mjs` | Monaco 编辑器、目标选项文件项、IDE 布局、IDE 菜单、经典界面、IDE 工作区、IDE/Agent 双模式 | **删除**或改写 | 这些界面不再存在；如保留，仅保留“单窗口 Agent”回归 |
| `tests/language.integration.ts` / `tests/ui-language.mjs` | IDE 中英文切换与恢复 | **删除**（或简化为 Agent 中文回归） | Agent 固定中文 |
| `tests/inspect.integration.ts` / `tests/inspect-ui.mjs` | IDE 调试检查器与 `DebugSnapshot` | 改造 | 改为 Keil 会话只读面板/驱动返回值回归 |
| `tests/debugPlan.integration.ts` / `tests/debugPlan-ui.mjs` | 旧的调试计划（jlink/renode） | 改造 | 改为 Keil 调试计划（计划白名单、确认、状态守卫） |
| `tests/build.integration.ts` / `tests/buildInputs.test.ts` / `tests/standardBuild.test.ts` | 构建集成、构建输入、标准工程构建（含 GCC/CMake/AC5） | 改造 | 删除 GCC/CMake/translate 用例，保留 UV4/AC5 与双目标联编、输入指纹用例 |
| `tests/core.test.ts` | 核心工具（含 `debug.ts` 的 `fields/probeArgs/sourceLine/debugFile/symbolCommands`） | 改造 | 移除 `debug.ts` 导入；保留 `files/reports` 等 |
| `tests/agentVerify.test.ts` / `tests/agentVerify.integration.ts` | Agent 验证链（含 Renode/GCC） | 改造 | 去 Renode/GCC；断言“构建→回放(AC5)→模拟”与 Keil 工具审计 |
| `tests/agentRoles.test.ts` / `tests/agentCli.test.ts` / `tests/agentMcp.test.ts` / `tests/agent-guide-ui.mjs` | 角色协议、隔离调用、离线说明书 | 改造 | 同步新工具协议与说明书清单；仍断言不把 MCP/设备交给模型 |
| `tests/agentImageFlow.test.ts` / `tests/capture.test.ts` | 截图与图片输入链路 | 保留并扩展 | 增加 Keil 窗口截图与元数据用例 |
| `tests/smoke.mjs` / `tests/desktop.mjs` / `tests/windows.mjs` / `tests/encoding-ui.mjs` | 桌面冒烟、窗口、编码界面 | 改造 | 去掉 IDE/Monaco/双窗口断言，保留单窗口与编码读写回归 |
| `tests/agent*.mjs/.ts/.tsx`（`agent-ui`、`agent-layout`、`agent-topic-ui`、`agent-side-ui`、`agent-close`、`agent-correction`、`agentAnswer`、`agentChanges.integration`、`agentComparison`、`agentDispatchUi`、`agentFacts`、`agentFactValues`、`agentIdentity`、`agentJobs`、`agentKnowledge`、`agentRouting`、`agentSide`、`agentTopic`、`agentVerifiedCache`、`attachments`、`factIntegration`、`factNotebook`、`factNotesUi`、`inbox`、`learningReview`、`modelProgress`、`taskInsights`等） | A宝 多角色/任务/知识/图片/附件 | 保留 | 与 IDE 无关；断言随协议小幅调整 |
| `tests/bench-ui.mjs` / `simulation-ui.mjs` / `trace-ui.mjs` / `review-ui.mjs` / `retrieve-ui.mjs` / `firmware-ui.mjs` / `gates-ui.mjs` / `standard-ui.mjs` / `composer-plan-ui.mjs` / `svn*.mjs` / `v1-*.mjs` / `v1-admin.mjs` / `qa31.test.ts` / `composer-plan-ui.mjs` | 测试中心/模拟/报文/复盘/检索/固件/门禁/标准化/输入框/SVN/管理后台 | 保留（微调） | `simulation-ui.mjs` 去掉 Renode 依赖断言；`firmware-ui` 若依赖目标选项页则改为只读摘要 |
| `tests/test_services.py` / `test_migration.py` / `test_standard.py` / `test_firmware_check.py` / `test_product.py` / `test_product_stage.py` / `test_protection.py` / `test_migration_aux` 相关 | Python 解析、迁移、标准化、产品副本 | 保留（调整） | GCC/CMake 解析用例保留为“只读解析/迁移输入”，删除对 GCC 构建的假设 |
| `tests/test_keil_driver.py` / `tests/test_keil_uvprojx.py` / `tests/test_keil_contract.py` / `tests/keilDriver.test.ts` / `tests/keilBuild.test.ts` / `tests/keilProject.test.ts` / `tests/keilPlan.test.ts` / `tests/keilTools.test.ts` / `tests/checkpoints.test.ts` / `tests/permissions.test.ts` / `tests/toolGroups.test.ts` / `tests/keil-ui.mjs` / `tests/fixtures/keil_logs/*` | — | **新增** | 覆盖状态机、帧编解码、UV4 退出码/日志解析、uvprojx 只读解析、断点/寄存器文本解析（录制样本）、统一返回封套（每个错误码/风险等级，§6.4）、检查点逐轮回滚（§6.1）、权限三档/规则文件/硬边界（§6.2）、工具按场景装载与白名单（§6.3）、计划白名单、单窗口 UI 回归；可用参考仓库 `tests/mock_uvsock_server.py` 的思路做本地假 UVSOCK 服务（纸面阶段不运行） |
| `tests/agentCli.fake.cs` / `agentCli-fixture.mjs` / `support.*` / `v1-*.py` / `attachments-fixture.py` | 测试辅助与 Python 工具脚本 | 保留 | `v1-*` 中探针/安装相关脚本按是否依赖 J-Link/GCC 清理（`v1-probe.ts` 属 J-Link 探针验证，删除或改为 Keil 驱动自检） |

---

## 2. 新架构

### 2.1 进程模型

| 进程 | 技术 | 生命周期 | 职责 | 与现有代码的关系 |
|---|---|---|---|---|
| Electron 主进程 | Node/TS（现有） | 应用全程 | 窗口/托盘、Agent 调度、文件/授权/确认、KeilDriver 客户端、事件广播 | `main.ts`、`workspace.ts`、`agentService.ts`、新增 `keilDriver.ts/keilTools.ts/keilPlan.ts` |
| `worker.py` 分析子进程 | Python 3.12（现有） | 每次请求一进程 | 工程解析/指纹、迁移、标准化、SVD、回放/模拟/台架、附件/图纸 | 保持不变 |
| `keil_driver` sidecar | Python 3.12（新增） | **常驻**，按需启动（首次 Keil 操作或启动时），空闲 N 分钟或应用退出时结束 | UVSOCK 会话与 UV4 子进程管理、状态机、错误诊断、日志转发 | 新增 `services/keil_driver/`；`src/main/keilDriver.ts` spawn |
| Keil µVision GUI | 用户本机 | 用户/驱动拉起 | 工程窗口、调试会话、Flash Download；UVSOCK 插件监听 127.0.0.1:4823 | 用户可见；编辑与目标选项在此完成 |
| `UV4.exe` 子进程 | Keil 命令行 | 每次构建/清理/烧录一次 | `-b/-r/-cr/-c/-f` 执行，`-o` 写日志；隐藏窗口 | 替代 `build.ts` 现有 UV4 调用与 `flash.ts` |

要点：
- **为什么常驻**：UVSOCK 是长连接会话，调试态、命令窗口输出缓冲、连接复位状态都在进程内；且需一个串行队列避免并发命令穿插（参考 `client.py` L93-130 的连接缓存与锁，L155-185 的 `_request` 串行化）。现有 `worker.py` 一次一进程的模型不适合。
- **单实例**：一个 sidecar 对应一个应用实例；若用户多开 AmbAI，可用类似参考 `guard.EndpointGuard` 的文件锁互斥同一 4823 端口（参考 `client.py` L113-116 说明多实例会互相穿插命令），或直接拒绝第二实例的 Keil 操作并提示。
- **工程占用**：沿用 `workspaceLocks.ts`，同一工程在同一时刻只允许一个构建/烧录/调试/迁移操作；调试会话期间禁止构建/烧录/切换目标/切换工程（除非先退出调试）。
- **启动方式**：与 `agentMcp.ts` L43-49 相同的隔离习惯：`python -I -B -X utf8 main.py`，`windowsHide: true`，`cwd` 为 `services/`，环境仅白名单（`SystemRoot/WINDIR/.../PATH`），不继承用户凭据。

### 2.2 通信方式

**主进程 ↔ sidecar：stdio JSON Lines（UTF-8）**

```jsonc
// 主进程 -> sidecar（请求）
{"id": 17, "method": "build", "params": {"project": "…\\Demo.uvprojx", "target": "APP", "action": "rebuild"}}
// sidecar -> 主进程（响应；与请求 id 对应；统一封套见 §6.4）
{"id": 17, "ok": true, "error_code": null, "message": "", "next_actions": [], "risk": "project_write",
 "data": {"exitCode": 0, "warnings": 2, "logPath": "…", "diagnostics": []}, "state": "ready"}
{"id": 18, "ok": false, "error_code": "KEIL_NOT_RUNNING", "message": "无法连接 UVSOCK（127.0.0.1:4823）",
 "next_actions": [{"code": "enable_uvsock", "label": "在 Keil 开启 UVSOCK 并重启", "tool": null}],
 "risk": "debug_control", "state": "disconnected",
 "data": {"guidance": "Edit → Configuration → Other → 勾选 UVSOCK Enabled，端口 4823，重启 Keil"}}
// sidecar -> 主进程（异步事件，无 id）
{"event": "state", "state": "debug_paused", "detail": {"reason": "breakpoint-hit", "pc": "0x08001234"}}
{"event": "log", "kind": "build", "target": "APP", "text": "…"}
{"event": "log", "kind": "debug", "text": "…"}
```

- 请求串行由 sidecar 内部队列 + 状态机守卫双重保证；主进程维护 `pending: Map<id, {resolve, reject, timer, abort}>`，取消时向 sidecar 发 `{"id":n,"method":"cancel","params":{"requestId":m}}`。
- **通知不做静默截断**：构建日志以事件流式回传并落盘到构建记录目录；单条日志事件 ≤64KB 分片。
- **超时分层**：主进程传输超时（请求级，见 §2.5）略大于 sidecar 内部执行超时，避免双杀；sidecar 在响应里返回结构化错误码与可操作指引。
- **统一返回封套**：sidecar 的每个成功/失败结果都带 `ok / error_code / message / next_actions / risk / state / data`（可附 `diagnostics`），`ok` 是唯一成功判据，不凭 UVSOCK `status=0` 或文本猜测；主进程传输层错误（超时/崩溃/断连）也归一成同一封套。字段定义、`error_code`/`next_actions`/`risk` 枚举与裁剪规则见 §6.4。
- **协议版本**：`startup` 握手返回 `{protocol: 1, driverVersion, uvsockVersionHex, keil:`；主进程检查协议版本，不兼容拒绝启动。

**sidecar ↔ Keil：两条通道**

1. **UVSOCK（TCP 127.0.0.1:4823）**：帧结构 32 字节头（`m_nTotalLen(4)/m_eCmd(4)/m_nBufLen(4)/cycles(8)/tStamp(8)/m_Id(4)`，小端，数据区随命令码），参考 `mdkdebug/uvsock.py` L7-19；关键命令码：`UV_GEN_GET_VERSION 0x0001`（L29）、`UV_DBG_ENTER 0x2000`（L55）、`UV_DBG_START_EXECUTION 0x2002`/`UV_DBG_STOP_EXECUTION 0x2003`/`UV_DBG_RESET 0x2005`/单步 `0x2006-0x2009`、`UV_DBG_CALC_EXPRESSION 0x200A`（L66）、`UV_DBG_MEM_READ 0x200B`（L67）、`UV_DBG_EXEC_CMD 0x2020`（L80）、`UV_DBG_READ_REGISTERS 0x2028`（L85）、命令输出通道 `UV_DBG_CMD_OUTPUT 0x5020`（L90）。参考实现里可直接对照的客户端方法（`mdkdebug/client.py`）：懒连接/空闲断开 `_ensure_connected` L135、串行请求 `_request` L155、断线复位 `reset_connection` L187、版本 `get_version` L256、表达式 `calc_expression` L319、读变量 `read_variable` L338、读内存 `read_mem` L407、进入/退出调试 `enter_debug` L808 / `wait_debugging` L863 / `exit_debug` L882、命令窗口 `exec_command` L889 / `exec_command_checked` L942、断点表解析 `parse_breakpoint_table` L971、`set_breakpoint` L1051 / `clear_breakpoint` L1070、读寄存器 `read_cpu_registers` L1118 / `read_cpu_registers_stable` L1143、运行控制 `run/stop/reset/step/wait_until_stopped` L1925-2014、`wait_breakpoint` L1567。
2. **UV4 子进程**：`UV4.exe -b <uvprojx> -t<target> -j0 -o <log>`（构建）、`-r`/`-cr`（重建/清理后重建）、`-c`（清理）、`-f`（Flash Download）；退出码 0=成功、1=成功有警告、2=有错误、≥3 构建不完整（参考 `builder.py` L12、`_UV4_EXIT_MEANING` L198、`_result` L398-416；`docs/build-flash-debug-guide.md` L114）。实现要点对照参考 `_run_uv4` L269-329：临时 `-o` 日志合并 stdout/stderr、`SW_HIDE` 防弹窗、注入 Python 目录到 PATH 且剥离 `PYTHONHOME`、超时终止并返回明确超时结果；`build_project/clean_project/rebuild_project/flash_download` 分别 L546/L561/L580/L604。

**只读工程解析**：`uvprojx.py` 提供 `list_targets` L83、`read_config` L88、`list_groups` L105；结合现有 `services/project.py` 的 `inspect`（还带工程身份/文件清单/目标选项只读字段）。编码处理必须兼容 GBK/UTF-8 BOM（参考 `uvprojx._read_text` 注释 L41-48 的教训：不要用 latin-1 兜底后覆盖原文件；我方只读，不写回 `uvprojx`）。

### 2.3 状态机（驱动对外状态）

```
                    ┌──────────────┐  Keil 未启动/UVSOCK 未开/端口未监听
                    │ disconnected │◄──────────────────────────────┐
                    └──────┬───────┘                               │
                connect/ensure_keil 成功（UVSOCK 可握手）             │ 空闲断开/Keil 退出/致命错误
                           ▼                                      │
                    ┌──────────────┐   提交构建/清理（UV4 -b/-r/-c）  │
        ┌──────────►│     ready    │──────────────┐               │
        │           │（已连接空闲） │              ▼               │
        │           └──┬───┬───┬───┘        ┌──────────────┐       │
        │              │   │   │            │   building   │──完成──┤（若通道丢失→自愈）
        │   enter_debug│   │   │flash       └──────────────┘       │
        │              │   │   └──────────► ┌──────────────┐       │
        │              │   │                │   flashing   │──完成──┤
        │              │   ▼                └──────────────┘       │
        │        ┌──────────┐  wait_debugging 成功                  │
        │        │ entering │──────────────► debug_paused 或 debug_running
        │        └──────────┘               ▲        │
        │                                   │ stop/断点/step/reset/run
        │           ┌───────────────────────┴────────┴──────────┐
        │           │        debugging（内部子态 running/paused）  │
        │           └───────────────────────┬───────────────────┘
        │                                   │ exit_debug（UV_DBG_EXIT）
        │           ┌──────────┐            ▼
        └───────────│  exiting │──────── ready
           任何状态 ──超时/崩溃/模态框阻塞──► ┌──────────┐
                                              │  error   │──reset_connection/restart_keil──► disconnected/ready
                                              └──────────┘
```

为便于 UI 与测试，对外统一为以下状态值（`src/shared/keilDriver.ts`）：

| 状态 | 含义 | 允许的变更命令 | 允许的只读命令 |
|---|---|---|---|
| `disconnected` | 无 Keil/无 UVSOCK/端口没监听（附原因码 `keil-not-running` / `uvsock-disabled` / `port-closed`） | `connect`（探测/按需拉起 Keil） | `status`、`readBuildLog`（不依赖 Keil） |
| `ready` | UVSOCK 已连接或可连接，无会话无任务 | `build`（build/rebuild/clean）、`flash`、`enterDebug`、`connect/reset` | `status`、`readBuildLog`、`projectTree` |
| `building` | UV4 构建/清理中 | `cancel`（可选） | `status`（仅状态） |
| `flashing` | UV4 `-f` 烧录中 | `cancel`（谨慎，仅超时） | `status` |
| `entering` | `UV_DBG_ENTER` + 等待调试就绪（可能伴随 Keil 自动下载 Flash） | `cancel`（尝试退出调试） | `status` |
| `debugging`（子态 `running`/`paused`） | 调试会话中 | `exitDebug`、`run/pause/reset/step`、断点增删 | 读变量、读寄存器、读内存、列断点、状态（写类/构建/烧录全部拒绝） |
| `exiting` | `UV_DBG_EXIT` 中 | — | `status` |
| `error` | 超时/连接中断/Keil 崩溃/模态框阻塞/解析失败 | `reset`（复位连接）、`restartKeil`（显式确认后）、`connect` | `status`、诊断信息 |

状态迁移守卫（硬约束）：
- `building`/`flashing`/`entering`/`debugging`/`exiting` 期间拒绝 `build/flash/enterDebug` 以及切换工程/目标；`debugging` 期间尤其拒绝 `build` 与 `flash`（避免 UV4 与已打开的 Keil 会话相互踩踏）。
- `flash` 与 `enterDebug` 需要主进程/UI 的显式确认（`enterDebug` 在 `Update Target before Debugging=1` 时会自动下载 Flash，参考指南 L11-16、L30；能力损失见 §7.4）；是否需要弹出确认、是否可自动放行由 §6.2 统一权限模型判定，sidecar 只返回 `risk` 等级，不自行放行。
- 构建前记录调试通道健康快照，构建/烧录后若“构建前可用、构建后不可用”，自动尝试拉起/复用 Keil 并重建连接（参考 `builder.py` `_recover_debug_channel` L363、`_channel_snapshot` L354）；仅当构建前确实连接过才执行，避免弹窗打扰。
- 同一工程已有多个 Keil 实例时，按参考策略复用/拒绝新开并给出 PID/工程清单（`list_uvision_instances` L637、`_same_project` L619-634、README L105“UV4 不是单实例”）。

### 2.4 调试能力的最小命令集（首版）

| 能力 | 驱动方法 | 底层 | 说明/来源 |
|---|---|---|---|
| 进调试 | `enterDebug` | `UV_DBG_ENTER` + `wait_debugging` | 参考 `client.py` L808/L863；返回是否已自动下载（可读 `Utilities/Flash1/UpdateFlashBeforeDebugging`） |
| 退调试 | `exitDebug` | `UV_DBG_EXIT` | L882 |
| 运行/暂停/复位/单步 | `run`/`pause`/`reset`/`step` | `UV_DBG_START_EXECUTION`/`STOP_EXECUTION`/`RESET`/`STEP_*` | L1925-2014；`run` 后等待停止/断点，带超时与停止原因 |
| 断点：设/清/列 | `setBreakpoint`/`clearBreakpoint`/`listBreakpoints` | `UV_DBG_EXEC_CMD` 下发 `BS`/`BK`/`BL`；响应文本来自 `0x5020` 命令输出通道 | 参考 L889-1106 与 `docs/PITFALLS.md` L42-48、L92-119；驱动内部做窗口级校验（出现 `*** error N` 即失败）与 `error 145`（重复设置）视为成功；清除数据观察点按 Keil 编号而非地址（`error 72`，L107-111）；`hard=true` 可用 `BK *` 清空 `.uvoptx` 残留（L113-116） |
| 读变量/表达式 | `readVariable` / `calcExpression` | `UV_DBG_CALC_EXPRESSION`（必要时 `UV_DBG_EVAL_EXPRESSION_TO_STR`） | 参考 L319/L338；仅允许只读表达式（见 §7.5 注入风险） |
| 读内存 | `readMemory` | `UV_DBG_MEM_READ`（分块，单次上限 16KB 的思路见参考 README L62） | L407/L525；首版只读，不提供写内存 |
| 读寄存器 | `readRegisters` | `UV_DBG_READ_REGISTERS` 为主，命令窗口候选值仅作兜底且需稳定重试 | L1118/L1143；格式兼容性见 §7.2 |
| 读构建日志 | `readBuildLog` | 主进程/构建记录落盘文件；sidecar 返回最近一次构建的日志路径与摘要 | 与 `Build.logFile` 对齐 |

明确**不引入**（避免照搬 246 个工具）：RTT/SWO/ETM 跟踪、trace 插桩、串口透传、Flash 算法编辑、工程文件写入、寄存器/内存写入、任意命令窗口命令、任意 MCP 工具透传。参考工具数规模见 `README.md` L259（server.py 246 个工具）。

### 2.5 错误与超时处理

> 下表“返回给上层的结构”列出各场景的 `error_code`（或成功数据）要点；外层一律使用 §6.4 的统一封套 `{ok, error_code, message, next_actions, risk, state, data, diagnostics}`——失败时 `ok=false`、`error_code` 必填、可恢复错误 `next_actions` 非空、`risk` 标明本次尝试动作的风险等级（只读操作 `read_only`）。`next_actions` 中的可点击项是否自动执行仍由 §6.2 权限模型决定。

| 场景 | 检测 | 处理 | error_code 与返回要点（外层统一封套） |
|---|---|---|---|
| Keil 未启动 / UVSOCK 未开 / 端口未监听 | `connect` 被拒 → `keil_health`（进程是否存活、4823 是否监听） | 不静默失败；返回开启指引；UI 状态灯 `disconnected` + 原因 | `{code:"KEIL_NOT_RUNNING"|"UVSOCK_DISABLED"|"PORT_CLOSED", guidance}` |
| UVSOCK 命令超时 | socket 读超时（如 10-15s；`wait_breakpoint` 单独设长超时） | 连接视为“脏”：`reset_connection` 丢弃 socket 与缓冲；检测 Keil 模态对话框标题并提示用户处理；**不自动重放有副作用的命令**（烧录/复位/写类），只读命令可重试一次 | `{code:"UVSOCK_TIMEOUT", diagnostics:{keilAlive, portListening, modalDialogs:[标题]}}` |
| Keil 进程退出/连接中断 | socket reset/EOF | 状态转 `disconnected`/`error`；清理调试态；可经 `connect` 重试 | `{code:"KEIL_LOST"}` |
| 构建/烧录超时 | `subprocess` 超时 | 终止 UV4 子进程，返回已捕获输出尾部；提示可调大 `timeout`；记录 `cancelled/timeout` | `{exitCode:-1, timedOut:true, logTail}` |
| UV4 退出码非 0/1 | 子进程返回码 | 解析日志为诊断列表（复用 `build.ts` 的 `diagnostics()`），构建记录标记 `passed=false` | `{exitCode, diagnostics, logPath}` |
| 构建成功后 UVSOCK 通道丢失 | 构建前后健康快照对比 | 尝试 `launch_uvision(reuse=true)` + 等 4823 监听 + 重建连接；只在构建前可用时触发 | `event:"channel-recovered"` 或 `error` 带原因 |
| 多 Keil 实例/打开其它工程 | 枚举 UV4 进程窗口与工程路径 | 复用同工程实例；其它工程存在时拒绝新开并列出实例，提示用户关闭多余窗口 | `{code:"KEIL_MULTI_INSTANCE", instances:[pid,project]}` |
| 断点/命令窗口文本解析失败 | 输出不匹配已知格式或出现 `*** error N` | 视为操作失败并附窗口原文；不猜测成功（`status=0` 不代表执行成功） | `{code:"BP_PARSE_OR_REJECTED", console:[…]}` |
| 目标不存在/参数非法 | sidecar 参数校验 + 状态守卫 | 在主进程即拒绝（目标须在工程解析结果内；表达式/内存长度/地址对齐/断点数量上限） | `{code:"INVALID_PARAM"}` |
| sidecar 崩溃/启动失败 | 子进程 `exit`/`error` 事件；握手超时（如 10s） | 标记全部 pending 失败；按次重启（最多 2 次，间隔递增），仍失败则提示检查 Python/安装包 | `{code:"DRIVER_UNAVAILABLE"}` |
| 用户取消 | UI 取消按钮 / 任务中止 | 主进程发 `cancel`；sidecar 尝试停止 UV4 或退出调试；状态回到 `ready`/`disconnected` 并广播 | `{cancelled:true}` |

### 2.6 Keil 侧前置条件（必须写入安装说明与首次使用引导）

1. 本机安装 Keil µVision 5.x（现有 README 记录本机为 µVision 5.35.0.0，`README.md` L75），授权与目标调试器可用。
2. **开启 UVSOCK**：Keil 菜单 `Edit → Configuration...` → `Other` 选项卡 → 勾选 `UVSOCK Enabled` → 端口保持 `4823` → OK → **重启 Keil**；之后 4823 端口监听（参考 `README.md` L902-913）。未开启时驱动直接返回开启指引（§2.5 第一行）。
3. 工程在 Keil 中打开并选中目标（调试命令依赖 Keil 当前工程与目标；`UV_PRJ_GET_CUR_TARGET/ENUM_TARGETS` 可用于预检）。
4. 工程的 Debug/Utilities 页已配置好调试器（J-Link/CMSIS-DAP/ST-Link 等，按芯片与板卡）、DFP（Device Family Pack）、Flash Download 算法与下载选项；`Update Target before Debugging` 的取值决定 `enterDebug` 是否自动烧录。
5. AmbAI 设置中配置 `uv4`（`UV4.exe`）路径、`python` 路径；不再需要 `jlink/gdb/renode/gcc/cmake/ninja/clangd`。`svn`、`codex` 保持。
6. 若旧工程由 GCC/CMake 迁移而来：先走现有“工程备份/迁移”生成 Keil AC5 工程副本（`migration_keil.py`、`migration_cmake.py` 仍保留），再在 Keil 中确认目标/调试器/Flash 配置后使用驱动。

---

## 3. A宝 工具集改造

### 3.1 现状边界（先核清再改）

- A宝 三种角色（主助手/实施/复核）通过 `agentRoles.ts` 的 `requestReply` 以**隔离 Codex CLI** 调用模型：`disabledFeatures` 禁用 `shell_tool/unified_exec/view_image/computer_use/mcp...`（`agentCli.ts` L318-339），`isolatedConfig` 设 `mcp_servers={}`（L340-351）；协议明确“你无法运行命令、修改文件、连接设备、发起网络访问或执行工具”（`agentRoles.ts` L188）。
- A宝 能“做”的事只有两类：① 输出结构化 JSON 让主进程执行**源码候选替换**（`assemble` L433-462 → `agentChanges.prepare` → 隔离副本 `trial` L1928 → 用户确认 `apply` L1977-2036）；② 选择打开哪些 UI 工具面板（`tools` 枚举 L39-55 全是页面导航 id；提示词 L614 明说“设备、归档和发布操作不能交给模型执行”）。
- 自动验证链（`agentVerify.ts`）：构建当前/配对目标（含 GCC 编译单元 L110-120）→ 软件回归回放（`reports.ts`/`product_replay.py`）→ SIM-RTU 模拟（L286-296）→ Renode 启动验证（仅 `AT32F423CCT7`，需 `tools.gdb`+`tools.renode`，L298-307）。
- 设备动作全在 IDE/手动工具：J-Link 烧录、调试会话、IDE 调试计划（Agent 的 `Device.tsx` L52-56 只能生成计划并 `switchMode` 到 IDE 让人审批）。
- 离线 `mdk_guide`（`/mdk_guide`，`agentService.ts` L1626-1635、`agentMcp.ts`）只是查询参考仓库文档的只读说明，不启动服务、不连设备。

### 3.2 工具处置一览

| 类别 | 现有项 | 改造后 | 说明 |
|---|---|---|---|
| 自动验证-构建 | `verifyAgent` 调 `build()`（AC5 UV4 或 GCC/CMake） | **改为走 Keil 驱动**：`keil_build`（内部仍产出 `Build` 记录；模式 `build/rebuild/clean`；IAP+APP 仍经 `productBuild.buildProduct` 顺序） | 删除 GCC/CMake 执行分支；`translate` 单文件编译能力删除 |
| 自动验证-Renode | `agentVerify.boot()` L139-180、L298-307 | **删除** | 无替代；软件仿真目标由 SIM-RTU/回放覆盖，真实硬件行为需用户显式 `keil_*` 操作并确认 |
| 自动验证-回放 | `reports.ts` / `product_replay.py` / `replay4660.py` | 保留，**只保留 AC5 链** | 删除 GCC 链（`product_replay.py` L21、`replay4660.py` L82-83） |
| 自动验证-模拟/台架 | `protocol.py` SIM-RTU、`bench` | 保留 | 与 Renode 无关 |
| 自动验证-编辑检查 | `checkDraft`（AC5）、GCC `compile_commands` 检查 | **删除** | 诊断交给 Keil 编译输出（`keil_build` 返回诊断）；A宝 不再对编辑器草稿做检查 |
| 调试计划 | `agent/Device.tsx` + `shared/debugPlan.ts`（`mode: renode\|jlink`） | **改为走 Keil 驱动**：`keil_plan`（计划：`capture`/`pause`/`run` 到指定文件行+≤8 个只读 watch）→ 用户确认 → `keilPlan.ts` 调 driver 采集快照 | 仍不携带地址/命令文本；不再切 IDE |
| 离线说明书 | `/mdk_guide` + `services/agent_mcp.py` | 改造为新工具离线说明（清单来自 `keil_driver` schema），仍只读 | 保留“查询说明不启动设备”边界；`agentMcp.test.ts` 同步 |
| 面板导航 | `tools` 枚举（knowledge/permissions/blueprint/resources/versions/tests/replay/simulation/bench/trace/reports/backups/settings/extensions） | 保留；新增 `build`（构建日志）与 `debug`（调试会话）面板 id | 仍只返回页面 id，不代表执行权限 |

### 3.3 新增 `keil_*` 工具（白名单，主进程执行）

设计原则：
- **不把 MCP/UVSOCK/命令行直接交给模型**（延续 `agentCli.ts` L667 与 `agentRoles.ts` L614 的既有约束）。模型只在结构化回复里提出工具调用意图（工具名 + JSON 参数），主进程 `keilTools.ts` 校验：工具在白名单、目标在工程内、参数合法、当前状态满足守卫、用户已确认（对烧录/进入调试/复位等有副作用动作）；执行结果作为“证据”回传任务记录，不进入模型可写范围。
- 调试只读工具仅在调试会话中可用；烧录/进调试/退出调试/复位需确认；首版**不开放写内存、写寄存器、任意命令窗口命令**。
- 所有工具调用写入任务记录（工具名、参数摘要、结果摘要、耗时、状态快照），便于复盘与审计。
- 所有 `keil_*` 工具返回统一封套（§6.4）：模型侧只看到裁剪后的 `{ok, error_code, message, next_actions, risk}` 与结果摘要/证据引用，不直接看到 `diagnostics` 原文、日志全文或绝对路径；`risk` 同时用于 §6.2 权限判定与 UI 确认文案；工具是否出现在本轮提示词中由 §6.3 按场景装载决定。

| 新工具 | 对应驱动方法 | 类型 | 前置/守卫 | 返回 | 说明与参考位置 |
|---|---|---|---|---|---|
| `keil_status` | `status` | 只读 | 任意 | 驱动/Keil/UVSOCK/工程/会话状态、错误指引 | 对应参考 `get_status`/`keil_health` |
| `keil_build` | `build` | 写产物 | `ready`；工程/目标有效 | 退出码、警告/错误诊断、日志路径、耗时 | UV4 `-b/-r/-cr/-c`（参考 builder L546-601）；A宝 可在任务内直接调用，仍受工程锁与授权限制 |
| `keil_flash` | `flash` | **写硬件** | `ready`；**需要用户确认** | 退出码、日志、提示 | UV4 `-f`（参考 builder L604-616）；能力损失见 §7.4 |
| `keil_read_build_log` | `readBuildLog` | 只读 | 任意 | 最近/指定构建日志文本或结构化诊断 | 读取 `Build.logFile` 对应文件（现有 `Build` 记录 L104-123） |
| `keil_enter_debug` | `enterDebug` | **写硬件** | `ready`；**确认**；提示可能自动下载 Flash | 是否就绪、是否已自动下载、当前状态（通常暂停） | `UV_DBG_ENTER`（参考 client L808、指南 L11-16） |
| `keil_exit_debug` | `exitDebug` | 状态变更 | `debugging` | 新状态 | `UV_DBG_EXIT`（L882） |
| `keil_set_breakpoint` | `setBreakpoint` | 调试 | `debugging`（建议暂停态设点更稳） | Keil 断点编号、位置、原始 `BL` 行 | `BS`/`BL`（L971-1069）；窗口级校验与 `error 145` 处理 |
| `keil_clear_breakpoint` | `clearBreakpoint` | 调试 | `debugging` | 是否清除/剩余列表 | `BK`；数据断点按编号清（L107-111） |
| `keil_list_breakpoints` | `listBreakpoints` | 只读 | `debugging` | 断点/观察点列表（编号/位置/命中计数） | `BL` 真实输出解析（L92-99；注意 `CNT` 不是命中次数） |
| `keil_run` / `keil_pause` / `keil_reset` / `keil_step` | `run/pause/reset/step` | 调试 | 按状态守卫（运行中不能 run；暂停才能 step） | 停止原因、PC、是否命中断点 | 参考 L1925-2014；`reset`/`step` 视需要确认 |
| `keil_read_variable` | `readVariable` | 只读 | `debugging`（暂停态） | 类型、值、地址（可得时）、是否可求值 | `calc_expression`/`read_variable`（L319/L338） |
| `keil_read_registers` | `readRegisters` | 只读 | `debugging`（暂停态） | 寄存器名/值/变化标记 | `UV_DBG_READ_REGISTERS`（L1118/L1143） |
| `keil_read_memory` | `readMemory` | 只读 | `debugging`（暂停态）；地址/长度上限 | 十六进制字节块、基址 | `UV_DBG_MEM_READ`（L407）；分块 ≤16KB，总长 ≤64KB |
| `keil_get_location`（可选） | `location` | 只读 | `debugging`（暂停态） | 当前 PC/函数/文件行/栈（需 `.axf` 符号解析） | 参考用 `.axf` DWARF + PC 回溯（README L64-66）；首版可只返回寄存器 PC，符号解析列为未确认 |
| `keil_capture_window`（可选） | 主进程 `screenCapture` | 只读 | 任意（UI 有窗口） | 图片附件 + 窗口标题/PID/时间 | 复用 `agentWindows/agentSnapshot`（`main.ts` L375-382）；用于看图取证，不替代结构化读数 |

### 3.4 A宝 任务内交互流程示例（纸面）

1. 用户：“把 APP 的 `modbus.c` 延时改小，编译并上板看是否还报错。”
2. 主助手/实施角色给出候选替换 → 隔离副本 `trial`：`keil_build`（Keil/UV4）→ 回放（AC5）→ SIM-RTU；通过后等待用户确认应用。
3. 用户确认写入 → 重新 `keil_build` 通过。
4. 用户明确说“烧录并停到 main 看 `g_rxCount`”：A宝 提议 `keil_flash` → 主进程弹确认 → `keil_enter_debug`（确认，提示可能自动下载）→ `keil_set_breakpoint main` → `keil_run` → 暂停快照 → `keil_read_variable g_rxCount`（可选 `keil_capture_window` 截 Keil Watch 窗口作视觉佐证）。
5. 若 UVSOCK 超时/端口未开：`keil_*` 返回带指引的错误，A宝 用大白话告知用户在 Keil 开启 UVSOCK 并重启 Keil，不虚构结果。

---

## 4. 交互层改造

### 4.1 总体布局

- 单窗口（Agent 工作台）+ 托盘；去掉 IDE 入口、独立 IDE 窗口、双模式切换（`WorkbenchTools.tsx` L67-89 的 IDE 按钮、`App.tsx` L511“在 IDE 打开当前工程”）。
- 左侧：任务/项目列表（现有 `App.tsx` L221-440）；中间：对话/任务（现有 `Conversation.tsx`、`TaskDesk.tsx`）；右侧工具面板（现有 `toolItems.ts` 五组 + 新增项）。
- 顶部/工程区新增 `KeilBar`：连接状态灯 + 目标（只读下拉）+ 编译/重建/清理/烧录/进入调试/退出调试；烧录与进入调试点击后弹确认（展示目标、镜像时间/来源构建、可能自动下载的提示）。
- 关键原则：**AmbAI 不再承担编辑与目标配置**；源码编辑、`Options for Target`、Flash 算法、调试器选择都在 Keil 完成。AmbAI 提供只读视图 + 动作按钮 + 调试观测 + A宝 协作。

### 4.2 保留/新增/删除面板

| 面板 | 处置 | 内容与来源 |
|---|---|---|
| 只读工程树 `KeilTree` | **新增** | 目标/分组/文件/RTE 组件/输出产物/只读目标摘要（器件、CPU、工具链版本、Flash/RAM 区间、调试器类型、`UpdateFlashBeforeDebugging`）；来源 `project.inspect`（`services/project.py` L710）+ `keil_driver.uvprojx` 只读解析；不提供重命名/添加/删除/改选项 |
| 构建日志 `BuildLog` | **新增** | 当前/历史构建记录（`Build`：动作、目标、时间、退出码、警告/错误、诊断列表、完整日志）；数据来自 `build.ts` 记录与 `keil_read_build_log` |
| 调试计划（`device`，改造） | 保留 id，重做 UI | 选择目标/动作（摘录快照、暂停并采集、运行到文件行+watch）→ 计划校验 → 确认 → 执行 → 展示快照与证据；不再跳 IDE |
| 调试会话面板 `DebugSessionPanel` | **新增** | 状态（运行/暂停/异常原因）、PC、断点列表、watch/变量、寄存器、内存只读块；运行控制按钮带守卫；无写内存/寄存器、无任意命令输入 |
| 对话/任务摘要/侧边对话/代码变更/验证结果 | 保留 | `TaskPanels.tsx`、`Conversation.tsx`、`agentRoles` 现有面板；验证结果去掉 Renode 条目 |
| 知识库/工程分析与知识/资料授权/工程专属规则/工程蓝图/需求与协议/硬件设计 | 保留 | `Knowledge.tsx`、`Materials.tsx`、`Rules`、`BlueprintForm`、`Hardware` 等 |
| 项目概览/固件与目标/结构检查/迁移预览/工程备份 | 保留（微调） | “固件与目标”只保留只读摘要与目标绑定信息；标准化/迁移能力保留 |
| SVN 版本管理/团队同步 | 保留 | `Versions.tsx`、`SvnTeam.tsx` |
| 测试中心/软件回归/项目模拟测试/实物仪表测试/报告与记录/工具归档/文件备份 | 保留 | `Bench.tsx`、`Tools.tsx` 的 TestTools；回归只列 AC5 目标 |
| 资源中心/新建产品工程/通用工具/报文分析/模拟串口 | 保留 | 新建产品工程模板改 Keil-only |
| 设置中心（工具路径/检查运行环境） | 改造 | 工具清单收缩为 `uv4/python/svn/codex`；增加 UVSOCK 自检与指引 |
| 管理后台 | 保留（独立 `admin/`） | 不在本次桌面端改造内 |

**删除**：Monaco 编辑器与文件编辑标签、目标选项十页签、IDE 布局与经典模式、IDE 调试面板（watch/memory/registers/assembly/stack/breaks/symbols/output/history）、J-Link 设置、编辑器语言切换、IDE 快捷键体系、`popout`。

### 4.3 “截图 + 看图”的作用

现有链路（全部保留并可扩展）：主进程 `desktopCapturer` 窗口清单/全窗缩略图/选区截图（`main.ts` L375-382、`screenCapture.ts`、`public/capture.html/capture.js`）→ 输入框附件（`Composer.tsx` L268-325、添加菜单 L361-388）→ `attachments.ts` 读取图片 → 作为多模态输入随请求传给模型（`agentRoles.ts` L352、L383；测试 `capture.test.ts`、`agentImageFlow.test.ts`）。

在新架构中的定位：
1. **Keil GUI 的“眼睛”**：编辑、Options for Target、Flash Download 设置、编译输出窗口、Keil 报错对话框、Watch/Memory/Disassembly 窗口都只在 Keil 界面里；A宝 要解释“为什么编译失败/这个对话框怎么处理/选项在哪”，需要看 Keil 窗口截图（可在 `Composer` 添加“Keil 窗口截图”，在 `agentWindows` 列表中按窗口标题/进程匹配 `UV4`/`µVision`）。
2. **调试观测的交叉验证与兜底**：结构化读数（`keil_read_variable/registers/memory`）是主证据；截图用于核对 Keil 界面实际显示（例如 UVSOCK 解析失败、格式未知、用户手动操作后的现场），以及展示外围寄存器/外设窗口等尚未结构化的内容。
3. **人机协作**：AmbAI 不再内置编辑器和目标页后，很多操作由用户直接在 Keil 完成；用户截图反馈结果、A宝 看图给下一步指引，比文字描述路径更可靠。
4. **证据留档**：截图附带窗口标题/PID/时间戳作为任务证据（图片附件已随任务存储）。
5. **边界**：截图是像素信息，不应用于精确地址/数值/寄存器值的最终判定（以驱动读数为准）；`agentRoles.ts` 中复核角色不接收图片（L352 `role==="复核"?[]:input.images`）保持不变；模型侧 `view_image` 仍禁用（`agentCli.ts` L326），图片由主进程直接作为输入传入，不给模型自行取图/读盘能力。

---

## 5. 分阶段落地顺序

> 每阶段结束都应能**仅凭静态检查/文档/测试清单**验收（“纸面标准”），不要求本阶段实机运行；实机只作为后续人工验证项。

### 阶段 0：设计与基线冻结（只出文档）

- **范围**：本方案评审定稿；冻结 `src/shared/keilDriver.ts` 的方法/事件/错误码/状态枚举与统一返回封套（§6.4）草案；冻结四项工程化补课（§6）的接口契约——检查点存储布局与逐轮回滚语义、权限三档/动作表/项目规则文件 `.ambai/permissions.json` 的 JSON schema、工具分组与装载规则；冻结 `keil_*` 工具白名单与确认策略；确定支持矩阵（Keil 版本、芯片/DFP、调试器）；登记现有 qa 产物与测试清单作为基线。
- **纸面验收标准**：
  1. 保留/删除/新增清单覆盖 `src/main`、`src/ui`、`src/shared`、`services`、`tests` 每个文件/目录，删除项均有替代或“无替代”说明。
  2. 状态迁移表、命令表、错误码表、工具表齐全且互相引用一致（每个工具对应一个驱动方法，每个方法在状态表中有守卫）。
  3. 未确认项（§7）逐条列出验证方法与责任边界。
  4. §6 四项补课的接口、风险枚举、动作表、规则文件 schema 已冻结，并与阶段 1 的验收条目一一对应。
- **对现有 qa 构建产物的影响**：**无**。`out/AmbAI-qa-31…46*.exe`、`out/main.cjs`、`out/preload.cjs`、`out/ui`、`out/test`、`out/qa*-*.log` 均不改动；后续阶段以其为回退基线。

### 阶段 1：Keil 驱动 sidecar（独立可测，不改宿主）

- **范围**：新增 `services/keil_driver/`（`main.py/state.py/uvsock.py/client.py/builder.py/uvprojx.py/errors.py/contract.py/schema`）；新增 Python 测试与录制夹具；参考 `mdk_agent_mcp` 的机制但只实现 §2.4 最小命令集；所有 sidecar 方法自第一版起按 §6.4 统一封套 `{ok, error_code, message, next_actions, risk, state, data, diagnostics}` 返回；可借助 `tests/mock_uvsock_server.py` 思路做假服务（不连真机）。**同时交付 §6 四项补课的独立模块与契约（不改现有调用点）**：`src/main/checkpoints.ts`、`src/main/permissions.ts`、`src/main/toolGroups.ts` 及 `src/shared/{checkpoints,permissions,toolGroups,keilDriver}.ts` 的类型/判定函数与单测，`.ambai/permissions.json` schema 与只读校验，工具分组清单与 `schema.json` 的 `group/risk` 标签；UI 组件（`Checkpoints.tsx` 等）可留到阶段 2/4 接入。
- **纸面验收标准**：
  1. `uvsock.py` 帧头/命令码/状态码与参考表一致（32 字节头、小端、0x2000/0x200A/0x200B/0x2020/0x2028/0x5020）；有编解码往返测试。
  2. `state.py` 状态与迁移表一致；非法迁移返回固定错误码；构建/烧录/调试互斥守卫有单测。
  3. `builder.py` 覆盖 `-b/-r/-cr/-c/-f`、`-t`、`-j0`、`-o`、退出码 0/1/2/≥3 映射、超时终止、隐藏窗口、环境变量净化（剥离 `PYTHONHOME`）。
  4. `client.py` 覆盖懒连接、空闲断开、命令串行、超时后连接复位、`BS/BK/BL` 窗口级校验（`error 145` 成功、`error 72` 失败、未知格式报错）、`status=0` 不当作成功。
  5. `uvprojx.py` 只读解析目标/分组/文件/配置（GBK/UTF-8 BOM 不破坏、不写回）。
  6. 无任何“任意命令窗口命令”“写内存/寄存器”暴露（schema 中不存在或明确禁用）。
  7. §6.4：所有 sidecar 方法（含异常路径）只通过 `contract.py` 构造器返回统一封套；`ok=false` 时 `error_code` 属于枚举、可恢复错误 `next_actions` 非空、`risk` 与动作匹配；`test_keil_contract.py` 覆盖；不存在裸字符串异常。
  8. §6.1：`checkpoints.ts` 单测覆盖“写前记录失败即中止”“多轮逐轮回滚字节级一致（GBK/UTF-8 BOM/CRLF）”“不依赖 `.svn`/SVN 可执行文件”“外部改动检测与回滚前反向安全点”。
  9. §6.2：`permissions.ts` 单测覆盖三档 × risk 行为矩阵、硬边界优先、任务当次只读限制、`.ambai/permissions.json` 严格校验与损坏回退 `ask`；动作表枚举完整。
  10. §6.3：`toolGroups.ts` 单测覆盖分组清单与 `schema.json` 一致（无重名、每组工具均有 `risk`/`action`、每场景装载结果与白名单拒绝 `TOOL_NOT_LOADED`）。
- **对现有 qa 构建产物的影响**：
  - 旧 qa exe（qa-31…46）不含 `services/keil_driver`，行为不变，可作回退。
  - `scripts/distribution.py` 收集 `services/` 目录时会把新目录带入后续安装包，需确认排除 `__pycache__/tests` 且不引入额外 pip 依赖；否则后续新包体积/启动检查项变化。
  - 现有 `pnpm test` 若包含全量 Python 测试，新增 `tests/test_keil_*.py` 进入测试面，不影响旧产物。
  - 四项补课模块在阶段 1 不被现有调用点引用，**旧确认弹窗、旧备份/SVN 行为、旧 qa 产物均不变**；仅当后续阶段重编才进入 `out/main.cjs`，新增单测进入 `pnpm test` 面。

### 阶段 2：主进程接入 + Keil-only 构建/烧录 + A宝 验证链（无调试工具）

- **范围**：
  - 新增 `src/main/keilDriver.ts`、`src/shared/keilDriver.ts`；`workspace.ts` 接入 `keilStatus/keilBuild/keilFlash/readBuildLog`；`main.ts` IPC 透传。
  - `build.ts` 去 GCC/CMake/armclang/`checkDraft`/`translate`；`agentVerify.ts` 删 Renode/GCC 分支；`agentVerify` 构建改经 driver（仍产出 `Build` 记录）；`productBuild.ts`、`migrationCheck.ts` 随动。
  - `platformCheck.ts`/`tools.ts`/`shared/types.ts` 工具清单收缩；UI 侧先隐藏 GCC/CMake 构建、J-Link/Renode 调试入口（避免可点但无实现）。
  - `agentRoles.ts`/`agentService.ts`/`keilTools.ts` 建立白名单框架：`keil_status/keil_build/keil_read_build_log/keil_flash`（烧录需确认）。
  - **首次接线 §6 工程化补课**：`agentChanges.apply` 在写盘前 `checkpoints.record`、写后 `commit`（检查点是写入前置条件）；写入/构建/烧录/恢复等确认统一由 `permissions.decide` 判定（`ask` 走统一确认框、`auto` 自动放行可逆工程内操作、`full` 仅受硬边界/`never`/任务当次限制约束）；`keilTools.ts` 按 `toolGroups.ts` 装载本轮工具并透传统一封套；`agentRoles.ts` 改由装载结果生成工具说明，不再静态全量注入。
- **纸面验收标准**：
  1. `src/main/build.ts` 不再引用 `cmake/ninja/gcc/gcc标签/arm-none-eabi/armclang/compile_commands`；`agentVerify.ts` 不再引用 `renode/gdb/boot()`；`ToolName` 无被删工具。
  2. 构建、烧录、读日志全部经 `keilDriver` 单入口；GCC/CMake 分支仅存在于 `services/` 的只读解析/迁移模块。
  3. A宝 工具协议文档与 `keilTools.ts` 白名单一致；烧录/进入调试必须经主进程确认；模型仍不能直接调 shell/MCP。
  4. 对应测试（`build.integration/standardBuild/buildInputs/agentVerify*`）已按新行为改写或明确删除；`tests/keilBuild.test.ts` 覆盖日志解析与退出码。
  5. §6 补课在首个接入点生效：任何 A宝 写入前存在检查点记录（创建失败不写文件）；构建/写入/烧录/恢复确认无绕过 `permissions.decide` 的直接弹窗；模型本轮只看得到装载组内工具（未装载调用返回 `TOOL_NOT_LOADED`）；`keil_*` 结果均为统一封套。
- **对现有 qa 构建产物的影响**：
  - `pnpm build` 会重写 `out/main.cjs`、`out/ui`、`out/preload.cjs`；旧 `out/AmbAI-qa-46.exe` 等仍可回退，但**不再能代表新源码**；新验证版需按既有命名顺延（qa-47+）。
  - `out/test` 下依赖旧构建记录的夹具需重新生成；`out/qaXX-*.log` 为历史日志，保留不改写。
  - 安装包出现新 `services/keil_driver` 目录；启动检查/环境检查页面需展示 UVSOCK 状态，旧 qa 的“运行环境”截图不再适用。
  - 旧的 GCC/CMake 构建回归脚本（若有 `out/qa*-build.log` 对应流程）失效，属于预期。
  - 新 qa 起任务记录新增 `checkpointId` 与权限判定记录；测试夹具需包含检查点目录结构与 `.ambai/permissions.json` 样本；旧 qa 的任务记录（无该字段）保持可读，不做迁移。

### 阶段 3：调试会话与 A宝 调试工具 + 只读调试面板

- **范围**：
  - `keil_driver` 调试方法（enter/exit/run/pause/reset/step/断点/变量/寄存器/内存）与 `keilDriver.ts` 事件流。
  - `keilPlan.ts` 改造 `shared/debugPlan.ts`（mode `keil`）；`agent/Device.tsx` 改为本地执行并确认；新增 `agent/DebugSessionPanel.tsx`。
  - `keilTools.ts` 增加 `keil_enter_debug/exit_debug/set_breakpoint/clear_breakpoint/list_breakpoints/run/pause/reset/step/read_variable/read_registers/read_memory`（确认与守卫）。
  - 截图扩展：Keil 窗口截图入口与元数据（`Composer.tsx`、`screenCapture.ts`）。
  - 接入 §6：调试工具与调试计划走 `permissions.decide`（`enterDebug` 视 `UpdateFlashBeforeDebugging` 为 `hardware_write`，运行/暂停/复位/单步/断点为 `debug_control`）；`toolGroups.ts` 仅在调试/上板场景装载调试组；所有工具结果走统一封套；可选在进入调试/烧录前自动记录工程检查点（复用 §6.1）。
- **纸面验收标准**：
  1. 调试状态机（`ready/entering/debugging(running|paused)/exiting/error`）与守卫表一致；`build/flash` 在调试期间被拒绝。
  2. 所有调试工具对应驱动方法与返回结构；断点/寄存器文本解析失败路径有明确错误码与窗口原文，不静默成功。
  3. 调试计划仍只允许 `capture/pause/run(文件+行+≤8 watch)`，不携带地址/命令文本；执行前有确认与状态校验。
  4. 只读面板不出现写内存、写寄存器、任意命令输入；每个控制按钮有状态禁用逻辑。
  5. Keil 窗口截图链路复用现有 `agentWindows/agentSnapshot/agentCapture`，新增测试覆盖窗口匹配与图片进入模型。
  6. 调试类工具的 `risk`、确认行为与 §6.2 矩阵一致；失败结果为统一封套（`ok=false` 必有 `error_code` 与 `next_actions`）；未装载的调试工具不可调用（§6.3）。
- **对现有 qa 构建产物的影响**：
  - 新 qa 候选包必须包含调试工具与 sidecar；旧 qa exe 不含 UVSOCK 能力。
  - 旧 `tests/debug.integration.ts`、`probe*.ts/mjs`、`inspect*.ts/mjs`、`debugPlan*` 退出测试面，替换为 `keil*` 测试；`out/test` 下相关夹具可清理（按清理约定另批处理，本方案不执行）。
  - 旧 qa 的“调试工具栏/IDE 调试面板”截图与验收记录仅作历史，不再作为回归基线。

### 阶段 4：去 IDE 化（UI 收缩 + 打包依赖调整）

- **范围**：
  - 删除 §1.3.3 所列 IDE 文件与 `monaco-editor`、`dockview-react` 依赖；`bootstrap.ts/index.html` 单入口；删除 `WorkbenchTools` IDE 按钮与 `App.tsx` 的“在 IDE 打开”；新增 `KeilBar.tsx`、`KeilTree.tsx`、`BuildLog.tsx`；`toolItems.ts` 增加面板入口；`Device.tsx` 接入新调试面板。
  - `surfaces.ts/windowPreferences.ts/preload.ts` 去 IDE 窗口与模式；`store.ts` 去编辑器/调试快照状态；`DialogText`/`language` 精简。
  - 交互接入 §6：新增 `agent/Checkpoints.tsx` 回滚入口（挂到“代码变更/文件备份”）；设置中心提供全局权限档位，工程页提供 `.ambai/permissions.json` 的展示/编辑（`Preferences.tsx`、`ProjectRules.tsx`、`projectRules.ts`）；`toolItems.ts` 面板按 §6.3 场景装载；`KeilBar`/`DebugSessionPanel`/`BuildLog` 统一按封套 `risk/next_actions` 渲染；`workspace.ts` 的 `confirm`/`checkDevice` 等单点确认收拢为 `permissions.ts` 统一调用（旧 `flash.ts` 等确认随删除消失）。
  - 文档：`README.md`、`Docs/` 更新（IDE/目标选项/GCC/CMake/J-Link/Renode 说明移至历史或删除）；`Docs/Guide.html` 如仍含 IDE 操作需同步；补充回滚、权限档位/规则文件、工具场景、返回封套说明。
- **纸面验收标准**：
  1. `src/ui` 无 `monaco-editor`/`dockview`/`TargetPages`/`Editor`/`Workspace`/`Inspect`/`quickDebug` 引用；`package.json` 依赖已移除。
  2. 单窗口启动路径：`index.html → bootstrap → agent/App.tsx`；无 `switchMode`/`toIDE`/`open-ide` 残留（全局 grep 为 0）。
  3. 交互层只保留 §4.2 面板；工程树/目标摘要只读（无保存/写 uvprojx 的 IPC）。
  4. 新面板均有对应测试：`keil-ui.mjs`（单窗口、KeilBar 确认、只读树、构建日志、调试面板禁用逻辑）。
  5. UI 无绕过权限模型的确认/自动执行入口；有副作用按钮展示 `risk` 与检查点信息；权限档位/项目规则变化即时生效并在界面可见；每轮检查点可从界面回滚。
- **对现有 qa 构建产物的影响**：
  - `out/ui` 体积显著下降（移除 Monaco/dockview 及语言包）；`out/main.cjs` 同步变化；旧 qa 包仍保留 IDE，两份产物在界面上不可互比。
  - 以 IDE 为对象的历史回归脚本（`classic-ui.mjs`、`editor.mjs` 等）从测试面移除；`out/AmbAI-qa-31…46` 保留作对照但不参与新回归。
  - 后续 qa 安装包依赖清单/许可清单（THIRD-PARTY）需更新；`scripts/distribution.py` 与 `Setup.cs` 检查项同步。

### 阶段 5：清理、收口与最终验收

- **范围**：
  - 删除 `src/main/debug.ts`、`debugAccess.ts`、`jlink.ts`、`flash.ts`、`readback.ts`、`keilImages.ts`、`managed.ts`、`keilOptions.ts`、`language.ts` 及对应 UI/测试/共享类型；删除 `services/platforms/at32f423cct7.repl`、`devices.py`、`uart.py`、`rs485.py`、`model_input.py` 与 GCC 模板；`worker.py` 去 `simulationInputs`。
  - 清理 `README.md`/`Docs` 过时入口；补充 `Docs/` 新架构说明（驱动层、状态机、工具白名单、UVSOCK 开启与排障、检查点回滚、权限档位与项目规则文件、工具场景与返回封套）；保留历史进度记录不改写。
  - 收口 §6 四项补课：删除旧确认/旧重复备份入口，确认无散落旁路；全量测试面更新；生成新的验证版构建（顺延 qa 编号）并写明未验项。
- **纸面验收标准**：
  1. 全局 grep 无 `jlink|JLink|renode|Renode|gdb|GDB|monaco|TargetPages|target-options|eraseMain|verifyImage|saveOptimization|parseProfile|clangd|compile_commands` 等旧路径残留（除历史文档/迁移解析注释）。
  2. `services/worker.py` 的 op 列表与 §1.3.4 一致；`keil_driver` schema 与 `src/shared/keilDriver.ts`、`keilTools.ts`、`agentRoles.ts` 工具清单三方一致。
  3. 所有保留能力有对应测试或明确未验说明；删除项在文档中有替代或“无替代”结论。
  4. §6 收口：除 `permissions.ts` 统一渲染外无业务层直接确认对话框；检查点、权限、工具装载、返回封套契约测试全部在测试面，文档齐备。
- **对现有 qa 构建产物的影响**：
  - 形成一条新的 qa 版本线（建议 qa-47 起），与旧 qa-31…46 并存；旧产物不被修改，仅作回退与历史证据。
  - 新包不含 J-Link/GDB/Renode/GCC/CMake 相关二进制与检测，不再要求这些工具；用户环境仅需 Keil + Python（随包）+ SVN/Codex（按既有需要）。
  - 旧 `out/qa*-*.log`、`out/qa31-sandbox`、`out/test` 中与旧架构相关的夹具可按清理约定另行归档/清理，不在本方案执行。

---

## 6. 阶段 1 附带的工程化补课

> 定位：四项都不是 UVSOCK/UV4 协议本身的依赖，但都会贯穿后续阶段（A宝 写盘与回滚、构建/烧录/调试的确认边界、提示词里的工具规模、错误与结果呈现），因此在阶段 1 与 `services/keil_driver` 同步定义接口、模块与纸面验收，避免阶段 2-4 反复改契约。四项**不改变既有阶段顺序**，作为阶段 1 的并行工作包交付；阶段 1 只交付模块/契约/单测、不改现有调用点，阶段 2-4 按首次接线点逐步接入。

| 编号 | 补课项 | 新增文件 | 改造/接入文件 | 首次接线阶段 |
|---|---|---|---|---|
| 6.1 | 改前快照 + 逐轮可回滚（不依赖 Git/SVN） | `src/main/checkpoints.ts`、`src/shared/checkpoints.ts`、`src/ui/agent/Checkpoints.tsx` | `src/main/agentChanges.ts`、`agentService.ts`、`workspace.ts`、`shared/agent.ts`、`agent/Conversation.tsx`/`TaskPanels.tsx`/`Tools.tsx` | 阶段 2（A宝 写入前留点） |
| 6.2 | 统一权限模型（Ask / 自动 / 完全访问 + 项目级规则文件） | `src/main/permissions.ts`、`src/shared/permissions.ts`；项目内 `.ambai/permissions.json` | `src/main/main.ts`、`workspace.ts`、`agentService.ts`、`agentVerify.ts`、`keilTools.ts`、`projectRules.ts`、`agent/Preferences.tsx`/`ProjectRules.tsx` | 阶段 2（构建/写入/烧录）、阶段 3（调试） |
| 6.3 | 工具按需装载（按场景分组） | `src/main/toolGroups.ts`、`src/shared/toolGroups.ts` | `agentRoles.ts`、`agentCli.ts`、`agentService.ts`、`keilTools.ts`、`keilTools` 清单与 `keil_driver/schema.json`、`agent/Tools.tsx`/`toolItems.ts` | 阶段 2（构建/验证组）、阶段 3（调试验组）、阶段 4（面板） |
| 6.4 | 工具返回统一结构化（`ok/error_code/next_actions/risk`） | `services/keil_driver/contract.py`、`src/shared/keilDriver.ts` 封套类型 | `services/keil_driver/{main,errors,state,client,builder}.py`、`src/main/keilDriver.ts`、`keilTools.ts`、`keilPlan.ts`、`workspace.ts`、`agentVerify.ts`、`KeilBar`/`DebugSessionPanel`/`BuildLog` | 阶段 1（sidecar 全方法）、阶段 2-3（透传） |

### 6.1 改前快照 + 逐轮可回滚（不依赖 Git/SVN）

#### 落地范围

- 为 A宝 每次对工程文件的写入建立**独立于 Git/SVN 的检查点**：按“任务 → 轮次（一次 `apply`/一轮 A宝 修改）→ 文件”三层保存改前字节内容与清单；任意一轮可整轮退回，且回退操作本身可再撤销。
- 存储放在 AmbAI 工程数据目录（`store.folder(p)`）下，不写入工程目录、不改 `uvprojx`、不依赖 `.svn`、`svn`/`svnmucc` 或任何版本库：
  ```
  <store.folder(p)>/checkpoints/<taskId>/<roundId>/
    manifest.json
    files/<工程相对路径>        # 改前原始字节（保留编码/EOL）
  ```
  `manifest.json` 字段（version 1）：`{ version, taskId, roundId, changeSetId, createdAt, label, roundIndex, files: [{ file, beforeDigest, beforeSize, encoding, eol, backupPath, afterDigest?, status }], base: {kind:"checkpoint"|"project"|"none", ref?}, status: "prepared"|"applied"|"verified"|"rolledBack", build?: {…}, version?: "rNNN" }`。
- API（`src/main/checkpoints.ts`）：`record(p, changes)`（写盘前：独占创建目录、逐文件原样复制并回读校验 digest，任一文件失败即整体失败且不写任何目标文件）；`commit(p, roundId, changes)`（写后记录 `afterDigest`、`status=applied`）；`verify(p, roundId)`（验证通过后 `verified`，可关联 `Build`/本地版本）；`list(p, taskId?)`；`rollback(p, roundId)`（退回第 `roundId` 轮之前；默认撤销该轮及之后所有轮次，逆序逐文件回退；回退前先为当前磁盘状态生成“回滚前安全点”，回退本身也可再退回；写入前校验磁盘现有字节与记录 `afterDigest`/最近状态一致，不一致则拒绝并返回 `CHECKPOINT_CONFLICT` + `next_actions`，不盲目覆盖）；`discard` 不在首版提供，检查点随任务记录保留。
- 与现有“文件备份/SVN 本地版本”的关系：**双轨保留**——现有 `writeVerified` 写前复制到 `backups/`、本地 SVN `protect/complete` 继续工作（不破坏既有契约与授权范围）；检查点是 A宝 写入的**前置条件**，SVN 不可用/工程无 `.svn` 时回滚仍可用。回滚到某轮统一按“先检查点、再提示用户”——不自动回退本地 SVN（保留 `agentChanges.ts` L100 “Agent 无权自动回退或归档工程”的边界，用户显式点击检查点回滚属于用户操作，但仍需二次确认）。

#### 与现有代码的接入点（具体文件）

| 文件 | 现状 / 位置 | 接入方式 |
|---|---|---|
| `src/main/agentChanges.ts` | `original()` L55-64（要求 `eligible(file)` 本地 SVN 保护）；`protect` L218-228；`writeVerified` L94-106（写前备份到 `backups/` 并校验 digest L101-104）；`apply` L253-291（逐文件 `writeVerified`，L275-287）；`complete` L294-315（本地 SVN 保存版本，L311 `set.version="r"+…`） | `apply` 在 `writeVerified` 循环**之前**调用 `checkpoints.record(p, fresh)`（失败即中止、不返回改后状态）；写成功后 `checkpoints.commit(p, set.id, fresh)`；`complete` 成功后 `checkpoints.verify` 并写入 `version`；`protect/complete/original` 的 SVN 逻辑与 `eligible` 范围保持不变，新层不扩大可写范围 |
| `src/main/agentService.ts` | `trial` L1928-1957（隔离副本验证）、`verify` L1958-1976、`apply` L1977-2036（确认后写入并复验） | `apply` 确认前展示“本轮将留检查点”；确认后记录 `checkpointId` 到任务记录；新增用户触发的回滚请求（沿用 `withWorkspace` 工程锁与 `persist`，因不属 `canEdit` L195 拒绝的写入类 request，需要在 `canEdit` 动作白名单中新增只读以外的 `checkpoints.rollback` 并走 `permissions.decide`）；`trial` 写隔离副本不产生工程检查点 |
| `src/main/workspace.ts` | `confirm` L252-264、工程锁与 `handle()` L80+ | 新增 IPC `checkpoints`（`list/rollback`）；回滚前检查 Keil 调试状态与文件占用（阶段 2 起走 `keil_status`，调试中拒绝回滚），沿用 `confirm`（阶段 2 起由 §6.2 统一判定） |
| `src/main/files.ts` / `store.ts` | `writeVerified`、`atomic`、`digestBytes`、`store.folder(p)` | 检查点复制/回退复用现有原子写与字节校验，保证 GBK/UTF-8 BOM/CRLF 原样恢复；存储目录遵循 `store` 的安装目录/便携模式规则 |
| `src/shared/agent.ts` / `agentChanges.ts` | `ChangeSet`、`AgentChange`、Request 联合类型 | `ChangeSet` 增加可选 `checkpointId/roundIndex`；Request 增加 `checkpoints.list/rollback` 类型 |
| `src/ui/agent/Tools.tsx` / `toolItems.ts` | “文件备份”面板 id `backups`（`toolItems.ts` L3-57） | 文件备份面板增加“任务检查点”区并列出每轮；`src/ui/agent/Checkpoints.tsx`（新增）展示轮次、文件、digest、时间、关联构建/版本、回滚按钮与二次确认；回滚结果用统一封套提示 |
| `src/ui/agent/Conversation.tsx` / `TaskPanels.tsx` | 代码变更/任务面板 | 在每轮变更卡片上增加“回滚到本轮之前”入口（仅用户可点，模型无权直接触发） |
| `services/protection.py` / `handoff.ts` | 工程级保护副本与 SVN 交接排除清单 | 检查点位于 AmbAI 数据目录，不进入工程/交接包；`handoff.ts` 的工程内排除表无需放宽，仅在文档说明检查点不随工程交付 |

#### 纸面验收标准

1. 调用顺序可静态核对：`agentChanges.apply` 中 `checkpoints.record` 严格早于任何 `writeVerified`；`record` 失败路径不执行写盘并返回 `ok=false, error_code="CHECKPOINT_FAILED"` 封套（§6.4）。
2. 不依赖测试：`checkpoints` 模块与测试不 import/exec `svn`、不读 `.svn`、不调用 `handoff`/`versions`；无 `.svn` 的工程样本单测可完成“写入→检查点→回滚”。
3. 逐轮回滚正确性：连续 3 轮（改 2 个文件/轮，含 GBK 编码文件与 CRLF 文件）后，对任意轮 `rollback` 后磁盘字节与对应改前快照一致（逐字节比对），且回滚前安全点存在、可再次回退到回滚前状态。
4. 冲突保护：模拟外部修改（Keil 或用户改了磁盘）使当前 digest ≠ 记录值，`rollback` 拒绝覆盖并给出 `CHECKPOINT_CONFLICT` 与 `next_actions`（如“先查看差异/重新记录检查点”），不静默覆盖。
5. 轮次与关联信息完整：`manifest.json` 字段齐全（任务/轮次/序号/时间/文件/前后 digest/编码/EOL/状态/可选 `version` 与构建关联）；旧任务无检查点时 UI 显示“无检查点”，不报错。
6. 不破坏既有契约：本地 SVN 不可用时 `protect/complete` 行为与现在一致；`original()` 的 `eligible` 范围未扩大；检查点回滚需要用户二次确认，模型工具清单中不存在直接回滚工具。

#### 与既有阶段的关系

- **阶段 1**：交付 `checkpoints.ts`/共享类型/单测与纸面验收（独立于 Keil sidecar，可并行）；不接现有 `apply`，旧流程行为不变。
- **阶段 2**：`agentChanges.apply` 写入前留检查点，首次形成“可逐轮回滚”的用户可见能力；与 §6.2 权限模型配合（回滚属于需确认的写操作；`auto` 档是否允许自动回滚需在规则文件显式配置，默认仍 Ask）。
- **阶段 3**：可选在进入调试/烧录前自动留一个“上板前”检查点（默认只对 A宝 自己写入的轮次留点，上板前检查点由规则文件开关决定），便于硬件验证后回到验证前状态。
- **阶段 4**：`Checkpoints.tsx` 并入“文件备份/代码变更”面板；删除 IDE 后旧 `backups` 入口收敛为同一展示；`store` 清理 IDE 偏好时保留检查点目录。
- **阶段 5**：迁移/备份/交接入口统一说明“工程备份 ≠ 任务检查点”；契约测试收口。
- **对 qa 构建产物**：旧 qa-31…46 不含检查点，行为不变；阶段 2 新 qa 起任务记录新增 `checkpointId`/`roundIndex`，`out/test` 需补检查点夹具；新模块重编后进入 `out/main.cjs`。

---

### 6.2 权限收敛成统一模型（Ask / 自动 / 完全访问 + 项目级规则文件）

#### 落地范围

- 建立**单一权限判定入口** `decide(action, context)`，统一当前散落在多处的单点确认/信任弹窗；三档模式：
  - **`ask`（默认）**：除只读外，每次有副作用的动作都弹确认，展示动作、`risk` 等级、影响范围、目标工程/文件、镜像/检查点信息，默认焦点“取消”。
  - **`auto`（自动）**：工程内可逆/可恢复动作自动执行（只读、源码写入并留检查点、构建/重建/清理、回放/模拟、创建检查点/本地备份）；**硬件副作用与不可逆/外部动作仍询问**：烧录（`keil.flash`）、可能自动下载的进入调试（`keil.enter_debug`）、整片擦除、复位/运行控制（首次进入该调试会话或每次由规则配置）、正式发布/交付/归档、SVN 远程更新/提交。
  - **`full`（完全访问）**：除**硬边界**与项目规则 `never` 外不再逐项询问；仍写审计、界面显示风险提示（烧录前必须展示目标与镜像信息，不隐藏动作），可回退操作仍先留检查点。
- 统一枚举：
  - `risk`：`read_only` < `project_write` < `project_admin` < `debug_control` < `hardware_write` < `release`；另设 `irreversible: true` 标记整片擦除、覆盖式恢复等。
  - `action`（前缀域）：`project.read / agent.apply / project.build / project.migration / project.standard / svn.local / svn.remote / keil.flash / keil.eraseAll / keil.enter_debug / keil.debug.control / keil.breakpoint / release.local / release.publish / archive.* / backup.restore` 等；每个动作有固定 `risk`、是否可逆、是否需要检查点。
- 判定顺序（固定优先级，不可被档位绕过）：
  1. **硬边界**：任务当次明确限制（复用 `canEdit` 语义，`agentRoles.ts` L209-234 的“只读/先讨论/不要改”）、`workspace.ts` 的路径边界（`inside/relative` L22-30）、凭据/共享/发布渠道规则、项目规则 `never`；
  2. **项目规则文件**：`.ambai/permissions.json` 的 `rules` 精确/通配匹配（具体 action 优先于 `keil.*` 这类前缀通配）；`never` 等价于 deny；
  3. **当前档位**：全局默认档（设置中心）+ 项目级 `mode` 覆盖；
  4. **默认**：`ask`。
  输出 `{decision:"allow"|"ask"|"deny", reason, source:"task-limit"|"hard-boundary"|"project-never"|"project-rule"|"project-mode"|"mode"|"default", risk, irreversible}`，并写入审计记录（时间、动作、参数摘要、档位、命中的规则、用户选择）。
- 项目级规则文件 `.ambai/permissions.json`（普通文件，沿 `projectRules.ts` L18-36 对 `.ambai/AGENTS.md` 的校验方式：拒绝对符号链接/非普通文件，限制大小与未知字段）：
  ```json
  {
    "version": 1,
    "mode": "ask",
    "rules": [
      { "action": "project.build", "mode": "auto" },
      { "action": "agent.apply", "mode": "auto", "requireCheckpoint": true },
      { "action": "keil.debug.control", "mode": "ask" },
      { "action": "keil.*", "mode": "ask" }
    ],
    "never": ["release.publish", "archive.share"]
  }
  ```
  文件缺失/损坏/未知字段 → 回退全局档（默认 `ask`）并在界面提示，**绝不静默按 `full` 处理**；`full` 不能突破硬边界与 `never`。
- 现有散落确认点盘点（全部收拢到 `permissions.decide`，`ask` 时由统一确认实现渲染）：

| 现有位置 | 现动作 | 收拢后的 action（risk） |
|---|---|---|
| `src/main/workspace.ts` L252-264 `confirm()` 工具函数；L267-280 `checkDevice`（板卡/布局变化确认）；L787 `eraseMainFlash`；L883 `download`；L568 `delivery`；L547 `fieldChange`；L770 探针重选 | 各自文案的确认框 | `keil.flash`（`hardware_write`）、`keil.eraseAll`（`hardware_write`+`irreversible`）、`agent.apply`（`project_write`）、`release.local`（`release`）、`project.write`（`project_write`）；J-Link 相关确认随 `flash.ts`/探针删除消失 |
| `src/main/main.ts` L503-519 `trust()`；`agentService.ts` L1937（验证信任）、L1993（写入信任）；`agentVerify.ts` L40-52 `verificationApproval` | 按目标+配置绑定的构建信任/写入确认 | `project.build`（`project_write`）、`agent.apply`（`project_write`，需检查点） |
| `src/main/flash.ts` L41/L43 擦除两级确认（随文件删除） | 显式擦除确认 | `keil.eraseAll`（`hardware_write`+`irreversible`），由 `keil_flash` 前的统一判定替代 |
| `src/main/migration.ts` L31/L73、`migrationCheck.ts` L34 | 迁移预览/应用/检查确认 | `project.migration`（`project_admin`） |
| `src/main/product.ts` L74/L118 | 产品发布/副本确认 | `release.local` / `project.copy`（`release` / `project_admin`） |
| `src/main/reports.ts` L244、`review.ts` L128/L216 | 报告/复盘确认 | `project.write` / `project_admin` |
| `src/main/svnTeam.ts` L26/L96 | 团队同步/远程确认 | `svn.remote`（`project_admin`，`auto` 下仍询问） |
| 新增：`keil.enter_debug`（`hardware_write` 若会自动下载，否则 `debug_control`）、`keil.debug.control`、`keil.breakpoint`、`keil.set_target` 等 | 进入调试/运行控制/断点 | 由 §3.3 工具表与 `schema.json` 声明，阶段 3 接入 |

#### 与现有代码的接入点（具体文件）

| 文件 | 接入方式 |
|---|---|
| `src/main/permissions.ts`（新增） | `decide()`、动作表、全局档位读写（`store` 设置键）、项目规则文件读取/校验/合并、审计记录写入；唯一调用 `dialog.showMessageBox`/确认框的实现（替换 `workspace.ts` L252 `confirm` 的工具函数体为调用 `permissions.confirm()`，保持旧调用签名兼容） |
| `src/shared/permissions.ts`（新增） | `PermissionMode = "ask"|"auto"|"full"`、`ActionId`、`RiskLevel`、`PermissionRule`、`PermissionDecision`、`DecideRequest` 类型；与 `shared/keilDriver.ts` 的 `risk` 共用同一 `RiskLevel` |
| `src/main/main.ts` | L503-519 `trust()` 回调改为调用 `decide("project.build", …)`，保留“构建可能执行项目中的脚本”等既有文案作为 `ask` 描述；`main.ts` L375-382 截图等只读操作不受权限影响 |
| `src/main/workspace.ts` | `confirm` 内部实现委托 `permissions.ts`；`download/eraseMainFlash/checkDevice/delivery/fieldChange` 等改为 `decide` 后按 `allow/ask/deny` 处理；`checkDevice` 的板卡核对逻辑保留（若保留设备信息读取），确认流程并入统一 risk |
| `src/main/agentService.ts` | L1937/L1993 的 `trust` 调用改为 `decide("agent.apply")`；`apply` 的确认文案由 `permissions.ts` 生成（合成动作、risk、将留检查点的轮次与文件）；`canEdit` 的动作白名单与新动作同步 |
| `src/main/keilTools.ts`（新增） | 每个工具的 `risk` 来自 `schema.json`/`shared/keilDriver.ts`；执行前调 `permissions.decide(tool.action)`，`ask` 返回“待确认”并交由 UI 统一确认，`deny` 返回封套 `PERMISSION_DENIED` |
| `src/main/projectRules.ts` | 沿用 `.ambai/AGENTS.md` 的读取校验方式（L18-36 大小/符号链接检查），新增 `.ambai/permissions.json` 的读取/保存（保存走 `writeVerified` 与 digest 冲突检查），或由专用 `permissionsFile.ts` 承担并由 `projectRules.ts` 引用 |
| `src/ui/agent/Preferences.tsx`、`src/ui/agent/ProjectRules.tsx`、`Settings*.tsx` | 设置中心提供全局默认档位（三档单选 + 说明与风险矩阵）；工程页提供项目规则文件的结构化展示/编辑（模式 + 规则列表 + `never` 红线），校验失败禁止保存并提示 |
| `src/main/agentChanges.ts`、`migration.ts`、`product.ts` 等 | 删除各自手写 `ctx.confirm(...)` 选择分支，统一 `decide` 后由共享确认 UI 展示；审计记录在 `taskTrace`/任务记录中留痕 |

#### 纸面验收标准

1. **单一入口**：所有有副作用动作的确认/信任都经过 `permissions.decide`；全局 grep 中业务文件不再直接调用 `dialog.showMessageBox`/`confirm(` 弹确认（`workspace.ts` 的 `confirm` 仅作为 `permissions.confirm` 的兼容包装），每个现有 `trust/confirm` 调用点都有对应 action 行。
2. **行为矩阵单测**：`ask` 下除 `read_only` 全部 `ask`；`auto` 下 `project_write`/可逆 `project_admin`（写入含检查点、构建、回放/模拟、本地备份）`allow`，`hardware_write`/`debug_control`/`release`/`svn.remote` 仍 `ask`；`full` 下除硬边界、`never`、任务当次限制外 `allow`，但 `irreversible` 动作仍展示摘要并要求确认（或按规则明确配置，默认保留一次确认）。
3. **硬边界优先**：任务当次 `canEdit` 只读/先讨论（`agentRoles.ts` L209-234）永远 `deny`；路径越界（`workspace.ts` L22-30）永远 `deny`；`never` 优先于 `full`；规则优先级与命中 `source` 在测试中可见。
4. **规则文件健壮性**：`permissions.json` 未知字段/非法档位/非数组 `rules` 被拒绝；文件是符号链接或超大文件拒绝；缺失/损坏回退全局档（默认 `ask`）且不崩溃；保存前展示差异/确认。
5. **审计与可见性**：每次 `decide` 产生审计记录（动作、risk、档位、规则来源、决定、用户选择）；界面上的档位/项目规则修改即时生效并在同屏说明“当前档位与项目规则”。
6. **与工具封套一致**：`keilTools.ts` 的 `PERMISSION_DENIED`/`PERMISSION_ASK_NEEDED` 返回符合 §6.4 封套；`next_actions` 中的动作不会绕过 `decide` 自动执行。

#### 与既有阶段的关系

- **阶段 1**：交付 `permissions.ts`/规则文件 schema/动作表/单测与纸面验收；**不替换**现有确认弹窗（旧行为继续工作），避免阶段 1 同时动大量调用点。
- **阶段 2**：构建 trust（`main.ts` L503）、A宝 写入确认（`agentService.ts` L1937/L1993）、Keil 构建/烧录/进入调试确认首批切到 `decide`；旧 `flash.ts` 的 J-Link 擦除确认随文件删除；`keilTools.ts` 挂入统一判定。
- **阶段 3**：调试控制/断点/读值工具的 `risk` 与确认接入；`enterDebug` 根据工程 `UpdateFlashBeforeDebugging` 值动态定级（`hardware_write` 需确认，`debug_control` 在 `auto` 下可放行并记录）。
- **阶段 4**：设置中心/工程规则编辑入口、统一确认 UI 与审计展示落地；删除 IDE 遗留单点确认（`flash.ts`、`checkDevice` 中 J-Link 部分等）；`workspace.ts confirm` 收敛为唯一渲染实现。
- **阶段 5**：确认无旁路、规则文件文档与迁移说明（新工程模板包含默认 `ask` 的 `.ambai/permissions.json` 示例；`protection.py`/`handoff.ts` 明确该文件是否随工程备份/交接——建议随工程交付并在 `.ambai` 忽略规则中核对）。
- **对 qa 构建产物**：旧 qa 的确认弹窗与信任流程不变；新 qa 起新增权限档位、`.ambai/permissions.json` 与审计字段，`out/test` 夹具/UI 回归需补三档与规则文件场景；旧 qa 产物不受影响。

---

### 6.3 工具按需装载（按场景分组装载 A宝 工具）

#### 落地范围

- 把 A宝 可见工具从“静态全量枚举 + 全量说明”改为**按场景分组、每轮只装载当前场景需要的组**；目的：缩小提示词占用、降低注意力稀释（参考 `mdk_agent_mcp` README L752 的实测教训：246 个工具全量塞入会显著降智，因此它默认只暴露 42 个，再按需 `tool_search` 展开），同时缩小模型可提议的表面（装载集合即白名单）。
- 工具来源单一：面板导航类（现有 `agentRoles.ts` L39-55 的 14 个 id 与 §4.2 面板清单）+ Keil 工具类（§3.3，定义来自 `services/keil_driver/schema.json`，含 `group/risk/action`）+ 只读查询类（知识库/工程检索，现有能力）。每条 `ToolSpec = {name, group, description, inputSchema, risk, action}`。
- 分组与场景（首版）：

| 分组 | 工具/面板 | 默认装载场景 | 说明 |
|---|---|---|---|
| `base` | `keil_status`、`keil_read_build_log`、`knowledge`、`permissions` 面板；当前角色允许的面板导航 id | 始终 | 只读；不装载写/硬件工具 |
| `analysis` | 工程检索/资料/事实查询/蓝图（只读面板） | 问答、分析、评审 | 不装载任何 `keil_*` 写/调试工具 |
| `edit` | 源码候选替换协议（现有 `assemble` L433-462）+ `checkpoints` 面板（只读列出） | 用户要求修改代码 | 不装载 Keil 工具；回滚仍由用户点击 |
| `verify` | `keil_build`、`replay`/`simulation` 面板、报告/测试中心面板 | 用户要求编译/回归/验证 | 不装载 `keil_flash/keil_enter_debug` |
| `hardware` | `keil_flash`、`keil_enter_debug`、`keil_exit_debug`、断点/运行控制/读变量/读寄存器/读内存、调试计划面板、Keil 窗口截图 | 用户明确要求烧录/上板/调试/抓现场 | 进入需用户明确意图或当前已有调试会话；退出调试/任务结束自动收起 |
| `project` | 标准化/迁移/SVN/产品副本/资源中心/设置面板 | 工程管理、迁移、发布前检查 | 面板类为主；迁移/发布执行仍走 §6.2 确认 |
| `release` | 交付/发布/归档（默认仅用户手动入口；**不装载给模型**，延续 `agentRoles.ts` L614“设备、归档和发布操作不能交给模型执行”） | 不自动装载 | 如需模型建议，只给只读检查工具 |

- 装载器 `src/main/toolGroups.ts`：
  ```ts
  loadToolGroups(ctx: { intent: TaskIntent; role: AgentRole; project: Project; mode: PermissionMode;
                         hasDebugSession: boolean; taskLimits?: TaskLimits }): {
    groups: GroupName[]; tools: ToolSpec[]; panelIds: string[];
    prompt: string; schemaBytes: number;
  }
  ```
  - 由主进程在每轮调用模型前计算：`intent` 来自任务目标/最新用户消息/当前面板（如处于调试会话则 `hardware` 会话内保持），`role` 限制（主助手/实施/复核；复核不装载写/硬件工具，图片仍按 `agentRoles.ts` L352 不传），`taskLimits`（只读/先讨论 → 只装只读组），`hasDebugSession` 决定 `hardware` 的进入/保持。
  - 预算与降级：单轮工具数上限（建议 ≤ 12 个）与 schema 字节上限（建议 ≤ 4KB）；超限时按 `base > 当前场景 > 其它` 截断，并在响应中返回 `next_actions` 提示“本轮仅装载 X 组，如需其它能力请明确说明场景”，不静默丢弃已装载工具的必需参数。
  - 白名单执行：`keilTools.ts`/`agentService.ts` 只接受**本轮已装载集合**内的工具调用；模型输出未装载工具（如提示注入或幻觉）→ 拒绝并返回统一封套 `{ok:false, error_code:"TOOL_NOT_LOADED", risk:"read_only", next_actions:[…]}`，不落审计为“已执行”。
- 与现有角色/扩展机制：`agentRoles.ts` 的 `tools` 字段由静态 zod enum（L39-55）改为按 `panelIds` 生成的枚举；`requestReply` 不再固定拼接全量工具说明（L606-617），改为注入 `loadToolGroups().prompt`；`skills`/`mcp` 扩展（`requestReply` L384-388、`agentService.ts` L1627 `this.enabled(p)`、`shared/agent.ts` L149-151 `AgentExtensions`）保持现有启用逻辑，但 `mcp`/`skills` 的说明也按当前场景裁剪；离线 `mdk_guide`（`agentCli.ts` L646-652）保留为按需查询，不默认铺开全部文档。

#### 与现有代码的接入点（具体文件）

| 文件 | 接入方式 |
|---|---|
| `src/main/agentRoles.ts` | L39-55 `tools` zod 枚举改为由 `panelIds` 生成；L606-617 工具说明段替换为 `toolPrompt`；L188 协议说明补充“可调用的 Keil 工具仅限本轮装载清单”；L433-462 `assemble`/工具调用解析增加 `keil_*` 动作类型；角色差异（L352 复核不传图、L384-388 skills/mcp）保持并按装载组裁剪 |
| `src/main/toolGroups.ts`（新增）+ `src/shared/toolGroups.ts` | 分组表、场景意图识别、预算截断、`ToolSpec` 聚合；从 `services/keil_driver/schema.json`（经 worker 或 sidecar 读取并缓存）与面板清单生成；单测校验与 `permissions.ts` 动作表一致 |
| `src/main/keilTools.ts`（新增） | 白名单以本轮 `tools[].name` 为准；调用前校验 `tool.group` 属于已装载组；拒绝路径返回 `TOOL_NOT_LOADED` 封套 |
| `src/main/agentService.ts` | 每轮请求前调用 `loadToolGroups` 并把结果传入 `agentRoles.requestReply`；任务记录保存 `loadedGroups` 与工具调用列表；`ctx.enabled`（L1627）不变；阶段 2 起 `apply` 确认由 §6.2/§6.1 处理 |
| `src/main/agentCli.ts` | 隔离配置（L318-351 禁用 shell/view_image/computer_use/全量 MCP）保持不变；注入模型的消息只含装载组说明与 schema；`catalog`（L597-652）不再默认把全部能力列给模型，只列当前可装载组与按需查询入口 |
| `src/ui/agent/toolItems.ts` / `Tools.tsx` | 面板菜单按当前场景置顶/折叠（不删除用户可见入口，仅调整默认展示）；`toolItems.ts` L3-57 五组清单与 `toolGroups.ts` 共用面板 id，删除重复硬编码 |
| `src/main/agentVerify.ts` / `keilPlan.ts`（新增） | 验证链与调试计划是主进程内部流程，不进入模型工具清单；仅把结果作为证据回传 |

#### 纸面验收标准

1. **单一清单**：`services/keil_driver/schema.json`、`shared/toolGroups.ts`、`permissions.ts` 动作表三方对每个工具/动作一致（名称、`group`、`risk`、`action`），单测无遗漏/重复；`agentRoles.ts` 中不再有静态全量工具硬编码说明。
2. **典型场景装载结果可核对**：只读问答仅 `base+analysis`（不含 `keil_build/flash/debug*`）；改代码仅 `base+edit`；验证仅 `base+verify`；调试/上板才装载 `hardware` 组；`release` 默认不装载给模型。场景切换后下一轮立即重新装载。
3. **白名单有效**：调用未装载工具返回 `ok:false, error_code:"TOOL_NOT_LOADED"` 封套且不执行任何副作用；已装载工具的 `risk/action` 与 §6.2 判定一致；`tool` 字段仍只允许当前 `panelIds`。
4. **预算可控**：工具数量/schema 字节超限时按规则截断并在 `next_actions`/提示中说明；默认不把 `mdk_guide` 全量文档与全部 Keil 工具塞进每轮提示词；对同一任务在多轮间不重复膨胀（装载结果与上一轮相同可复用）。
5. **角色隔离**：复核角色不装载写/硬件工具且不接收图片；实施/主助手按场景与权限档位装载；模型仍无法通过任何装载组获得 shell/任意 MCP/任意命令窗口入口。

#### 与既有阶段的关系

- **阶段 1**：交付分组表、`toolGroups.ts` 装载函数、schema 聚合与单测（可用假 schema 与现有面板枚举验证）；不接入 `agentRoles.ts` 请求流程，旧提示词与工具枚举行为不变。
- **阶段 2**：`agentRoles.ts` 改为按装载结果生成 `tools` 枚举与提示词；`keil_build/keil_read_build_log/keil_status` 进入 `verify`/`base` 组并首次按需装载；校验未装载拒绝。
- **阶段 3**：`hardware` 组（烧录/进入调试/断点/读值/窗口截图）接入，仅调试或明确上板意图时装载；调试会话结束自动卸载。
- **阶段 4**：`toolItems.ts` 面板按场景展示，清理 `agentRoles.ts`/`toolItems.ts` 重复清单；文档与离线说明书从 schema 自动生成。
- **阶段 5**：收口提示词与工具一致性测试；历史 `mdk_guide` 与旧静态枚举说明清理。
- **对 qa 构建产物**：旧 qa 的提示词/工具枚举不变；新 qa 起模型输入随场景变化，`agentRoles.test.ts`/`agentCli.test.ts`/`agent-guide-ui.mjs` 需同步断言；`out/ui` 菜单展示顺序变化。

---

### 6.4 工具返回统一结构化（`ok / error_code / next_actions / risk`）

#### 落地范围

- Keil 驱动层自设计之初所有方法返回统一封套（JSON 对象，主进程与模型侧均按此解析）：
  ```jsonc
  // 成功
  {
    "ok": true,
    "error_code": null,
    "message": "",
    "next_actions": [],
    "risk": "project_write",
    "state": "ready",
    "data": { "exitCode": 0, "warnings": 2, "logPath": "…", "diagnostics": [] },
    "diagnostics": null
  }
  // 失败
  {
    "ok": false,
    "error_code": "UVSOCK_TIMEOUT",
    "message": "调试命令 0x2028 在 15s 内无响应",
    "next_actions": [
      { "code": "reset_connection", "label": "复位 UVSOCK 连接后重试", "tool": null },
      { "code": "check_keil_dialog", "label": "查看并关闭 Keil 模态对话框", "tool": null }
    ],
    "risk": "debug_control",
    "state": "error",
    "data": { "console": ["…"], "logTail": "…" },
    "diagnostics": { "keilAlive": true, "portListening": true, "modalDialogs": ["Options for Target"] }
  }
  ```
- 字段契约：
  - `ok: boolean`：唯一成功判据；不再依据 UVSOCK `status==0`、文本是否匹配或退出码 0 单独判定。
  - `error_code: string | null`：稳定枚举（成功为 `null`）。首版至少包含：`KEIL_NOT_RUNNING`、`UVSOCK_DISABLED`、`PORT_CLOSED`、`UVSOCK_TIMEOUT`、`KEIL_LOST`、`KEIL_MULTI_INSTANCE`、`STATE_CONFLICT`、`INVALID_PARAM`、`BP_PARSE_OR_REJECTED`、`BP_NOT_FOUND`、`PARSE_FAILED`、`UV4_TIMEOUT`、`UV4_BUILD_FAILED`、`UV4_FLASH_FAILED`、`DRIVER_UNAVAILABLE`、`DRIVER_PROTOCOL_MISMATCH`、`CANCELLED`、`PERMISSION_ASK_NEEDED`、`PERMISSION_DENIED`、`TOOL_NOT_LOADED`、`CHECKPOINT_FAILED`、`CHECKPOINT_CONFLICT`、`INTERNAL_ERROR`。
  - `message: string`：面向用户的可读说明，不拼接内部 traceback。
  - `next_actions: Array<{code:string; label:string; tool?:string|null; args?:object}>`：可执行的下一步建议；**可恢复失败必须至少 1 项**；`tool` 只能指向当前装载集内的只读查询/面板或用户可点的安全入口，**不能**是自动执行写硬件/发布的指令；主进程可将 `next_actions` 渲染为按钮，点击后仍走 §6.2 判定。
  - `risk: "read_only"|"project_write"|"project_admin"|"debug_control"|"hardware_write"|"release"`：本次尝试动作的风险等级（与 §6.2 共用枚举）；失败时也返回，便于 UI/权限审计知道“失败的是什么级别的操作”。
  - `state`：动作结束后驱动对外状态（§2.3）；`data`：方法特定成功数据；`diagnostics: object|null`：仅调试排障用的结构化信息（命令窗口原文摘要、日志尾部、模态框标题等），**不直接进入模型上下文、不向模型暴露全文路径**，由 UI 折叠展示，需要给模型时只给经过主进程裁剪的摘要。
- 分层职责：
  - **sidecar**（`services/keil_driver/contract.py`/`errors.py`）：仅通过 `ok(data, risk, state)` / `fail(error_code, message, next_actions, risk, state, data?, diagnostics?)` 构造返回；`main.py` 顶层捕获未预期异常 → `INTERNAL_ERROR` 封套（traceback 只写 stderr/日志，不进 `message`）。
  - **主进程**（`src/shared/keilDriver.ts`、`src/main/keilDriver.ts`）：传输层错误（spawn 失败、IPC 超时、sidecar 崩溃、协议不符）归一为同一封套（`DRIVER_UNAVAILABLE`/`UVSOCK_TIMEOUT`/`CANCELLED` 等）；`keilTools.ts` 对模型侧做裁剪（保留 `ok/error_code/message/next_actions/risk` + 结果摘要 + 证据引用，去掉 `diagnostics` 原文/绝对路径/完整日志）；`workspace.ts` 的新 IPC（`keil*`、`checkpoints*`、`permissions*`）全部返回封套，旧的非 Keil IPC 保持现状（不动老契约）。
  - **上层**：`keilPlan.ts`/`agentVerify.ts` 以 `ok` 为唯一判据，把 `error_code` 映射为步骤结果与可读文案；`KeilBar`/`DebugSessionPanel`/`BuildLog`/`Checkpoints` 统一按封套渲染状态、错误与 `next_actions`（例如 `KEIL_NOT_RUNNING` 展示“在 Keil 开启 UVSOCK”指引）；`agentRoles.ts` 的工具结果证据统一为封套裁剪后 JSON；旧 `services/worker.py` 的 `{version,ok,value|error}` 与旧 IPC 不强制改造，仅在 `keilTools.ts` 边界按需包装/归一，避免阶段 2 大范围改老接口。

#### 与现有代码的接入点（具体文件）

| 文件 | 接入方式 |
|---|---|
| `services/keil_driver/contract.py`（新增）、`errors.py`（新增） | 封套构造器、`ErrorCode`/`RiskLevel` 常量、`next_actions` 构造辅助（如 `enable_uvsock_action()`、`retry_connect_action()`）；所有 handler 只允许返回构造器产物；`schema.json` 与 `test_keil_contract.py` 枚举一致性检查 |
| `services/keil_driver/{main,state,client,builder,uvprojx}.py` | 每个方法成功/失败路径改用构造器；把 §2.5 表格中的 `error_code` 与 `next_actions` 落实；`BP_PARSE_OR_REJECTED` 的 `diagnostics.console` 保留窗口原文但截断长度；超时/断线/模态框诊断集中生成 |
| `src/shared/keilDriver.ts`（新增） | `KeilResult<T>`、`ErrorCode`、`NextAction`、`PermissionRisk`（复用 `permissions.ts`）类型；`IPC_TIMEOUT`/`DRIVER_UNAVAILABLE` 等传输层错误码 |
| `src/main/keilDriver.ts`（新增） | 每个请求 resolve 为 `KeilResult`（不再抛裸 Error）；spawn/超时/崩溃/协议不符归一封套；事件通知（log/state）不含封套但附带当前 `state/risk` 上下文 |
| `src/main/keilTools.ts`（新增） | 返回给 A宝 的裁剪封套：`ok/error_code/message/next_actions/risk` + `summary`/`evidence`；不把 `diagnostics`、绝对路径、日志全文交给模型；`PERMISSION_ASK_NEEDED/DENIED`、`TOOL_NOT_LOADED` 由主进程生成同封套 |
| `src/main/keilPlan.ts`（新增）、`agentVerify.ts` | 以 `result.ok` 判步骤成败；失败时把 `error_code`/`next_actions` 写入步骤记录与 A宝 证据；`agentVerify` 的 Renode/GCC 删除沿用 §1.3.1 |
| `src/main/workspace.ts` | 新 IPC `keil.*`/`checkpoints.*`/`permissions.*` 返回封套；旧 `confirm`/构建/迁移等 IPC 暂维持现有返回形态（阶段 2/4 再逐步收敛）；渲染层统一错误展示组件读取 `error_code/next_actions/risk` |
| `src/ui/agent/KeilBar.tsx`、`DebugSessionPanel.tsx`、`BuildLog.tsx`、`Checkpoints.tsx`（新增） | 按 `ok` 着色状态；失败展示 `message` + `next_actions` 按钮（点击触发安全入口/设置/帮助，不自动绕过权限）；`risk` 用于确认文案与危险按钮样式；`diagnostics` 折叠区仅用户展开可见 |
| `services/worker.py` 与 `agentCli.ts`/`agentMcp.ts` | 不强制改旧分析协议；离线说明书从 `schema.json`（封套/错误码/工具分组）生成，避免文档与实现漂移 |

#### 纸面验收标准

1. **封套完整性**：每个 sidecar 方法（含成功、业务失败、超时、连接丢失、非法参数、顶层异常）在测试中至少一条断言检查 `ok/error_code/message/next_actions/risk/state/data` 字段存在且类型正确；`ok=true ⇒ error_code === null`；`ok=false ⇒ error_code ∈ 枚举`；不存在裸字符串/裸异常返回。
2. **`next_actions` 可用**：可恢复错误（`KEIL_NOT_RUNNING/UVSOCK_DISABLED/PORT_CLOSED/UVSOCK_TIMEOUT/BP_PARSE_OR_REJECTED` 等）至少给出 1 项；`tool` 字段若存在必须属于当前装载集合或安全面板；`next_actions` 不会自动执行副作用动作。
3. **`risk` 正确**：同一方法在不同上下文（如 `enterDebug` 是否触发自动下载）的 `risk` 取值符合 §6.2 定义，并在测试中固定；只读方法（`status/readBuildLog/readVariable/readRegisters/readMemory/listBreakpoints`）`risk="read_only"`。
4. **模型侧裁剪**：`keilTools.ts` 返回给模型的 JSON 不含 `diagnostics` 原文、绝对路径、完整日志或 Python traceback；仅含封套核心字段 + 摘要/证据引用；单测覆盖超长日志/中文路径/GBK 诊断的裁剪。
5. **一致性**：`schema.json`、`shared/keilDriver.ts`、`contract.py` 的错误码/风险枚举三方一致（`test_keil_contract.py` 或 TS 测试校验），离线说明书/文档中的错误码不出现未定义值；JSON 均可 UTF-8 序列化、无 NaN/Infinity。
6. **旧接口不破坏**：`worker.py` 既有 op 的返回格式与旧 IPC 行为在阶段 2 不被改动（旧测试仍通过），新封套只用于新接口与 `keil_*` 工具。

#### 与既有阶段的关系

- **阶段 0**：冻结封套字段、`error_code`/`risk`/`next_actions` 枚举与裁剪规则（与状态机、工具表一起评审）。
- **阶段 1**：`keil_driver` 自第一版起**全部方法**按封套返回并完成契约测试；`src/shared/keilDriver.ts` 类型落地；`checkpoints/permissions/toolGroups` 的失败返回同步采用同一错误码风格（`CHECKPOINT_*`/`PERMISSION_*`/`TOOL_NOT_LOADED`）。
- **阶段 2**：`keilDriver.ts`/`keilTools.ts`/`keilPlan.ts`/`agentVerify.ts` 透传与裁剪；构建/烧录/读日志的 UI 展示按封套渲染；`next_actions` 首次出现在确认/失败提示中。
- **阶段 3**：调试工具全部复用同一封套（断点/寄存器文本解析失败统一为 `BP_PARSE_OR_REJECTED`/`PARSE_FAILED` + `diagnostics.console`），`risk` 区分 `hardware_write`/`debug_control`/`read_only`。
- **阶段 4**：UI 统一错误/下一步组件，删除零散错误文案拼接；权限/检查点界面同样读取封套；离线说明书由 schema 生成。
- **阶段 5**：全量契约回归与文档收口；后续如需统一 `worker.py` 旧协议，另立任务，不在本方案内扩大范围。
- **对 qa 构建产物**：旧 qa-31…46 的 IPC/工具返回不变；新 qa 起 `out/main.cjs`/工具输出结构变化，`out/test` 的 driver/工具夹具按封套生成；旧 `out/qa*-*.log` 保留不改写。

---

## 7. 风险与未确认项

> 均为纸面分析结论；未实机验证，需在阶段 1-3 的实机/联调中逐项确认。参考仓库真机结论主要来自 STM32F401/STM32F4 示例（`docs/PITFALLS.md` L143、L616；`README.md` L28、L197），不能直接外推到国产芯片。

### 7.1 国产芯片（AT32 / GD32）在 Keil 调试下的支持

- **事实/契约**：UVSOCK 是 Keil µVision 的调试插件通道，不绑定芯片厂商；但进入调试、断点、读寄存器、读变量、Flash Download 都依赖 Keil 工程里的器件选择、DFP（Device Family Pack）、调试器驱动（J-Link/CMSIS-DAP/ST-Link）与 Flash 算法（`README.md` L197、L902-913 的前提；`mdkdebug/uvprojx.py` 只读的是工程配置本身）。
- **现状**：AmbAI 当前实板调试只针对 `AT32F423CCT7`，走 J-Link GDB Server + Renode repl（`platforms/at32f423cct7.repl`、`README.md` L75 的本机 µVision 5.35.0.0）；参考 `mdk_agent_mcp` 的调试实测例子是 STM32F401/F4（`docs/PITFALLS.md` L143、L616），部分外设/看门狗探测逻辑明确按 STM32 寄存器写（如 `DBGMCU_APB1FZ` 探测，见 `docs/PITFALLS.md` L360-366），**不可直接照搬**到 AT32/GD32。
- **未确认**：
  1. 目标机器是否已安装 Artery / GigaDevice 的 Keil DFP，且 Keil 能正常进入调试（这是 UVSOCK 全部能力的前提）；若只支持 GCC/CMake 流程，需先补 Keil 支持或在 Keil 中配置 CMSIS-DAP/J-Link。
  2. 国产芯片的 SVD/寄存器名在 UVSOCK `UV_DBG_READ_REGISTERS` 与 `calc_expression` 下的可见性、寄存器组差异。
  3. Cortex-M 内核差异：AT32F423 为 Cortex-M4（有 DWT 观察点/FPB 硬件断点），若后续涉及 Cortex-M0/M0+（如 GD32E 系列入门型号）则无 DWT 观察点、硬件断点数量有限，观察点/硬件断点能力需按芯片降级。
  4. 目标板调试探针（J-Link/CMSIS-DAP）与 Keil 版本组合下的实测表现；本方案按要求不做实机验证。
- **缓解**：驱动层不内置任何厂商寄存器地址；芯片相关能力从工程/DFP/SVD 读取；首版提示“支持范围以 Keil 能正常调试为准”，对不支持的芯片给出明确错误而不是半成功。

### 7.2 UVSOCK 版本差异

- **事实**：UVSOCK 协议是参考仓库按 KeilAssistant 实现整理的非公开 ABI（`mdkdebug/uvsock.py` L5-19）；命令码、状态码、响应/异步消息格式可能随 µVision 版本/补丁变化（参考 `get_version` L256 返回 hex，未做语义化版本校验）。本机 README 记录 µVision 5.35.0.0（`README.md` L75）；参考仓库示例环境为 uVision 5 + UVSOCK 插件（`README.md` L197），没有跨版本兼容矩阵。
- **未确认**：5.35/5.36/5.3x 各版本在 `UV_DBG_READ_REGISTERS`、`UV_DBG_CALC_EXPRESSION`、`UV_DBG_EXEC_CMD` 响应、`0x5020` 异步输出、`UV_DBG_ENTER` 后等待时间（参考 `enter_debug` 默认 `wait_ready=6.0`、`wait_debugging` 超时 6s，L808/L863）上的差异；高版本是否改变命令窗口错误文案或新增安全限制。
- **缓解**：握手时 `get_version` 记录版本并进入能力清单；对每个结构化命令做返回长度/字段校验；未知版本先通过 `keil_status`/`get_status` 自检，不满足则禁用对应工具并提示升级/降级 Keil；建立“支持的 Keil 版本白名单”，测试夹具按版本录制；版本差异结论在阶段 3 实机联调确认。

### 7.3 断点与寄存器依赖命令窗口文本解析的脆弱性

- **事实（参考仓库真机结论）**：
  - `BS/BK/BL` 通过 `UV_DBG_EXEC_CMD` 下发，`data` 必须是完整 EXECCMD 结构（292 字节），否则 `status=0` 也不代表执行成功（`docs/PITFALLS.md` L42-45）。
  - 命令窗口输出经 `0x5020` 通道回传（L47-48、L92）；`BL` 行格式如 `0: (E 0x08003320) 'uart_poll', CNT=1, enabled`，`CNT` 不是命中次数（L92-99）。
  - `BK 0x…` 清数据观察点会 `status=0` 但窗口报 `*** error 72: invalid item number`，必须按 Keil 编号清（L107-111）；`BS` 对已存在断点报 `*** error 145: Redefinition: item already exists` 应视为成功（L119-120）；`BS` 奇地址报 `error 57`（L329-345）。
  - 参考实现据此引入“窗口级校验”：执行后取回窗口输出，命中 `*** error N: ...` 即判失败并附 `console/errors`（L110）。
  - 寄存器：`UV_DBG_READ_REGISTERS` 是结构化接口（`client.py` L1118），但参考实现还依赖命令窗口做候选/稳定性重试（`read_cpu_registers_stable` L1143、`read_console_output` L1110），说明单一路径在部分场景不可靠。
- **风险**：Keil 界面语言（英文/中文）、版本升级、不同芯片/调试器可能改变错误文案、`BL` 格式、命令输出编码（GBK/UTF-8）；解析漏判会把失败当成功（最危险的是“断点没设上/没清掉”）。
- **缓解（必须写入驱动实现）**：
  1. 优先结构化命令（`UV_DBG_READ_REGISTERS`、`UV_DBG_CALC_EXPRESSION`、`UV_DBG_MEM_READ`），文本仅用于断点/必要兜底。
  2. 文本解析严格匹配 + 白名单错误模式；未知格式返回 `解析失败` 与原始 console，不猜测成功。
  3. 所有断点操作后做状态确认（列表/编号回查）；清数据观察点按编号；`error 145` 视为成功但回查列表确认存在。
  4. 录制各 Keil 版本的夹具做单元/回归；模型永远看不到命令窗口原文以外的自由命令入口（也不能输入命令）。
  5. 异常时把 `console/errors` 摘要显示在 UI 诊断中，便于用户判断，而不是只给“操作失败”。

### 7.4 烧录仍走 Keil Flash Download 后的能力损失

- **现状能力（J-Link 自定义流程）**：
  - 板卡/设备核对：`workspace.ts` 的 `checkDevice`（L267-280）按 `debugBoard/…` 记录板卡 UID 与 Flash 布局变化并要求确认；`jlink.ts` 枚举探针、`checkChip` 识别芯片；`flash.ts` 使用 `JLink.exe` 与 `erase.jlink` 显式整片/主区擦除（L37-49）并做扇区校验。
  - 范围与保护：`flash.ts`/`keilImages.ts`/`readback.ts` 对下载镜像、主区范围、回读校验（`verifyImage`/`expectedImage`）有明确检查与结果记录；`productBuild.ts` 保证 IAP/APP 两段构建与产物对应。
- **新流程（UV4 `-f`）的能力边界**：
  - 擦除/编程/校验/复位全部由 Keil 工程 `Options for Target → Utilities → Settings(Flash Download)` 的算法、地址范围与勾选项决定，AmbAI 只能读配置（可从 `.uvprojx` 解析 `Utilities/Flash1/UpdateFlashBeforeDebugging` 等，参考指南 L42-45）与日志/退出码，拿不到逐扇区/校验的细粒度结构化结果。
  - 无法再在 AmbAI 侧强制保护范围、按板卡 UID 绑定、或禁止覆盖未授权区域；`UV4 -f` 成功与否以退出码与日志文本为主（退出码 0/1 成功、2 错误，指南 L114）。
  - 进入调试可能**自动下载**（`UpdateFlashBeforeDebugging=1`，指南 L11-16、L30），即 `keil_enter_debug` 有烧录副作用；驱动与 UI 必须提示并确认。
  - 若 Keil GUI 中工程/源码有未保存修改或旧产物，`UV4 -f` 使用的 `.axf/.hex` 可能与 AmbAI 最近构建记录不一致；需以构建输入指纹（`build.ts` 的 `sourceHash`/`configHash`）与产物时间/hash 做前置校验并提示。
  - 回读校验（如需要）只能在进入调试暂停后用 `UV_DBG_MEM_READ` 抽样读 Flash（速度与是否可读取决于调试器/芯片），或依赖 Keil Flash Download 自带的 Verify 选项；这不等价于当前 `readback.ts` 的完整校验。
  - 双目标产品（IAP/APP）仍按 `productOrder` 逐个目标调用 `UV4 -f -t<target>`，但 Keil 不会理解 AmbAI 的产品绑定/保护语义。
- **建议**：把“明确接受上述能力损失”列为进入阶段 2 前的确认项；首版至少做到：读工程 Flash Download 配置并展示、烧录前确认（目标、镜像 hash/时间、自动下载提示）、记录完整 UV4 日志与退出码、可选的调试态抽样回读；若必须保留板卡 UID/扇区保护，则需要在 Keil 侧配置或另行设计硬件校验步骤（超出本方案）。

### 7.5 其他未确认项

1. **A宝 修改源码与 Keil 打开文件的并发冲突**：AmbAI 不再有编辑器，A宝 的候选替换直接写磁盘（`agentChanges.ts`）；Keil 若正打开同一文件且有未保存缓冲区，可能覆盖磁盘或保存旧内容覆盖 A宝 改动。现状没有检测/协调 Keil 缓冲区的能力，需在 UI 提示“应用前先在 Keil 重新加载/关闭文件”，并考虑调试会话期间禁止应用改动。未实机确认 Keil 是否能检测外部修改并提示。
2. **`UV4 -b/-f` 与已打开 Keil GUI/UVSOCK 的并发**：参考在构建/烧录后出现 UVSOCK 通道丢失并做自愈（`builder.py` L363-396），说明 UV4 命令行与已打开实例存在相互影响；实际是否所有版本都能稳定共存、是否需要先关闭 GUI 再构建、`-j0` 是否仍适用，均需实机验证。
3. **构建日志编码与诊断解析**：UV4 日志可能是本地代码页（GBK）或 UTF-8；现有 `build.ts` 的 `checkKeilLog`/`diagnostics` 与 `services/project.py` 的编码处理需在阶段 2 复核（尤其中文路径、`-o` 文件路径）。
4. **符号/源码定位与局部变量**：`keil_read_variable` 能读全局/静态变量与表达式；局部变量、调用栈、文件行定位需要 `.axf` DWARF 解析（参考仓库用 `pyelftools` 与栈启发式，README L64-66）。是否在首版提供“当前位置/调用栈/局部变量”依赖环境是否愿意引入/保留 `pyelftools`，以及优化等级（AC5 -O2 等）下的可用性，未确认。
5. **AC6/ARMCLANG 目标**：现状 `shared/keil.ts` 只把 AC5 作为可操作目标（非 AC5 目标被隐藏），`build.ts` 的 `checkArmcc` 锁定 V5.06u7。改造后 Keil 驱动理论上可编 AC6 目标，但本方案按现状只承诺 AC5；AC6 支持与否需单独确认。
6. **看门狗冻结/特殊寄存器**：现有 `debugAccess.ts` 通过 J-Link 实现看门狗冻结；参考实现的 `dbgmcu_base/set_watchdog_freeze`（`client.py` L2191/L2243）按 STM32 寄存器探测（`PITFALLS.md` L360-366）。国产芯片需在代码/Keil 设置中处理，AmbAI 首版不提供看门狗冻结工具。
7. **安全边界**：UVSOCK 监听本机 127.0.0.1:4823 且协议本身无鉴权；任何本机进程都可连。驱动应为唯一控制者并加本机互斥；`calc_expression` 对函数调用/赋值等副作用表达式的限制需在驱动内做表达式白名单（只允许标识符、成员/指针访问、数组下标、简单强制转换与常量），并禁用写内存/写寄存器/任意命令。
8. **打包与运行时**：`scripts/distribution.py`、`scripts/Setup.cs` 需把 `services/keil_driver` 纳入安装包并验证 Python 解释器路径；sidecar 启动时间、崩溃重启、杀毒软件对常驻 Python 子进程的影响未验证。
9. **参考仓库许可与复用范围**：参考仓库为 MIT 许可，但本方案只借鉴机制与协议结构；若直接复制其代码片段需保留版权声明并核对许可证文本；建议 `services/keil_driver` 自行实现并以本方案与参考函数位置做对照评审。
10. **RENDERING 其他服务**：`worker.py` 的 `environment` 检查当前包含 `unicorn`（回放用）等（L61-70），去掉 Renode 后需核对回放依赖是否保留；`services/platforms/f423` 中 GCC 模板（`arm-none-eabi.cmake`、`gcc.txt`、`startup-gcc.txt`）是否仍被 `recipe.py`/`project_create.py` 引用需在阶段 4 清理前逐一 grep 确认。
11. **测试/验证口径**：本方案未运行任何构建/测试；阶段 1-5 的“纸面验收标准”均以静态可核对项为主，实机验证（Keil 开启 UVSOCK、真实芯片进入调试、Flash Download、断点/读数）需在对应阶段另行安排并记录证据，不可用本方案替代验收。

---

## 附：参考仓库代码位置索引（`xw1998/mdk_agent_mcp`）

| 主题 | 位置 |
|---|---|
| UVSOCK 帧结构（32 字节头） | `mdkdebug/uvsock.py` L7-19 |
| 关键命令码（0x2000/0x200A/0x200B/0x2020/0x2028/0x5020 等） | `mdkdebug/uvsock.py` L29-90 |
| 客户端类、默认端口 4823、连接缓存/空闲断开 | `mdkdebug/client.py` L93-153 |
| 串行请求、超时/中断诊断、连接复位 | `mdkdebug/client.py` L155-241 |
| 版本/状态查询 | `mdkdebug/client.py` L256-263 |
| 表达式/变量/内存读写 | `mdkdebug/client.py` L319-433、L525、L694 |
| 进出调试、等待调试就绪 | `mdkdebug/client.py` L808-887 |
| 命令窗口命令与校验、断点解析/增删/列 | `mdkdebug/client.py` L889-1106 |
| 寄存器读取与稳定读法 | `mdkdebug/client.py` L1118-1211 |
| 运行控制/等待停止/单步 | `mdkdebug/client.py` L1567、L1925-2050 |
| UV4 退出码与 `_run_uv4` | `mdkdebug/builder.py` L12、L198、L269-329 |
| 构建/清理/重建/烧录 | `mdkdebug/builder.py` L546-616 |
| 构建后调试通道自愈、实例枚举/复用 | `mdkdebug/builder.py` L354-396、L619-694 |
| uvprojx 只读解析 | `mdkdebug/uvprojx.py` L83-123 |
| 命令窗口文本解析陷阱（292 字节 EXECCMD、0x5020、error 72/145、BL 格式） | `docs/PITFALLS.md` L42-48、L92-99、L107-120 |
| `Update Target before Debugging` 与退出码语义 | `docs/build-flash-debug-guide.md` L11-16、L30、L42-45、L114 |
| UVSOCK 开启步骤与 246 工具规模 | `README.md` L902-913、L259 |
| 工具按需装载的实测教训（默认只暴露 42 个，按需展开） | `README.md` L752 |
| 假 UVSOCK 服务（供离线测试参考） | `tests/mock_uvsock_server.py` |
