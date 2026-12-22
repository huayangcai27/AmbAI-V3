/* ARMCC 5 compiler fixture only. No board peripherals or startup library. */
volatile unsigned int count;

void Reset_Handler(void);

__attribute__((section("RESET"), used))
const unsigned int vectors[] = {0x20002000U, (unsigned int)Reset_Handler};

int main(void)
{
    count = 0;
    while (1)
    {
        count++;
    }
}

void Reset_Handler(void)
{
    (void)main();
    while (1) {}
}
