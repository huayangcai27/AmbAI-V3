/* Software-only debugger fixture. No peripherals. */
#include <stdint.h>
typedef struct {
    uint32_t value;
    uint32_t items[3];
} Reading;

static volatile Reading reading;

__attribute__((noreturn)) void Reset_Handler(void);
__attribute__((section(".isr_vector"), used))
static const uintptr_t vectors[] = {0x20002000U, (uintptr_t)Reset_Handler};

static __attribute__((noinline)) void sample(uint32_t input)
{
    volatile uint32_t local = input + 10U;
    reading.value = local;
    reading.items[0] = 11U;
    reading.items[1] = 22U;
    reading.items[2] = 33U;
    local++; /* inspect here */
}

int main(void)
{
    volatile uint32_t caller = 7U;
    while (1)
    {
        sample(caller);
        caller++;
    }
}

void Reset_Handler(void)
{
    (void)main();
    while (1) {}
}
