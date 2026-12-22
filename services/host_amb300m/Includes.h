/* Host test shim. The bound C file is compiled without any source edits. */
typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
unsigned __int64 strlen(const char *s);
/* Only referenced by SysDelayMs. No timing or I/O function is exported. */
static void ClearWdt(void) {}
static void UartInitPro(void) {}
static void MeterCom_Idle(void) {}
