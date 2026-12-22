#include <stdint.h>

#define PERIOD 1000U
static volatile uint32_t count;

#ifdef __ARMCOMPILER_VERSION
/* Stack top required by Arm microlib, matching vector word 0. */
__asm__(".global __initial_sp\n.equ __initial_sp, 0x20002000");
#endif

__attribute__((noreturn)) void Reset_Handler(void);
__attribute__((section(".isr_vector"), used))
static const uintptr_t vectors[] = {0x20002000U, (uintptr_t)Reset_Handler};

static void update(void)
{
    /* Software-only example, no peripheral I/O. */
    count = (count + 1U) % PERIOD;
}

int main(void)
{
    count = 0;
    while (1)
    {
        update();
    }
}

void Reset_Handler(void)
{
    (void)main();
    while (1) {}
}
