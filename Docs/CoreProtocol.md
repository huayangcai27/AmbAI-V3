# AmbAI Core 协议 1 与中断恢复

qa-49 · Windows x64 · 本地软件验证版

## 边界与构建

Electron 主进程从应用目录启动独立的 `ambai-core.exe`，独占子进程的标准输入和输出。没有网络监听端口、通用命令执行或用户指定的脚本接口。Rust 工作区中的 `native/core` 与既有 `native/trace` 各自构建。仓库根目录下执行以下命令，产物为 `target/release/ambai-core.exe`。

~~~powershell
cargo test --locked -p ambai-core
cargo build --locked --release -p ambai-core
~~~

需要 Rust 2024 版编译器与 MSVC 链接环境，标准库需包含文件锁 API。依赖版本在 Cargo.lock。首次构建需可用的 Cargo 注册表或本机缓存，依赖齐备时可加 --offline。绿色版使用已有二进制，不要求安装 Rust。

主进程提供工程选择、文件与固件身份核验、权限规则计算、用户确认和驱动返回事实，Rust 统一管理租约、授权及派发许可。主进程收到 dispatch 成功后还要检查本轮是否已被接管或撤权，才能实际调用工具。Rust 不能凭硬件命令成功派发就认定设备状态变化，也无法中止已在外部执行的命令。驱动、模型、截图和证据库仍由宿主接入。

- 启动参数为 --data-dir 后跟独立的核心资料目录，通常是 data/core-v1。仅该目录的一个写入者可启动。
- 正常使用同一 Windows 账号下的 %LOCALAPPDATA%/AmbAI/core-locks-v1 作为跨进程目录。--lock-dir 供隔离测试使用。不同机器或不同账户不共享该目录。
- 命令为 UTF-8 JSON Lines，每行一帧。标准错误仅用于诊断。通信中断时由宿主停止后续派发、重新建立进程和握手，不重发旧请求。进程存活通过 ping 检查。全程使用本机可信主进程提供的参数，不向渲染页或模型暴露原始 RPC。

## 帧与公共字段

~~~json
{"id":"h1","method":"hello","params":{"protocol":1}}
{"id":"h1","result":{"protocol":1,"pid":1234}}
{"id":"h2","method":"ping","params":{}}
{"id":"h2","result":{"protocol":1,"pid":1234,"waiting":0}}
{"id":"h3","error":"本轮操作不存在"}
{"event":"progress","taskId":"t","runId":"r","operationId":"o","phase":"preparing","owner":"PID 1234 · t2 · build"}
~~~

id 为当前连接的请求编号。回复按 id 归位，等待时可以交错。hello 必须先成功且协议号精确匹配。每轮使用新的 runId，每次操作使用新的 operationId，已使用的编号不得重新派发。任务 taskId 为 1 至 96 个 UTF-8 字节，路径按字节编码，不能用编号访问任意文件。单次操作的请求均带 taskId、runId、operationId，以下只列额外参数。所有时间戳均为 Unix 毫秒。

| 请求 | 参数与结果 |
| --- | --- |
| start | taskId、runId、project、target、goal，可附 snapshot、state。已有任务须增加 checked=true，原工程与目标一致且没有进行中或待核对的操作。返回完整任务。 |
| list | 可传 project、target 过滤，按最近更新倒序返回任务列表，省略 state、snapshot 和操作的 meta、result。 |
| detail | taskId，返回完整任务记录，宿主须再核对工程身份。 |
| checkpoint | taskId、runId，可传 state、snapshot，缺省的项保持不变。成功返回 true。 |
| prepare | tool、resources 数组、可选 hardware、erase、scope、meta、timeoutMs。持有全部资源后返回 {granted}。等待默认 30 秒，0 只尝试一次，最大 300 秒。 |
| cancel | id 为正在排队的 prepare 请求号，成功取消返回 true，已获锁或未找到返回 false。若获锁与取消交错，宿主核对返回并执行 finish。 |
| grantCheck | 硬件获锁后传 scope，可加 erase=true，返回当前可否复用任务授权。只要本次申请曾要求全片擦除，后续复核不得降低该要求。 |
| authorize | allowed 必须明确为 true 才能进入已授权阶段。硬件还需相同 scope，首次或擦除要求 confirmed=true。只有用户明确同意且 reusable=true 才能复用。拒绝会取消未派发操作，返回 false。 |
| dispatch | 硬件再次传 scope。核对本轮、授权、租约、物理文件身份后持久化派发门，返回 true。禁止重复。 |
| returned | 驱动确实返回后传可选 result，登记待验证的结果摘要。返回 true。 |
| finish | status 为 completed、failed、cancelled 或 unknown。可附 reason、result。completed 必须已有 returned，由宿主确认已核实结果和证据后提交，记入 verified 与 completed 两步。 |
| control | taskId、action、可选 reason、runId；带轮次时拒绝旧轮次。reconcile 另需 operationId、checked=true 和非空核对说明。返回当前任务。 |

## 状态与授权

任务保存 taskId、runId、project、target、goal、status、reason、createdAt、updatedAt、state、snapshot，以及 runs、operations、grants。当前轮的检查点在任务上，下一轮开始后旧值移入原 runs 条目。主进程将大段观察和证据放入单独的受保护证据库，只把引用、版本、必要的简短摘要和现场标识交给核心。核心 JSON 与本机互斥目录含工程路径、目标、目标描述、身份摘要等元数据，保留在本机受控用户目录，不随绿色包交付。

正常操作经历 preparing → waiting → authorized → dispatched → returned → verified → completed。waiting 表示已经持锁，等待规则或用户授权。操作记录保留资源、授权范围、元数据、摘要、失败原因和带时间的阶段历史。错误、取消和未知分别记录为 failed、cancelled、unknown。运行时授权只在当前执行轮和已核对范围内有效，允许本轮多次固件迭代。更换工程、设备、连接或已核对权限范围时不得沿用。单次许可在派发时消耗，擦除许可不可复用。grants 记录授予时间、范围、操作编号、是否擦除、复用范围、撤销时间与原因。重启仅恢复审计历史。

| control 动作 | 处理 |
| --- | --- |
| pause、stop、correct、takeover、interrupt | 分别暂停、停止、接受纠正、交给人工、标为中断。撤销授权，取消未派发操作。已发命令保留租约，等驱动回报或核对。 |
| revoke | 撤销当前任务的硬件授权并取消尚未派发的硬件步骤。软件任务可继续。 |
| complete、fail | 完成或失败。未结束的操作不能标为完成。晚到的收尾不覆盖未知命令标记。 |
| reconcile | 宿主要求用户核实现场并提供说明。仅可把本轮 unknown 改为 reconciled，释放对应隔离，不推断成功，不恢复授权，不自动重发。 |

## 互斥、落盘和恢复

资源项含 key 和 mode。mode 为 read 或 write。相同资源只允许并发读。绝对路径或 file: 加绝对路径同时核对规范路径与物理标识，Windows 采用卷序列号和文件索引，覆盖硬链接。输出目录尚不存在时解析最近的现有上级目录。debug、probe、com 等具名资源使用宿主定义的一致标识，硬件至少需要一个独占资源。无资源数组 [] 允许纯软件任务。进程内按冲突顺序排队，不同核心通过共享登记表和系统文件锁原子申请整组资源。等待事件报告占用者，取消与超时不启动命令。

每次关键转移将单个任务写入同目录临时文件，同步后替换正式 JSON。Windows 使用带写穿标志的替换。命令派发先登记可能产生副作用的租约，再保存任务，最后才回复成功。结束时先保存任务再释放租约。锁或数据状态不可写时进程退出，不从未保存的状态继续派发。发现损坏或不兼容记录时拒绝正常启动，须保留原资料诊断，不得自动清空。

启动后检查旧实例的系统文件锁，未派发的过期租约可回收。进行中的任务改为 interrupted。未派发步骤和纯读操作按取消记录；已派发的写操作或硬件命令即使已经收到驱动响应，只要没有核实结束，都转入 unknown，所有冲突申请继续被挡住。迁移到新锁目录时从记录重建隔离。用户核对现场、驱动停止情况、目标和产物后才能解除。旧命令仍可能运行时应保留隔离。继续任务须新建执行轮并重新授权。

验证入口为 native/core/tests/protocol.rs。测试会同时启动多个真实核心进程、创建临时硬链接、强制结束测试子进程，并模拟构建、改写与硬件应答。没有连接真实 Keil、探针、串口或板卡。

