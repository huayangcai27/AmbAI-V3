# AmbAI V3

**面向嵌入式开发的 AI 工作台** · Windows x64 · qa-50 · [MIT](LICENSE)

打开 Keil 工程，选中目标，就可以和 A宝 一起读源码、查构建日志、审阅修改。任务中心把每一步操作和对应的回执放在一起，方便你确认哪些步骤已完成、哪些仍需现场核对。

[从源码构建](#开发与构建)　·　[更新历史](CHANGELOG.md)　·　[模型登录](Docs/ModelLogin.md)　·　[安装与回退](Docs/Distribution.md)

GitHub 提供源码和构建资源。外部用户请从源码构建，使用自定义 API 或跳过登录。公司内网用户可从[内网发布页](http://192.168.46.26:3001/caihuayang/AmbAI/releases/tag/qa-50)下载安装包。

![AmbAI 工作台，左侧选择工程和任务，上方查看 Keil 目标，中间查看对话和命令说明](Docs/screenshots/qa50-workbench.png)

*图中在示例工程里查询了 Keil 构建命令的离线说明，未执行编译，也未连接设备。*

## 第一次使用

1. **安装**　从内网发布页下载 `AmbAI-qa-50-win-x64.zip`，解压后双击 `AmbAI-qa-50-Setup.exe`。安装版自带运行环境，使用 Keil 或 SVN 时需另行配置对应工具。
2. **检查本机工具**　欢迎页可以选择主题、填写称呼，也可以跳过。此时无需选择芯片、启动 Keil 或连接开发板。要重新查看引导，请打开「设置 → 通用 → 打开欢迎页」。
3. **选择模型服务**　可登录公司账号或使用自定义 API。公司账号优先沿用上次有效的令牌，其次选名为 AmbAI 的令牌，再取第一枚有效令牌。确认账号没有任何令牌时会自动创建一枚。可在「账号管理」切换。只浏览工程或使用本地工具时可跳过登录。
4. **打开工程**　选择含 `.uvprojx` 的工程目录，核对当前目标。若提示缺少器件包或编译器，打开「平台与依赖」查看目标要求。开始调试或烧录时，再确认连接、设备身份和操作授权。

| 选择主题 | 检查本机工具 |
| --- | --- |
| ![首次启动时选择主题或直接打开工程](Docs/screenshots/qa50-welcome.png) | ![本机环境检查，列出工具与可用编译器](Docs/screenshots/qa50-tools.png) |

## 从工程问题到执行结果

| 要做的事 | 在哪里操作 |
| --- | --- |
| 理解一段代码 | 在项目对话中引用代码、附上截图或选择工程资料。可以先问「这个目标从哪里初始化串口？列出调用顺序和文件位置」。 |
| 排查编译失败 | 在 Keil 工具栏核对目标、打开构建日志，把首条错误交给 A宝 分析。 |
| 审阅或恢复修改 | 在「代码变更」查看差异，或到「任务检查点」选择要恢复的文件。 |
| 核对任务执行情况 | 点击回答旁的「依据」或打开「任务中心」，查看执行步骤、授权、回执及报告。 |
| 复用工程资料 | 通过项目管理和知识库整理资料，按当前任务需要选择引用范围。 |

![任务中心展示示例任务的执行记录、当前命令和目标板最近一次回执](Docs/screenshots/qa50-task.png)

**任务完成与设备状态需要分别确认。** 图中的离线查询已完成，目标板状态仍为未知。若烧录或调试命令显示「结果未知」，先检查驱动、输出文件和设备，再决定是否继续。停止 AI 会阻止后续派发，已发出的命令仍可能执行。恢复源码也不会还原设备状态。

## 支持范围与数据安全

- **工具链**　当前新建和构建支持 Keil AC5 V5.06 update 7（build 960）。检查页能列出 AC6，但不代表当前目标能用 AC6 构建。GCC/CMake 工程仅用于只读分析和迁移评估。
- **工程权限**　工作台只读展示 Keil 工程树。写入源码和操作硬件分别受权限控制。详见[任务执行与授权](Docs/Runtime49.md)和[变更审阅与恢复](Docs/Review49.md)。
- **模型与资料**　公司网关使用 HTTP，仅在可信内网使用。提交请求前核对所选服务、源码、附件和截图的共享范围。请勿把本地数据目录、凭据、工程会话或未经检查的任务报告提交到仓库。

## 开发与构建

在 Windows x64 上准备 Git LFS、Node.js 22.12 或更高版本、pnpm 11.25.0、Python 3.12 x64、支持 Rust 2024 和标准库文件锁的 Rust MSVC 工具链、MSVC 链接环境及 .NET Framework 4.8。以下命令在仓库根目录执行。

```powershell
git lfs pull
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

`pnpm build` 包含 TypeScript 检查、Rust 核心、截图工具和桌面应用构建。安装包的装配与独立试装见[分发说明](Docs/Distribution.md)。

### 常用检查

```powershell
cargo test --workspace --locked
pnpm test tests/newApi.test.ts tests/projectDependencies.test.ts
python -m pip install -r requirements-test.txt
python -B -X utf8 -m pytest -q -p no:cacheprovider tests/test_keil_driver.py
node tests/onboarding.mjs
node tests/staged-environment.mjs
node tests/account-restart.mjs
```

桌面测试使用隔离配置。模拟网关和驱动的结果仅覆盖软件路径，实际编译、烧录和调试需在相应工具链与目标板上验证。

### 代码导航

| 模块 | 职责 |
| --- | --- |
| [React 工作台](src/ui/agent/App.tsx) | 新手引导、工程对话、工具栏与任务中心 |
| [Electron 主进程](src/main/main.ts) | 管理窗口、工程上下文、模型会话和工具调用 |
| [Rust 核心](native/core) | 调度任务、管理资源锁和授权，记录执行结果。参阅[进程协议](Docs/CoreProtocol.md) |
| [Python 服务](services) | 解析工程、核对依赖、调用 [Keil 驱动](services/keil_driver) |
| [DefuSnap](native/DefuSnap/README.md) | 截屏、标注并将图片送回发起操作的草稿 |

[更新历史](CHANGELOG.md)　·　[历史开发与验收资料](Docs/README-history.md)

## 许可证

AmbAI 自有代码采用 [MIT 许可证](LICENSE)。使用、修改和分发时请保留版权声明和许可文本。

随仓库提供的第三方代码、二进制文件和资源各自遵循原许可，包括 [DefuSnap](native/DefuSnap/LICENSE)、[Electron](runtime/LICENSE)、[Chromium 相关组件](runtime/LICENSES.chromium.html) 和 [Codex CLI](runtime/tools/codex/LICENSE)（[NOTICE](runtime/tools/codex/NOTICE)）。Keil 和模型服务需另行取得使用权限。
