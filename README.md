# AmbAI V3 · qa-50

**开发环境分阶段检查（2026-12-22）**

- 首次引导和设置中的开发环境检查只看本机通用工具。编译器按所配置 µVision 目录中的 AC5、AC6 可执行文件列出，不代表可构建。无需启动 Keil 或连接设备。
- 打开工程后，`projectDependencies.ts` 按实际目标核对芯片、编译器及已声明的 Pack 版本，异常可从工作台进入「平台与依赖」复核。未声明 Pack 不猜测。新建预检采用模板或所选描述文件的声明。当前构建仍要求 Keil AC5 V5.06 update 7 (build 960)，不改变只读目标的权限。
- 调试和烧录沿用驱动的连接、目标身份、探针与硬件授权检查。UVSOCK 连接失败时根据实际端口提示。用 `pnpm build` 后依次运行 `node tests/onboarding.mjs` 和 `node tests/staged-environment.mjs` 验证前两阶段，驱动离线测试不代表板级验收。

**首次使用引导**　首次启动可跟随 A宝 设置工作偏好、检查本机环境和选择模型服务，也可直接打开本地工程。在「设置 → 通用 → 打开欢迎页」重看。入口为 `src/ui/agent/App.tsx` 的 `WelcomeFlow`，`Onboarding.tsx` 复用主题、个人资料和账号对话框，`FirstUseTips.tsx` 负责工程与工具场景提示。运行 `pnpm build` 后用 `node tests/onboarding.mjs` 验证。

工作台的输入、执行和完成反馈沿用个人动效设置。公司账号自动选择令牌，空清单时自动创建，详见[模型登录](Docs/ModelLogin.md)。安装和构建方法见[分发说明](Docs/Distribution.md)。

**2026-12-22 本地软件验证版**　解压完整绿色目录，在可写目录启动 `AmbAI.exe`。单窗口 Electron + React 工作台保留 Keil AC5 路径。点顶部“任务中心”查执行记录和证据，出现“结果未知”时先检查驱动和实际现场。请先读[使用说明](Docs/Installed.html)、[验收记录](Docs/KeilDriverRefactor/qa49.md)和[独立构建](Docs/Distribution.md)。

- `native/core` 是独立 Rust 调度进程。主进程通过 `coreClient.ts` 和 `coreRuntime.ts` 管理请求、授权、资源、故障和任务恢复。用 `pnpm build` 一并生成核心、C# 截图程序及桌面应用。[IPC 与状态](Docs/CoreProtocol.md)和[运行策略](Docs/Runtime49.md)说明执行边界。
- `coreEvidence.ts` 保护本地证据，`taskCenter.ts` 与 `TaskCenter.tsx` 提供现场核对、回读和报告。参阅[回滚审阅](Docs/Review49.md)与[截图适配](Docs/Capture49.md)。保留用户明确选择的资料和图片输入，无 OCR。
- 开发验证使用 `cargo test --workspace --locked`、`pnpm test` 和 Python 测试。运行桌面验证前先构建。验证边界见本版记录。

## 历史版本 · qa-48

**qa-48 · 2026-12-22 本地测试版**　运行绿色版根目录的 `AmbAI.exe`。当前入口为单窗口 Agent 工作台，构建目标限定 Keil AC5。先读[操作说明](Docs/Installed.html)、[接手与验证记录](Docs/KeilDriverRefactor/qa48.md)和[绿色版构建](Docs/Distribution.md)。下方历史双模式、IDE 与多工具链说明仅对应旧版本。

- [DefuSnap 适配源码与许可](native/DefuSnap/README.md)由 `scripts/build-snap.mjs` 编译，随 `pnpm build` 生成。截图通过主进程交给原草稿，不加载 OCR。
- `src/main/agentKeilIteration.ts` 管理 A 宝多轮工具结果与停止条件，`hardwareGrant.ts` 管理一次执行内的独立硬件授权，`checkpoints.ts` 绑定工程与文件历史。[Keil 驱动](Docs/KeilDriverRefactor/qa48-driver.md)负责目标验证、UV4 命令与 UVSOCK 调试。软件模拟不等同实机验收。

[1.0 已确认设计](Docs/V1/00_产品设计总纲.md) · [实现与验收进度](Docs/V1/Progress.md)。1.0 开发版沿用 pnpm build 构建桌面端，pnpm test 执行单元回归。Keil 联编入口为 src/main/productBuild.ts。个人 API 学习和维护服务相互独立，前者在设置中启用，后者仅在配置公司服务地址后可用。独立的[管理服务](admin/README.md)负责反馈、处理记录及版本渠道，桌面端无服务时仍可离线使用。

qa-40 · 全局和项目 A宝 在无法直接复用已核实的参数时，由本轮模型决定处理方式、话题延续和纠正。入口是 `src/main/agentRoles.ts` 的 `decideReception`。`agentTopic.ts` 只提供同一范围内的有限候选，`agentService.ts` 校验模型选择、读取已授权材料，处理异步派发与恢复。`agentFacts.ts` 在授权范围内提取少量源码证据，`agentKnowledge.ts` 复核缓存。`agentFactValues.ts` 提取有明确赋值链的默认波特率和站号，`agentVerifiedCache.ts` 在请求模型前按原问或结构化参数复用。未命中时简短查值可在接待时一次完成，证据不足继续检索。回归可运行 `pnpm test tests/agentTopicFlow.test.ts tests/agentRouting.test.ts tests/agentFacts.test.ts tests/agentFactValues.test.ts tests/agentVerifiedCache.test.ts`，构建与界面验证沿用下方入口。

qa-30 · 全局和项目专属 A宝 支持后台任务。`src/main/agentRoles.ts` 生成接单说明与短标题，`agentJobs.ts` 执行分项核对和汇总。长答复另由模型读取全文后总结。派发、回传和持久化见 `src/main/agentService.ts` 与 `store.ts`。主对话卡片和工作台共用任务记录，分别由 `src/ui/agent/Conversation.tsx` 与 `TaskDesk.tsx` 展示。构建后可用 `node tests/companion.mjs <4660副本路径> <4545副本路径>` 进行隔离界面回归。

qa-37 · 两个 A宝 共用接待、话题识别和答复核对。主进程的 `agentTopic.ts` 选择本轮可延续的历史，`agentAnswer.ts` 整理问题与分离依据，`agentComparison.ts` 限定全局对比的两个项目。`agentService.ts` 按原会话和具体任务顺序回传。操作见[双模式说明](Docs/DualMode.md)。构建后用 `node tests/agent-topic-ui.mjs <4660副本路径> <4545副本路径>` 验证补充要求和同话题切换。

以下为已有版本资料，设计冲突以 1.0 决策清单为准。

2026-12-14　·　V1.1 重构计划　·　Windows x64 本机开发版

## 安装与分发（2026-12-16）

本机验证版 qa-09 的 Agent 左栏「A宝」管理个人偏好。「项目助理」提供检查方法、目标任务和产物记录。qa-28 已移除手动拆解入口，由 A宝 按需安排核对，右侧显示本轮进度。操作与验证边界见[双模式使用说明](Docs/DualMode.md)和[助理升级方案](Docs/AssistantArchitecture.md)。

Windows x64 支持当前用户离线试装。打开 **Agent → 设置 → 工具路径 → 检查运行环境**，按需选择编译器和外部工具，再执行检查。安装版帮助见 [使用说明](Docs/Installed.html)。

`scripts/distribution.py` 收集桌面构建结果、服务、内置工具和 Python 依赖。`scripts/Setup.cs` 生成安装程序和启动器，切换程序版本时沿用同一用户数据目录。主进程入口为 `src/main/main.ts`，环境检查复用 `src/main/platformCheck.ts` 及 `services/worker.py`。装配前执行 `pnpm build`。详见[离线试装、升级及回退](Docs/Distribution.md)。

## 嵌入式工程标准化（2026-12-16）

4660 和 4545 在 **Agent → 项目管理 → 测试验证 → 软件回归** 运行同一工具链的 APP、IAP。1.0 产品工程在 IDE 使用一次联编，先 IAP 后 APP。主进程通过 `src/main/reports.ts` 核对双镜像，`services/product_replay.py` 调度离线回放。依赖已列入 `requirements.txt`，按下文装配 Python 运行环境，执行 `pnpm build` 并重启。见[产品回归范围与已知失败](Docs/ProjectStandard-P10.md#产品级自动验证-v1)。

本机开发版在 **Agent → 打开项目 → 新建工程** 提供产品向导。在工程管理中可打开平台与依赖、硬件设计以及验证与本地发布。界面位于 `src/ui/agent/Engineering.tsx`，桌面入口由 `src/main/workspace.ts` 调用。新建与图纸分析复用 Python Worker，版本编辑与交付复用桌面构建记录、原件备份和本地 SVN。运行 `pnpm build` 后重启本机开发版。图纸分析另外需要本机 Node 和 Konium CLI。[范围、依赖和验收记录](Docs/ProjectStandard-P10.md)

在 **项目管理 → 工程配置 → 结构检查** 查看逐项说明。点 **采纳建议** 将该项交给项目 Agent，也可写入想法并按回车发送。每项单独创建任务，沿用资料授权，涉及修改时仅在隔离副本处理。**硬件设计** 只分析已上传的 .SchDoc，须一次选齐同一硬件版本的图纸。项目内归档规则见[原理图归档](Docs/ProjectStandard.md#原理图和硬件关联)。

[工程结构标准](Docs/ProjectStandard.md) 定义一个产品的 APP、IAP、版本、工具链、资料、SVN 历史和交付范围。[实施与验收进度](Docs/ProjectStandard-Progress.md) 列出各阶段的实际能力与验证范围。

第四阶段在 **Agent → 打开项目 → SVN 检出** 和 **项目管理 → 版本管理 → SVN 版本管理 → 团队同步** 接入标准 SVN 工作副本。桌面入口为 `src/ui/SvnTeam.tsx`，主进程 `src/main/svnTeam.ts` 负责预览、保护和确认，`services/svn_team.py` 调用 SVN 命令行。`src/main/svn.ts` 保持本地历史与服务器归档独立。需配置 SVN 命令行及同目录的本地版本工具，构建沿用 `pnpm build`。详见[团队同步与交接](Docs/ProjectStandard-Progress.md#第四阶段--svn-与团队协作)。

在 **Agent → 打开项目** 打开工程根目录或产品清单，点击左侧项目行右侧的管理图标。工程概览按 APP、IAP 归类，保留实际的编译入口。结构检查和迁移预览只读。工程备份可生成并核验恢复副本，再以确认的产品信息生成新的 v2 工程副本。原工程不会被迁移或自动构建。

界面入口是 `src/ui/agent/Standard.tsx` 和 `ProductCopies.tsx`。主进程 `src/main/product.ts` 管理目标选择、预览确认和备份记录。`services/project.py` 和 `product.py` 解析工程与身份，`standard.py` 和 `firmware_check.py` 检查结构与固件。`protection.py` 保护原件，`product_stage.py` 仅生成入口副本。`build_inputs.py` 提供构建输入，`src/main/handoff.ts` 限定本地 SVN 交接范围，两套清单相互独立。

[工程标准化自动迁移](Docs/ProjectStandard-Progress.md)已接入 **Agent → 项目管理 → 版本管理 → 工程备份**。`ProductCopies.tsx`、`MigrationPreview.tsx` 展示备份和迁移计划，`src/main/migration.ts` 管理工程身份、路径选择与确认。`services/migration_session.py` 校验输入，`migration_layout.py` 生成映射，`migration.py` 调用 Keil、CMake 和配套脚本适配器，仅写全新副本。`migrationCheck.ts` 在单独确认后编译并回归。可从完整备份恢复到另一新目录。早期试点见 [4660 和 4545 副本迁移](Docs/ProjectStandard-P4.md)。

## 双模式工作台（2026-12-15）

Agent 的「编辑 → 工程搜索」支持 `Ctrl+Shift+F`，可预览并引用源码、地址表等资料。搜索与自动上下文复用资料授权。详见 [G21 工程检索](Docs/V1/10_知识记忆与学习.md#g21-工程检索专项2026-12-18)。

qa-27 在 Agent 输入框的「＋」中提供文件、截图、绘图、任务目标、计划、工程资料和技能入口。参见[输入框与统一计划模式](Docs/V1/12_界面与交互规范.md#composer-plan)。

2026-12-16 开发版新增 [A宝任务工作台与项目菜单](Docs/AssistantArchitecture.md#工作台与项目菜单)。从对话里的任务链接或助理任务列表预览记录，点「打开会话」进入原任务。项目行的「更多」菜单负责整理项目和打开文件。开发版尚未替换 qa-09。

[设计基线、功能分工与验收记录](Docs/DualMode.md) 收录了 36 项决策、使用步骤和本机验证范围。当前为双模式本机开发版，未发布。

第三阶段已在 Agent 对话接入[隔离开发与应用确认](Docs/DualMode.md#隔离开发与应用确认)。`src/main/agentService.ts` 串联授权、候选、复核和确认，`agentChanges.ts` 核对本地 SVN、隔离目录及写回内容，`agentVerify.ts` 按影响范围执行同工具链双固件回放和适用的模拟检查。桌面端从 `src/ui/agent/Conversation.tsx` 审阅差异、重验或应用。构建沿用 `pnpm build`。

从桌面 **AmbAI** 快捷方式启动，默认打开中文 Agent 新任务。左下角账号菜单可切换模型服务、打开设置或退出登录。**Ctrl+,** 打开应用设置。打开任务后，右侧工具栏提供摘要、侧边对话、代码变更和验证结果。按 **Ctrl+Alt+B** 收起或展开面板。手动使用工程分析、SVN、测试、报文与报告等工具无需发送对话。

点击右上角 **IDE** 或按 **Ctrl+J** 切换模式。展开 **IDE** 旁的下拉菜单，可以独立显示或合并 IDE 窗口，也可以选择 **在 IDE 打开当前工程**。用 `--project` 指定工程文件时直接进入 IDE。

主进程入口 `src/main/main.ts` 组合单窗口管理 `surfaces.ts`、独立工作区 `workspace.ts` 和资源互斥 `workspaceLocks.ts`。Agent 的界面在 `src/ui/agent/`，任务由 `src/main/agentService.ts` 保存和调度。模型、资料、改动和验证分别由 `agentCli.ts`、`agentKnowledge.ts`、`agentChanges.ts` 和 `agentVerify.ts` 处理。Keil 构建、烧录与调试统一经 `services/keil_driver` 常驻 sidecar 与 `src/main/keilDriver.ts`（详见 [Keil 驱动层改造](Docs/KeilDriverRefactor/README.md)）。

项目管理、资源中心和通用工具使用中央工作区，可返回原任务。项目资料、授权和规则位于项目的「项目知识」。公共模拟与报文结果先保存到本机，手动归入项目后在「测试验证 → 工具归档」查阅。入口和作用范围见 [双模式工作台](Docs/DualMode.md)。`src/ui/agent/CenterPage.tsx` 组织页面，`src/main/sharedResources.ts` 读取本机资源清单，`src/main/publicTools.ts` 负责公共工具及记录归档。

任务面板复用主任务的操作记录。侧边问答由 `agentSide.ts` 按任务独立存储和取消，只有手动引用才能加入主任务草稿。`projectResources.ts` 提供工程资料清单、预览和定位，`projectRules.ts` 处理当前工程规则 `.ambai/AGENTS.md` 与权限规则 `.ambai/permissions.json` 的读取、保存和冲突检查。

## Keil 驱动层改造（2026-12-21）

本版本已完成 Keil-only 驱动层与单窗口 Agent 收口（阶段 0–5，见 [改造记录](Docs/KeilDriverRefactor/README.md)）：

- **窗口**：单窗口 Agent + 独立会话弹窗 + 托盘；IDE 视图、角色切换、Monaco 编辑器与停靠布局已移出（备份目录保留，不直接删除）。
- **构建/烧录/调试**：`services/keil_driver` 常驻 sidecar，JSON Lines stdio；UV4 命令行与 UVSOCK（127.0.0.1:4823），方法统一返回封套 `{ok,error_code,message,next_actions,risk,state,data,diagnostics}`。A宝 只能调用本轮已装载的白名单 `keil_*` 工具（16 个），参数由主进程校验、权限确认后执行。
- **工程化补课**：任务检查点逐轮回滚（`src/main/checkpoints.ts` + `agentChanges.ts`）、统一权限三档 Ask/自动/完全访问与项目规则（`src/main/permissions.ts`）、工具按场景装载（`src/shared/toolGroups.ts`）、统一返回封套（`src/shared/keilDriver.ts`）。
- **界面**：Keil 操作工具条（`KeilBar.tsx`）、只读工程树（`KeilTree.tsx`）、构建日志（`BuildLog.tsx`）、只读调试会话面板（`DebugSessionPanel.tsx`）、任务检查点（`Checkpoints.tsx`）、Keil 窗口截图；设置中心可切换全局权限档位，工程页可编辑 `.ambai/permissions.json`。

## 内置 Codex CLI（2026-12-15）

Windows x64 开发版随附官方 Codex CLI 0.177.4，仅用于执行 Agent 请求。点击左下角可选择内网账号登录或外网自定义 API 登录。两种登录方式只决定可选模型以及模型请求使用的服务和凭据。登录、切换、退出或跳过均保留原项目、任务、对话、草稿、附件、资料授权和技能设置。IDE 和手动工具无需登录。登录后，AmbAI 会为当前 Windows 用户加密保存上次使用的模型服务，重启后自动恢复。主动退出或切换账号会清除原登录。详见[模型登录](Docs/ModelLogin.md)。

`src/ui/agent/Account.tsx` 提供入口，`newApi.ts` 和 `externalApi.ts` 分别连接公司网关和自定义服务，`agentCli.ts` 将请求转发到选中的服务。

运行时装配在执行 `scripts/runtime.ps1` 后运行 `./scripts/codex.ps1 -Cache <缓存目录>`。缓存目录包含 [Windows x64 原始包](https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-win32-x64.tgz)（文件名 `verified-cli.tgz`）、同版本的 [LICENSE](https://raw.githubusercontent.com/openai/codex/rust-v0.177.4/LICENSE) 和 [NOTICE](https://raw.githubusercontent.com/openai/codex/rust-v0.177.4/NOTICE)。脚本校验三份输入，只装配命令行、配套沙箱程序、清单和许可文件。构建后用 `node tests/bundled-cli.mjs` 验证空用户启动和内置程序，运行 `node tests/account-ui.mjs` 验证切换服务时本地状态保持不变，用 `node tests/account-restart.mjs` 验证跨进程恢复和退出。交付时保留 `runtime/tools/codex/`，排除开发机的 `local-data/`、`out/test/`、用户 `.codex/`、凭据和工程记录。其他工程工具按具体功能另行配置。

## 界面语言与窗口（2026-12-21 起）

Agent 固定中文，界面为单窗口（`src/ui/bootstrap.ts` → `src/ui/agent/App.tsx`）；IDE 视图、Monaco 编辑器、目标选项页和 IDE 中英文切换已移除。旧版语言与目标选项说明见 `Docs/DualMode.md`、`Docs/V1/` 等历史记录。

## 启动与常用操作

启动 AmbAI 后打开工程并在左侧选择目标。工程区顶部为 Keil 操作工具条（连接状态灯、只读目标、编译/重建/清理/烧录/进入与退出调试），工具面板提供只读工程树、构建日志、调试会话、任务检查点、文件备份与设置中心。常用命令通过工具面板和 Agent 对话执行；快捷键在「设置 → 快捷键」查看与修改。

![历史界面截图](Docs/screenshots/ambai-1.png)　·　[图标索引](Docs/Icons.html)　·　[验证记录](Docs/evidence/summary.json)

## Keil 工程只读展示与数据边界

`services/project.py` 与 `services/keil_driver/uvprojx.py` 只读解析当前目标的 uvprojx；`KeilTree.tsx` 展示目标摘要、分组与文件清单，不能在界面写回 uvprojx；`Standard.tsx` 等项目页面读取同一份只读解析结果。构建/烧录/调试只通过 Keil 驱动执行，真实操作仍需要本机 Keil、AC5 与目标板支持；未配备环境时界面显示未连接或驱动错误封套。

- GCC/CMake 工程解析仅用于迁移与标准化（只读输入），新建工程仅支持 Keil AC5，不再生成 GCC 工程或调用 CMake/Ninja/GDB/Renode。
- 全局权限档位（Ask/自动/完全访问）位于设置中心「权限与安全」，项目可覆盖为 `.ambai/permissions.json`；每轮写入前自动保存检查点，可在「任务检查点」或任务「代码变更」中回滚。
- 本版本使用自己目录内的 `local-data`，没有迁移其他版本的聊天、账号、偏好或工程历史。若多个版本手动打开同一磁盘文件，保存源码仍会写到该文件。

## 构建与检查

本目录已含可执行运行时。使用 Node.js 22；当前环境未安装 pnpm，可直接调用项目内依赖：

```powershell
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run
node tests/keil-ui.mjs
python -B -m pytest -q -p no:cacheprovider tests   # 或使用临时 pytest runner
```

界面启动入口为 `src/ui/bootstrap.ts`。历史构建入口与旧版界面测试命令仅适用于旧 IDE 版本，已随 IDE 模块移出；如需重新打包，按发布流程准备 Electron 运行时并执行既有构建脚本。

原目标选项版的 [166 个输入文件](Docs/evidence/inputs.json) 与 [13 个构建结果的哈希](Docs/evidence/rebuild.json) 仅作历史记录。2026-12-14 原目标选项版的 GCC/AC6 示例、Renode 软件调试与旧窗口检查记录保留在历史文档中；当前版本行为以 [Keil 驱动层改造](Docs/KeilDriverRefactor/README.md) 与 `Docs/KeilDriverRefactor/stage*.md` 为准。
