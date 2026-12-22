# AmbAI qa-48 · Keil 驱动软件验证记录

2026-12-22，状态为软件模拟通过，真实 µVision 和目标板联调待验。qa-47 阶段记录中的自动连接和调试计划行为以本文更新为准。

## 入口与边界

- 工具条和 A 宝都从主进程进入。主进程负责权限、工程、设备、下载配置和构建产物核验。`src/main/keilDriver.ts` 管理常驻 Python 进程，`services/keil_driver/main.py` 串行分发请求。驱动连接标识只能校验当前 TCP 连接，无法证明板卡、芯片或探针身份。驱动核验通过不能代替硬件授权。
- `builder.py` 直接调用 UV4 命令行，编译、重建、清理和 Flash Download 不依赖 UVSOCK 握手。仍须通过主进程的操作授权。执行调试时不可并发构建或烧录。UV4 返回 0 或 1 且未超时、未解析到错误诊断才报告成功。`-c` 会清理该工程所有目标的构建输出。参见 [Keil 命令行及退出码](https://www.keil.com/support/man/docs/uv4cl/uv4cl_commandline.htm)。
- 调试前先在本机 µVision 打开所选工程及目标，启用 UVSOCK。AmbAI 默认访问 `127.0.0.1:4823`。离线查询状态不探测端口，未探测显示为 `null`。显式 `verifyTarget` 可以建立本机连接，只读取版本、窗口信息和当前目标，不打开工程、不切换目标、不进入调试。端口启用位置见 [Keil UVSOCK 设置](https://www.keil.com/support/man/docs/uv4cl/uv4cl_dg_other.htm)。
- `identity.py` 通过已连接 TCP 的两端地址和端口查服务进程，要求进程为 `UV4.exe`、窗口能唯一确定所选工程的完整路径，再用 `UV_PRJ_GET_CUR_TARGET` 读取目标名。标题只有短文件名、存在歧义、连接已过期或已更换等情况都会阻断。每个新连接分配新标识，调试动作前再次校验原绑定。Windows 依据为 [GetExtendedTcpTable](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getextendedtcptable) 和 [MIB_TCPROW_OWNER_PID](https://learn.microsoft.com/en-us/windows/win32/api/tcpmib/ns-tcpmib-mib_tcprow_owner_pid)。

## 停止位置和读数

1. `src/main/keilPlan.ts` 在暂停状态记录已有断点，校验当前目标中的文件和模块名。`main:77` 转换为 `BS \main\77`。用 `BL` 取回编号、启用状态和可执行地址。遇到未知断点格式拒绝继续。语法依据为 [Keil 行号表达式](https://www.keil.com/support/man/docs/uv4cl/uv4cl_db_exp_linenum.htm) 和 [BreakList](https://www.keil.com/support/man/docs/uv4cl/uv4cl_cm_breaklist.htm)。
2. 发出运行命令后，调试计划最多等待 30 秒。`keil_run` 可指定 `waitMs`，上限 120 秒。暂停和单步命令的应答可能只代表已接收，须轮询 `UV_DBG_STATUS` 校验。调试计划在暂停后要求连续两次 PC 和可用的 LR、SP 完全一致，再次核实暂停。以 PC 和断点地址比较，忽略 Thumb 状态位。`CNT` 不用作命中次数。
3. 只有位置一致才采集最多八个监视值。采集前后核对绑定和暂停状态，计划结束时再次检查 PC。变量用 `VSET` 类型解码，内存读取校验 `AMEM` 的地址、长度和错误计数。无法按标量解码的对象拒绝输出。没有写内存、写寄存器或任意命令行入口。
4. 仅在确认仍暂停，且编号、位置、类型、启用状态、计数条件和地址均未变化时，才用 `BK` 清理本轮新增断点并复查 `BL`。原有或报告重复的断点保留。取消不再发送新的控制命令。超时不自动暂停或复位。无法安全清理时提示用户核对断点，已发出的操作仍可能在进行。

这里的停止证据是轮询所得的状态与寄存器快照。`matchedBy: "pc"` 表示停在预期地址。无法凭此区分同一地址的人工暂停、异常停机和断点触发，也无法保证两次采样之间从未恢复运行。

## 二进制协议依据

公开用户手册可核对界面、命令行及断点命令。以下二进制布局另据本地检出的 [mdk_agnet_mcp 参考版本](https://github.com/xw1998/mdk_agnet_mcp/tree/5533efc7945f2d30de3157df8ecfbe4d110412eb) 对照实现，未取得本次目标机的实际报文。

| 项目 | qa-48 处理 | 参考源码 |
| --- | --- | --- |
| 帧与命令 | 32 字节小端头。只接收 `0x3000` 中原命令匹配的响应。目标名 `0x1017`，状态查询 `0x2004`，不再误用解锁命令 `0x0002`。 | [uvsock.py](https://github.com/xw1998/mdk_agnet_mcp/blob/5533efc7945f2d30de3157df8ecfbe4d110412eb/mdkdebug/uvsock.py) |
| 状态与采集 | 成功时解码状态载荷首字节，0 为暂停、1 为运行。状态码 6 表示未调试，11、12 分别表示运行和暂停。未知值报错。 | [client.py](https://github.com/xw1998/mdk_agnet_mcp/blob/5533efc7945f2d30de3157df8ecfbe4d110412eb/mdkdebug/client.py) |
| 命令输出 | 分离 `0x5020` 命令窗口输出和 `0x4000` 异步错误。仅接收 `BS`、`BK`、`BL` 内部构造的命令，核对窗口错误及断点列表。 | [interface.py](https://github.com/xw1998/mdk_agnet_mcp/blob/5533efc7945f2d30de3157df8ecfbe4d110412eb/mdkdebug/interface.py) 与 [联调记录](https://github.com/xw1998/mdk_agnet_mcp/blob/5533efc7945f2d30de3157df8ecfbe4d110412eb/docs/PITFALLS.md) |

## 本轮验证与保留项

- Python 专项覆盖流式分帧、陈旧响应、异步输出、重复断点、目标和连接更换、不同连接的进程匹配、运行和暂停、变量及寄存器读回、内存地址异常、模拟编译和下载失败。`tests/test_keil_driver.py` 使用内存报文序列替代 TCP 连接。
- TypeScript 专项覆盖真实 Python 子进程握手和缺失 UV4 的离线失败路径，以及模拟停止位置不符、读数未收敛、变量采集中位置变化、超时、取消、原有断点保护和临时断点清理。`tests/keil-ui.mjs` 是静态检查。
- 本轮未启动真实 UV4，未打开真实 UVSOCK，未连接、擦除、烧录或调试任何设备。后续真实联调仍需确认所用 µVision 版本的窗口标题、当前目标响应、断点列表格式及输出延迟、寄存器别名、脚本自动下载行为和板上运行结果。
