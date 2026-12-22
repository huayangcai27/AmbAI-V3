"""4660 产品专用的离线回放，来源为 P10 验收副本的 .ambai/tests。

app 和 iap 保留 verify_10_9_firmware、verify_10_9_iap 的用例与顺序。
firmware 合并两个 verify_920_firmware 共用的机器模型，工厂恢复沿用联合测试配置。
integration 包含真实 APP 镜像传输、出厂恢复，以及 AC5 和 GCC 各自的启动检查。
镜像从主进程确认过的构建读入。运行时不引用工程中的 Python 模块或历史结果。
"""
