"""AmbAI Keil 驱动 sidecar（阶段 1 原型）。

仅通过 UV4.exe 命令行与 UVSOCK 本机协议驱动 Keil µVision；不提供任意命令窗口命令、
写内存或写寄存器接口。所有对外方法返回统一封套，见 contract.py。
"""

DRIVER_VERSION = "0.1.0-stage1"
PROTOCOL_VERSION = 1
