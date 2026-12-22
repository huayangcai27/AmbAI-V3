# AmbAI 离线试装、升级及回退

## qa-50 Windows x64 安装版 · 2026-12-22

版本 0.1.0-qa.50，沿用下方 qa-49 构建依赖。完成构建后使用 `python -B -X utf8 scripts/distribution.py --build qa-50 --embed build-resources/python-3.12.10-embed-amd64.zip --output out/AmbAI-qa-50-Setup.exe`。使用独立目录按本文的安装和检查命令复核。首次引导仅检查本机工具，打开工程后按实际目标核对依赖。

## qa-49 本地绿色版 · 2026-12-22

Windows x64，沿用 qa-48 依赖，增加支持 Rust 2024 和标准库文件锁的 Rust MSVC 工具链以及 MSVC 链接环境。Node 22.12+，pnpm 11.25.0，Python 3.12 x64，.NET Framework 4.8。需要 pnpm 和 Cargo 的锁定依赖或本机缓存。用户运行绿色版无需单独配置 Rust 或 Python。

~~~powershell
pnpm install --frozen-lockfile
cargo test --workspace --locked
pnpm build
python -B -X utf8 scripts/distribution.py --build qa-49 --embed build-resources/python-3.12.10-embed-amd64.zip --portable-root out/qa49-portable
~~~

绿色版目标必须是未占用的新目录。构建入口调用 `scripts/build-core.mjs`，生成 `out/ambai-core.exe`，与原生截图工具一起进入版本清单。绿色版根目录启动器校验清单并选择活动版本。移动整个目录，不要只复制启动器。源码压缩包由干净源文件和完整配套 runtime 目录组成。若从内网 qa-48 拉取历史基线，请先确保 Git LFS 对象已经还原，qa-49 在该基线上另行构建。测试资料、账户和会话均不随包分发。

## qa-48 本地绿色版 · 2026-12-22

本次不生成安装程序。使用 Windows x64、Node 22.12+、pnpm 11.25.0、Python 3.12 x64 和 .NET Framework 4.8。源码包保留 Electron、Codex CLI 及许可、Python 运行库、原生报文程序与其源码。随包的 Python 嵌入压缩包仅供打包，开发与测试使用独立 Python 环境。在源码根目录执行以下命令，绿色版目标目录必须尚不存在。

~~~powershell
pnpm install --frozen-lockfile
pnpm build
python -B -X utf8 scripts/distribution.py --build qa-48 --embed build-resources/python-3.12.10-embed-amd64.zip --portable-root out/qa48-portable
~~~

如从开发目录执行，将 `--embed` 改为已核验的同版本官方嵌入包路径。生成过程复用原有载荷清单和启动器，核实每个文件后再放入新目录。绿色版在自身目录写入数据，请解压到可写位置。不要混用不同版本的 `active.txt` 和 `versions`。分发前仅使用干净的构建输出。开发依赖按锁文件还原，外部 Keil、SVN 和模型账号另行配置。

## 早期安装版记录

格式 1　·　2026-12-16　·　Windows x64 本机验证版　·　[第五阶段验收记录](../.trellis/tasks/archive/2026-12/12-16-desktop-distribution/verification.md)

## 使用安装版

双击安装程序，为当前用户安装。默认启动入口为 `%LOCALAPPDATA%\AmbAI\AmbAI.exe`。安装界面会尝试创建“AmbAI（安装版）”快捷方式，保留已有同名快捷方式。原开发版继续使用自己的 local-data。安装版不会自动导入开发者资料或账号。

进入 **Agent → 设置 → 工具路径**，点击 **检查运行环境**，查看当前构建、内置依赖、AT32F423 编译环境和 SVN。通过“选择”手动配置，通过“重查”恢复自动发现。路径修改后重新检查。Keil、GCC、CMake、Ninja、GDB、器件包、SVN 命令行、调试器及仿真平台按需自行配置。原理图分析另外需要 Node 与 Konium。工具可运行与具体工程编译、服务登录和设备联通分别验证。

升级前退出 AmbAI 并妥善备份重要资料。运行另一构建的安装程序，选择安装此版本。已有上一版时，可在安装程序中选择回退。相同构建重复安装只核验文件，不改变上一版。程序损坏或校验失败请保留现场，核对目录权限、磁盘空间及安装包，勿清空用户数据。

| 路径 | 用途 |
| --- | --- |
| AmbAI.exe、running.lock | 稳定启动入口和运行互斥 |
| active.txt | 格式、当前构建及上一构建的标识 |
| versions/ | 每个构建目录包含程序和文件清单。标识取自完整清单摘要 |
| data/ | 本机配置、会话、任务、构建记录和本地版本等。升级及回退不还原数据 |

同一数据格式内切换程序。若后续出现不向前兼容的数据库变更，须另行设计迁移和恢复。切换程序不会还原外部工程或已修改的固件。异常中断留下的暂存目录不参与版本轮换。

## 本机保留策略（2026-12-18，开发版）

通过新版 AmbAI.exe 启动后，主窗口出现且进程继续运行 2 秒，启动器才更新 started.txt 并清理旧版本。保留 active.txt 指定的当前版和回滚版。连续升级时优先保留最近成功启动的版本。老安装首次升级以原活动版为基准。显式回退仍交换两版。启动标记只表示窗口启动，业务验收另行进行。

只回收文件与安装清单一致的旧版本。发现额外文件、链接目录、占用或校验异常时跳过，后续启动再检查。安装时对内容相同的 Codex CLI 和 Arm GDB 可执行文件使用硬链接，无法链接时保留独立副本。两个版本共享文件内容，更新工具应随新包安装，勿原地写入。

- 日常开发省略 --output，装配成功后替换 out/AmbAI-dev.exe。
- 仅 out/AmbAI-qa-数字.exe 参与 QA 轮换。保留新包和修改时间最新的一个未保护旧包。
- 待验收包旁创建空文件，例如 out/AmbAI-qa-26.exe.keep。受保护包不占轮换名额，验收完成后移除标记，下次构建再参与轮换。开发包同样支持 .keep 防覆盖。
- 正式包使用其他名称或独立目录，不使用上述开发和 QA 专用路径。

## 构建与复核

1. 按 [README](../README.md#构建与检查) 准备开发工具，运行 `pnpm build`。程序包需要 x64 Electron 44.11.0 运行目录、Codex CLI 0.177.4、clangd 22.1.1、ambai-trace.exe、esbuild 和 Windows .NET Framework 4.x 编译器。安装机无需 Node、pnpm 或 Python 即可启动工作台。
2. 准备已核验的 [Python 3.12.10 Windows x64 嵌入包](https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip)。按 requirements.txt 准备匹配的库，优先从 runtime/python 读取，其次从构建解释器的 Lib/site-packages 读取。Pillow 必须为 CPython 3.12 x64 构建。包内只带入指定模块和对应元数据。
3. 在工程根运行以下示例。构建标识用于区分试装包，软件正式版本仍取自 package.json。QA 和正式输出必须为新文件。

```powershell
$embed = "$HOME\Desktop\download\python-3.12.10-embed-amd64.zip"
python -B -X utf8 scripts/distribution.py --embed $embed --build qa-02 --output out/AmbAI-qa-02.exe
```

隔离验证使用 `--install --root <全新本机目录>`、`--check --root <同一目录>`、`--rollback --root <同一目录>`。使用完整路径并等待退出，退出码 0 代表该操作完成。该入口不创建桌面快捷方式。首次安装和升级均先解包并核对清单，再切换程序。验证时记录运行目录、实际工具路径、项目与任务、回退前后数据库和工程内容。

qa-18 起，安装版的开机启动项指向安装根目录的 AmbAI.exe，切换版本时沿用同一入口。本机可选的 Keil 经典工具栏原图放在安装根目录 data/icons/uv5 下，独立于版本目录。安装包不含这些图标，缺失时使用内置图标。开发环境仍可从 runtime/icons/uv5 读取。

qa-19 安装版自带 Arm GDB 14.3 及许可说明，构建取本机 Desktop/Dev_tools/arm-gnu-14.3-rel1-verified-range。SEGGER 驱动、Commander、GDB Server 仍使用本机安装。安装时同步更新固定入口 AmbAI.exe，桌面快捷方式图标指向该入口的第 0 个图标，窗口、托盘和启动器共用与侧栏一致的墨绿色 A。此变更不覆盖本地 Keil 工具栏图标。

本阶段没有对外发布。正式发布前仍需在独立目标机复核依赖、软件许可和签名，安装包发布按既有授权流程执行。
