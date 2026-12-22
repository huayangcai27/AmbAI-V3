# AmbAI 助理升级方案

2026-12-16 · v1.4 · 五个阶段已完成本机验证

**结论**　保留 AmbAI 的 Electron、React、TypeScript、内置 Codex CLI、Python 工程服务和本地 SQLite。优先修复普通问答的格式耦合，再增加全局助理、项目记忆、任务协作与产物索引。无需安装第二套智能体服务。现有 Agent / IDE 入口、模型来源、SVN 和固件验证流程继续使用。

本文区分上游观察、AmbAI 现状和拟实施方案。TRAE 宝本身的实现没有公开证据可供本次核验。[官方功能说明](https://docs.trae.cn/ide_personal-assistant)仅作为全局助理和项目助理的交互参照。两套开源仓库的技术选型不能证明 TRAE 宝实际使用了它们。

## 1. 来源与复核方法

| 标记 | 官方快照 | 复核结果 | 适用范围 |
|---|---|---|---|
| D | [DeerFlow 9a6a6089b1b9](https://github.com/bytedance/deer-flow/tree/9a6a6089b1b911595edbb06b3809a07440abde27) · [许可](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/LICENSE) | 5,005 个文件，完整 | 主助理、任务状态、长期记忆、上下文、异常和产物 |
| T | [Trae Agent e839e559ac61](https://github.com/bytedance/trae-agent/tree/e839e559ac61bdd0e057c375dd1dee391fee797d) · [许可](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/LICENSE) | 108 个文件，完整 | 模型适配、工具调用、步骤循环及轨迹记录 |
| A | AmbAI 当前工程，桌面基线 qa-05 · [双模式工作台](DualMode.md) | 当前源码与离线角色调用 | 现有行为、可保留边界、拟改动范围 |

两个官方仓库的源码分别位于本次工作区的 `work/assistant-sources/<仓库名>-<完整提交号>/`。未将上游源文件、对象库或依赖放进 AmbAI。按官方提交树逐文件核对内容，提交对象完整性与文件校验均通过。下文外链固定到所核对的提交。针对完整源码直接检查入口和状态流，无需反编译。未执行上游代码、安装依赖或启动云端服务。

两仓根许可证均按 MIT 条款允许复制、修改及分发，复制实质内容时须保留相应版权与许可声明。DeerFlow 的部分扩展、技能和图标有独立声明，实施时逐文件核对来源、依赖及许可。本轮没有引入上游代码。

## 2. 首要问题的实证

用户追问「你推荐呢」时，AmbAI 已收到 JSON 对象，随后角色校验失败。没有当时的完整响应，无法锁定具体字段，也不能据此归因到某一模型或网关。

**A1　qa-05 基线**　旧版对主对话统一要求 `action / answer / plan / tool`。CLI 检查流已完成、内容非空及顶层对象后记录收到回复，角色层再检查全部字段。侧边对话要求独立的 answer 对象。

**qa-06 实现**　[runRoles](../src/main/agentRoles.ts#L242) 先核对本轮要求。普通只读咨询、工程摘要与[侧边对话](../src/main/agentSide.ts#L115)共用[正文处理](../src/main/agentRoles.ts#L120)，不请求结构化输出。[AgentCli.run](../src/main/agentCli.ts#L584) 只在有 schema 时添加 `--output-schema`。[response](../src/main/agentCli.ts#L235) 保留流完成、长度与工具限制。[ask](../src/main/agentRoles.ts#L183) 继续严格校验导航、修改、候选和复核。入口识别只看本轮非引用文字，未命中时普通只读问题仍可得到文字说明，但不会产生工具按钮。

**A2　离线复现**　用 AmbAI 已安装的 esbuild 在内存中编译当前 `agentRoles.ts`，调用真实 `runRoles`，只替换 `cli.run`。请求为「你推荐呢」，提供一个可选的虚拟文件 `demo.c`，历史与附件为空。每例仅调用一次，传给模型的可写列表均为空，未生成修改。基准回复为 `{"action":"answer","answer":"建议先核对范围。","plan":"","tool":""}`。

| 模拟输入 | qa-05 实际结果 | qa-06 离线实测 |
|---|---|---|
| 基准回复 | 正常显示 | 继续正常显示 |
| 缺少 tool、额外 remark 字段、plan 为 null，三例各自独立 | 三例均因结构不符中止 | 纯咨询可显示明确的 answer，忽略附加字段，不生成操作 |
| tool 为未登记名称 | 整轮中止 | 纯咨询只显示正文，绝不生成工具入口。可执行路径维持拒绝 |
| 纯文本 | 在角色层直接注入时报格式错误 | 普通咨询接受文本，模型无需输出控制字段 |
| answer 只有空格 | 提示未返回回答 | 提示手动重试，没有自动发起第二次请求 |
| action 为 change 并提供计划 | 提示本轮只读 | 继续禁止操作，不把计划显示为已完成 |

共 8 例。另用[内置 CLI 与回环服务](../tests/agentCli.test.ts)验证内外网两种配置各发一次普通追问，均收到中文纯文本。[未知工具回归](../tests/agentRoles.test.ts#L203)覆盖执行路径。未使用实际账号或请求线上模型。

## 3. 五条实现路径与取舍

### 3.1 问答、工具与错误恢复

**T1**　[LLMResponse](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/utils/llm_clients/llm_basics.py#L45) 分开存正文与工具调用。[OpenAI 兼容客户端](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/utils/llm_clients/openai_compatible_base.py#L141) 先调用带重试的 API，之后才解析工具参数。[重试装饰器](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/utils/llm_clients/retry_utils.py#L13) 捕获范围较大，不能解决随后的参数解析失败。[TraeAgent](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/agent/trae_agent.py#L229) 依赖 task_done 结束，特定配置还要求存在代码差异。可借鉴结果分类，普通咨询无需沿用该完成条件。

**D1**　[模型错误处理](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/middlewares/llm_error_handling_middleware.py#L47) 为真正的空响应设置有上限的重试机会。[工具错误处理](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/middlewares/tool_error_handling_middleware.py#L182) 将工具异常变为错误结果。[终态处理](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/middlewares/terminal_response_middleware.py#L42) 对已有工具结果且缺失最终说明的情况补充提示。可借鉴错误分类和终态提示，无法直接套用到 AmbAI 的严格对象校验。

**建议**　普通咨询在发请求前选文本通道。保留 CLI 的完成状态、长度、取消、账号切换和禁止额外工具的检查。提示词与 schema 一起切换，避免仅去掉 schema 但仍要求 JSON。明确需要工具导航时沿用受限结构。模型不能决定本轮权限。写入意图不明确时只给建议。任何可能产生修改、批准、补丁或验证动作的结果，严格校验失败即停，禁止猜测参数、生成按钮或自动重放。若收到旧版答复对象，仅提取明确的只读 answer。对空回复或截断回复显示具体原因，首版手动重试以避免重复计费。诊断仅存阶段、错误类别及字段路径，避免记录原始正文、敏感参数和凭据。

### 3.2 上下文与授权

**D2**　[请求预算](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/middlewares/context_budget_middleware.py#L75) 计入系统提示，优先保留当前轮，无法安全裁剪时会记录警告并返回原请求。这个最后分支不适合照搬到本地硬上限。[知识范围中间件](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/middlewares/knowledge_scope_middleware.py#L40) 则按运行范围调整可用知识工具。

**A3**　[历史筛选](../src/main/agentRoles.ts#L93) 最多取 10 条、每条最多 3,000 字符、总预算 12,000 字符，排除系统证据和其他角色。另有 [工程资料筛选](../src/main/agentKnowledge.ts#L644) 和 [发送前核对](../src/main/agentService.ts#L677)。上轮核对摘要不会自动成为下轮的新证据。

**建议**　优先保留当轮问题、显式引用与限制，其次放入经验证的本项目事实，最后补近期对话。超限先剔除低优先级历史，显式材料本身超限时提示拆分。涉及“刚才那个文件”的追问可以显示上轮证据来源，让用户选择复核后再附带。保留当前的摘要选择、授权撤销和重新计算机制。

### 3.3 长期记忆与跨项目经验

**D3**　[MemoryMiddleware](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/middlewares/memory_middleware.py#L196) 在排队前获取身份并按配置处理敏感信息。[MemoryManager](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/memory/manager.py#L269) 区分用户和助理，提供写入及查询契约。[DeerMem](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/memory/backends/deermem/deer_mem.py#L303) 可按配置结合查询相关性、置信度和预算选择事实。[管理界面接口](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/frontend/src/core/memory/hooks.ts#L17) 提供增删改与清空，前端缓存键使用单一 memory，不能直接表示 AmbAI 的项目边界。

**A4**　[工程身份](../src/shared/agent.ts#L77) 同时核对 uid、root、entry。[知识快照](../src/main/agentKnowledge.ts#L481) 已处理来源、过期及冲突。[任务摘录与转入](../src/main/agentService.ts#L421) 限定当前项目引用，普通对话仅按选定摘要和附件转入项目。

**建议**　个人偏好仅保存用户确认的通用偏好。项目记忆附工程身份、适用目标、原始任务或来源文件、依据版本、确认状态；未确认内容不得当成工程事实。跨项目先展示可复用条目标题和来源，选定并预览后只传摘要，逐次校验来源权限，不迁移源目录授权。保留普通对话转入入口。登录和模型切换不改变项目、历史或权限。

### 3.4 拆解、并行和恢复

**D4**　[任务工具](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/tools/builtins/task_tool.py#L920) 将工具调用关联到后台执行。[派发](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/tools/builtins/task_tool.py#L1323) 使用执行标识，[子任务结果](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/subagents/executor.py#L292) 在锁内只接受第一个终态，避免晚到结果覆盖取消或超时。[主助理装配](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/agents/lead_agent/agent.py#L754) 同时设置并发和总量限制。

**T2**　[BaseAgent](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/agent/base_agent.py#L147) 有步骤上限和清理流程，[工具分派](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/agent/base_agent.py#L314) 可串行或并行处理工具。并行工具调用本身不保证隔离项目、依赖或持久化恢复。

**A5**　[任务队列](../src/main/agentService.ts#L515) 支持普通排队和 Ctrl+Enter 立即纠正，[运行管理](../src/main/agentService.ts#L593) 已记录中断、撤权、失败和继续条件。[工作区锁](../src/main/workspaceLocks.ts#L129) 和 [隔离修改](../src/main/agentChanges.ts#L87) 保留。

**建议**　任务可选记录父任务、依赖、工程目标、运行轮次和终态。只对互不依赖的只读任务开放并发，同一工作区的修改与验证按现有锁顺序执行。子任务仅接收范围内的目标、必要证据及验收条件。父任务按结果列出已完成、失败、未验及待决策项。取消或重启后过期轮次不能落盘，手动继续前重新校验文件、目标和授权。首版不增加云端执行或远程设备控制。

### 3.5 产物与验证

**D5**　[展示文件工具](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/tools/builtins/present_file_tool.py#L90) 将允许展示的输出文件规范化后登记到会话。[获取产物](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/app/gateway/routers/artifacts.py#L583) 以会话和路径读取，[预览缓存](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/frontend/src/core/artifacts/hooks.ts#L8) 区分会话、路径与加载方式。工具中间输出与交付文件的用途不同。

**T3**　[轨迹记录](https://github.com/bytedance/trae-agent/blob/e839e559ac61bdd0e057c375dd1dee391fee797d/trae_agent/utils/trajectory_recorder.py#L77) 可记录输入和回复正文。仅借鉴步骤关联，AmbAI 的格式错误诊断无需额外复制原始对话和源文件。

**A6**　[本地记录](../src/main/store.ts#L73)、[构建复核](../src/main/build.ts#L287)、[项目指标](../src/main/projectMetrics.ts#L61) 和 [任务面板](../src/ui/agent/TaskPanels.tsx#L68) 可继续使用。

**建议**　用项目身份、目标、任务轮次、构建记录和相对路径索引 HEX、BIN、MAP、报告。按内容指纹标记一致、变化、缺失、来源待核对。产物中心引用现有文件，不再复制一份。分别展示构建、软件仿真、实物验证。合并 HEX 和 APP BIN 按原发布契约标注，不因进入列表自动发布、提交 SVN 或烧录。

## 4. 复用决策

| 分类 | 模块 | 决定与理由 |
|---|---|---|
| 直接沿用 AmbAI | [工程身份](../src/shared/agent.ts#L77)、[任务存储](../src/main/store.ts#L25)、[会话切换](../src/ui/agent/session.ts#L196)、资料授权、Codex CLI、构建验证 | 保持现有数据、键、目录和安装方式。不要另建一套登录、工程索引、代码写入器或模型网关 |
| 上游低依赖候选 | [D · 阅读状态](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/frontend/src/core/artifacts/reading-state.ts#L4) | 单文件纯 TypeScript，按使用者切换清缓存，最多 50 条。若要记住预览位置，可单独评估。使用本地工作区和产物版本作为标识，不能用模型账号作为项目身份 |
| 上游低依赖候选 | [D · 等待时间解析](https://github.com/bytedance/deer-flow/blob/9a6a6089b1b911595edbb06b3809a07440abde27/backend/packages/harness/deerflow/utils/retry_after.py#L16) | Python 标准库实现。仅在 Python 层实际取得服务端重试提示时适用。当前主进程使用 TypeScript，暂不引入跨进程调用 |
| 适配设计 | D3 记忆字段与管理、D4 任务终态、D5 产物列表，T1 正文与工具分离 | 复用数据语义和测试场景。前端沿用现有 React 状态与 IPC，后端沿用 SQLite，避免引入另一套状态源 |
| 仅参考 | DeerFlow 的 Next.js、LangGraph、网关及沙箱，Trae Agent 的 Python CLI、工具循环和差异判断 | 整体移植会重复运行环境、授权与桌面生命周期。当前缺少需要替换现有执行框架的证据 |
| 自行实现 | 受控跨工程摘要、APP/IAP 与工具链区分、SVN、固件验证、冲突及过期提示 | 必须使用 AmbAI 的真实工程身份、目录授权与已有构建数据 |

首版建议引入的第三方源码和新依赖均为零。上表的候选项只经过静态审查，实际复制前需明确用途、固定版本、保留许可并验证打包行为。

## 5. 面向用户的工作方式

qa-07 的[助理页面](../src/ui/agent/AssistantHome.tsx)只读取现有 AgentIndex。全局按普通对话和项目任务筛选，项目页匹配 uid、root、entry 与当前目标。切换与返回沿用[会话管理](../src/ui/agent/session.ts)，无需迁移数据。操作方式见[双模式工作台](DualMode.md)。下列通用偏好、条目复用和产物索引仍属后续阶段。

- Agent 左栏保留新建任务、资源中心和通用工具。qa-08 起全局助理默认显示名为「A宝」，可在标题旁修改或恢复默认，使用本机界面偏好保存，与项目、账号及模型输入无关。原项目行点击仍切换项目，右侧管理图标仍进入项目管理。进入项目后单独提供「项目助理」。IDE 保持编辑与仿真职责。
- 全局助理只展示本人明确保存的通用偏好、任务索引和可复用条目。选择具体条目可预览来源，跨工程复用时只携带选中的摘要，不自动拼接其他项目的对话、源码或附件。
- 项目助理显示当前项目、APP/IAP、工具链、原工程或副本；任务详情可回到原对话、查看证据和产物。资料访问由原有授权决定。无需新登录或手动选择回答格式。

以「参考 4660 的处理方式，看看 4545 是否也有同样的问题」为例，先选择 4660 的经验摘要“分别核对声明、链接上限和实际镜像”。切入 4545 后按其当前目标重新提取证据。不能把 4660 的地址、容量、版本值或验收结果继承给 4545。资料不足时列出缺项，不触发构建、写入或烧录。

## 6. Trellis 分阶段交付

[总任务](../.trellis/tasks/archive/2026-12/12-16-assistant-roadmap/prd.md)单独跟踪助理升级。原产品化路线的实物验收、模型思考强度验证维持原状态。

| 顺序 | 用户可见成果 | 验收重点 |
|---|---|---|
| [01 问答可靠性](../.trellis/tasks/archive/2026-12/12-16-assistant-replies/prd.md) | 普通咨询直接得到正文，错误说明具体原因 | qa-06 通过 A2 八例、主侧会话、未知工具与补丁拒绝、无重复操作 |
| [02 助理入口](../.trellis/tasks/archive/2026-12/12-16-assistant-scopes/prd.md) | 全局和项目入口独立，返回原会话 | qa-07 已验证 4660、4545、同名工程、模型切换、草稿和附件隔离 |
| [03 记忆与复用](../.trellis/tasks/archive/2026-12/12-16-assistant-memory/prd.md) | 已确认记忆可追溯、删除、按需引用 | qa-09 验证撤权、过期、冲突、跨项目预览和重启 |
| [04 任务协调](../.trellis/tasks/archive/2026-12/12-16-assistant-jobs/prd.md) | 任务拆解、进度、阻塞原因与汇总 | qa-09 验证并行读、互斥写、纠正、取消、断点及晚到结果 |
| [05 产物索引](../.trellis/tasks/archive/2026-12/12-16-assistant-artifacts/prd.md) | 产物按项目目标追溯至任务与验证 | qa-09 验证同名、缺失、覆盖、过期、失败和返回来源对话 |

各阶段单独验收。新增数据字段保持可选，旧记录缺少归属时标注待确认，不自动补为全局共享。回退时停用新增入口与调度，保留旧记录、原任务和工程产物。模型接口、目录授权或工程引用范围有实质变化时，实施前单独说明变化并确认。

## 7. 验证边界

调研时完成源码完整性检查、五条路径的静态比对和角色层 8 例离线复现。未证实 TRAE 宝所用代码与这两套开源仓库存在直接关系。

qa-09 通过本机模拟模型、隔离桌面与临时示例的 GCC、软件回归和本地 SVN 测试。4660、4545 仅用副本，复用保留的镜像检验交付内容。未重编产品固件、调用真实模型、连接外部服务或操作实物。

- [记忆](../src/main/agentMemory.ts)按本机保存，发送前校验来源、授权版本、目标和预览内容。引用回答不自动作为后续对话材料。用户手写的正文由用户确认，程序不会替用户判断其中哪些数据可以跨工程发送。
- [步骤调度](../src/main/agentJobs.ts)在原任务中保存每轮的步骤和终态。前置步骤只能指向更早的步骤。每步接收总目标、所选依赖各前 4000 字和按需勾选的资料，单步超时 180 秒。只读分析不分派工具，按顺序汇总结果。
- [产物索引](../src/main/agentArtifacts.ts)复用 SQLite 记录，按工程身份、目录、入口和目标保存最近 100 条批次关联。每个范围展示最近 12 条构建、30 条测试、12 条调试，最多复查 4 个关联副本。旧版记录缺少任务关联时不推断来源。仅展示摘要，未提供正文预览。交付比对重用 prepareDelivery，内容一致不能证明已经发布或烧录。

## 工作台与项目菜单

2026-12-16 开发版，未发布。上一节的产物索引仍只展示摘要。下列预览读取本机任务记录。

- 在助理的任务列表点预览，或在对话里点任务链接，右侧[工作台](../src/ui/agent/TaskDesk.tsx)可并排保留多个标签。预览时保留当前工程、草稿和附件。点「打开会话」才进入所选任务。支持展开操作记录、查看表格、代码块和改动。
- 普通对话可手动关联不同项目的任务。项目对话只允许关联同一工程、同一目标的任务。关联保存任务编号，预览内容不会自动送入模型。
- 右键项目行或点「更多」打开[项目菜单](../src/ui/agent/ProjectActions.tsx)。置顶、编辑显示名、归档和移除只整理本机列表。归档后可恢复，移除后可重新打开目录，均保留磁盘文件及历史任务。新任务、项目管理和文件管理使用所选项目。
- 旧工程的隔离副本保留身份文件并参与完整性检查。通用模型回放单独显示，不能证明产品 APP 和 IAP 已完成回归。
- 模型网关请求失败时查看状态码、错误类别和所选模型。点「取回问题并选模型」只取回问题文字，附件和资料引用需重新选择。选择模型后手动发送。内网 gpt-6.2-sol 在本次联调仍返回 HTTP 500，需由网关维护人员核查上游渠道。
