# AmbAI 截图组件 · qa-49

默认由输入框的截图按钮、Ctrl+Alt+S 或“添加附件 → 选区截图”启动。在屏幕上框选后可画箭头、输入文字、打码或滚动截长图。打码默认全黑遮盖，可选马赛克等样式。涉及机密内容时建议使用全黑并复核成图。“附加窗口”和“Keil 窗口截图”将所选窗口交给同一编辑器，可二次裁剪。需要滚动采集时使用选区入口，静态窗口图片不能再次滚动。

选择完成或按 Enter 只把成图加入发起对话的草稿。Esc 可退出当前工具，回到选择模式再按 Esc 可取消截图。对话、工程切换或关闭时丢弃迟到结果。点击草稿里的 PNG 可选择“继续编辑原图”，再次确认后在原位置替换。只有用户发送消息后，附件才随消息交给模型。Keil 专用入口校验工具路径、窗口句柄、进程号和创建时间，再核对所选标题。屏幕像素不能替代驱动读数。详见 [qa-49 截图与验证](../../Docs/Capture49.md)。

## 代码来源与边界

基于 [DefuSnap 固定版本 56418a2](https://github.com/a1010779477/DefuSnap/tree/56418a21c84d622767650b8d84fe5bd358590039) 的截图、编辑及滚动拼接源码。上游 MIT 声明保留在 [LICENSE](LICENSE)，构建时一并复制。AmbAI 更换程序入口、工具栏、成图出口、超限提示和部分快捷键。无需另装 DefuSnap，不带独立托盘、开机启动、历史图库、OCR 入口、识别进程、模型或识别运行库。文字工具是手动标注。滚动拼接按图像特征定位，可选用 Excel 视口定位。

- 输入框和选窗见 src/ui/agent/Composer.tsx、PlusDialog.tsx。独立绘图仍用 Sketch。
- src/main/screenCapture.ts 管理窗口、选窗复核、互斥和退出恢复。框选前隐藏 AmbAI 窗口。选窗取 Electron 返回的指定窗口画面后隐藏工作台。最小化、受保护或改名的窗口可能需要重新选择。
- src/main/defuBridge.ts 只启动应用目录内 out/DefuSnap/AmbAI.Capture.exe。窗口模式由标准输入传入长度及 PNG。选区由组件抓取。标准输出依次写入图片数量、各图片长度和 PNG，长度与数量都是 32 位小端无符号整数。退出码 0 表示完成，2 表示取消。主进程校验整批结果后再交给既有附件服务。
- Program.cs 只在最终确认时导出扁平化成图。画面不经系统剪贴板，不写截屏临时文件。工具偏好和用户主动导入的贴画在当前配置的 electron/capture 目录。组件在父进程退出时退出。
- 单图不超过 16384 像素单边、2400 万像素及 20 MiB。超限时按原图像素自动分片，可在分页预览中逐张放大或返回编辑。附件总量受草稿剩余容量限制，整条消息上限为 12 个文件、40 MiB。滚动图超过原生编辑器 60000 像素单边、6400 万像素或遇到内存不足时，缩放前单独确认。

## 构建与验证

Windows x64，需 .NET Framework 4.8 和系统附带的 64 位 csc.exe。源码和许可证均在此目录，构建无须联网。以下命令在工程根目录执行。

~~~powershell
node scripts/build-snap.mjs --test-snap
node node_modules/vitest/vitest.mjs run tests/defuBridge.test.ts tests/capture.test.ts tests/capture49.test.ts
node scripts/build.mjs
node tests/defuSnap.mjs
~~~

绿色版复测时向最后一个命令追加版本目录下 AmbAI.Desktop.exe 的绝对路径。脚本使用全新隔离配置，直接加载待验版本的截图程序集，以合成位图测试框选、标注、遮盖、撤销、拼接和分片。测试专用 WinForms 窗口用于核验进程身份，图像由合成画面提供。真实工作台和原生编辑器验证确认、取消、继续编辑、任务切换以及成图像素。带箭头和黑色遮盖的样图存于 out/test/defusnap-*/qa49-synthetic.png。该测试不截取真实桌面，不连接硬件或模型。
