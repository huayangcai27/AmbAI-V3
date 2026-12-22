cmake_minimum_required(VERSION 3.21)
set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
find_program(ARM_GCC arm-none-eabi-gcc REQUIRED)
find_program(ARM_OBJCOPY arm-none-eabi-objcopy REQUIRED)
set(CMAKE_C_COMPILER "${ARM_GCC}")
project(BenchDemo C)
add_executable(demo main.c)
source_group("APP" FILES main.c)
set_target_properties(demo PROPERTIES SUFFIX ".elf")
target_compile_options(demo PRIVATE -mcpu=cortex-m4 -mthumb -g -O0 -Wall)
target_link_options(demo PRIVATE -mcpu=cortex-m4 -mthumb -nostdlib "-T${CMAKE_CURRENT_SOURCE_DIR}/demo.ld" -Wl,-Map=demo.map)
add_custom_command(TARGET demo POST_BUILD
    COMMAND "${ARM_OBJCOPY}" -O ihex demo.elf demo.hex
    COMMAND "${ARM_OBJCOPY}" -O binary demo.elf demo.bin
    VERBATIM)
