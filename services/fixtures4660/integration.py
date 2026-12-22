"""联合验证 APP 镜像传输、恢复、复位交接和启动。"""
from io import BytesIO
import struct
from elftools.elf.elffile import ELFFile
from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE, UC_HOOK_MEM_WRITE
from unicorn.arm_const import UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_R0, UC_ARM_REG_SP
from .firmware import Firmware
from .iap import transfer


def test_actual_app_image(f, data):
    f.feed(b''.join(transfer(data)))
    assert f.call('iap_ymodem_receive') == 1
    assert bytes(f.uc.mem_read(0x08008000, len(data))) == data
    f.uc.mem_write(0x20000000, f.initial_ram)
    assert f.ready() == 1
    f.call('iap_menu_action', ord('2'))
    assert f.jumps == 1


def test_factory_app(axf):
    app = Firmware(axf, factory=True)

    def read_record():
        address, dest, size, _ = app.args()
        app.uc.mem_write(dest, bytes(app.fram[address:address + size]))
        return 1

    def write_record():
        address, src, size, _ = app.args()
        if app.save_ok:
            app.fram[address:address + size] = app.uc.mem_read(src, size)
        return app.save_ok

    app.stub('iap_fram_read', read_record)
    app.stub('iap_fram_write', write_record)
    app.stub('iap_fram_read', lambda: 0)
    assert app.call('app_iap_factory_apply') == 0
    app.stub('iap_fram_read', read_record)
    app.param('devicetype', 4, '<B')
    app.param('md_baud', 7)
    raw = struct.pack('<HBBIIHH', 0xb423, 1, 2, 100, 0x12345678, 0, 0)
    app.uc.mem_write(app.scratch, raw)
    app.call('iap_record_save', app.scratch)
    names = ('s_EnergyArchive', 's_DemandArchive', 'MeterRateEpEq', 'MeterCalibPara')
    for name in names:
        app.uc.mem_write(app.addr(name), b'\x5a' * app.sizes[name])
    histories = {name: bytes(app.uc.mem_read(app.addr(name), app.sizes[name])) for name in names}
    app.save_ok = 0
    assert app.call('app_iap_factory_apply') == 0 and app.fram[0x1ff3] == 2
    app.save_ok = 1
    app.stub('Meter_Rate_SaveToFRAM', lambda: 0)
    assert app.call('app_iap_factory_apply') == 0 and app.fram[0x1ff3] == 2
    del app.hooks[app.addr('Meter_Rate_SaveToFRAM') & ~1]
    assert app.call('app_iap_factory_apply') == 1
    assert app.param('md_baud') == 5 and app.param('devicetype', fmt='<B') == 4
    assert app.fram[0x1ff3] == 0
    for name, before in histories.items():
        assert bytes(app.uc.mem_read(app.addr(name), len(before))) == before


CRM_CTRLSTS = 0x40023874


RESET_FLAGS_MASK = 0xFC000000


RESET_CLEAR_BIT = 0x01000000


WDT_KEY = 0x40003000


RAM_START = 0x20000000


RAM_SIZE = 0xC000


STOP = 0x2000F000


class Image:
    def __init__(self, axf, machine, chain):
        self.chain = chain
        self.stream = BytesIO(axf)
        self.elf = ELFFile(self.stream)
        self.symbols = {item.name: item.entry.st_value
                        for item in self.elf.get_section_by_name('.symtab').iter_symbols()
                        if item.name}
        self.sizes = {item.name: item.entry.st_size
                      for item in self.elf.get_section_by_name('.symtab').iter_symbols()
                      if item.name}
        for segment in self.elf.iter_segments():
            if segment.header.p_type == 'PT_LOAD':
                machine.mem_write(segment.header.p_paddr, segment.data())

    def address(self, name):
        return self.symbols[name]

    def close(self):
        self.stream.close()


def read_u32(machine, address):
    return struct.unpack('<I', machine.mem_read(address, 4))[0]


def write_u32(machine, address, value):
    machine.mem_write(address, struct.pack('<I', value))


def run_until(machine, image, start, stop_name, trace_names=()):
    reached = []
    hooks = []
    stop_address = image.address(stop_name) & ~1

    def observe(uc, address, size, name):
        reached.append(name)
        if address == stop_address:
            uc.emu_stop()

    for name in (*trace_names, stop_name):
        address = image.address(name) & ~1
        hooks.append(machine.hook_add(UC_HOOK_CODE, observe, name,
                                      begin=address, end=address))
    try:
        machine.emu_start(start | 1, 0, count=4000000)
    finally:
        for hook in hooks:
            machine.hook_del(hook)
    assert machine.reg_read(UC_ARM_REG_PC) == stop_address, (stop_name, reached)
    return reached


def boot_to_main(machine, image, flash_base):
    # 模拟前一固件留下的非零 RAM，按两条工具链各自的启动顺序核验。
    machine.mem_write(RAM_START, b'\xA5' * RAM_SIZE)
    stack, entry = struct.unpack('<II', machine.mem_read(flash_base, 8))
    assert RAM_START <= stack <= RAM_START + RAM_SIZE and stack % 8 == 0
    assert entry == image.address('Reset_Handler') and entry & 1
    machine.reg_write(UC_ARM_REG_SP, stack)
    if image.chain == 'GCC':
        assert stack > RAM_START
        reached = run_until(machine, image, entry, 'SystemInit', ('Reset_Handler',))
        assert reached == ['Reset_Handler', 'SystemInit']
        si, sd, ed, sb, eb = (image.address(k) for k in ('_sidata', '_sdata', '_edata', '_sbss', '_ebss'))
        assert RAM_START <= sd < ed <= sb < eb <= stack
        assert flash_base <= si and si + ed - sd <= (0x08040000 if flash_base == 0x08008000 else 0x08008000)
        assert machine.mem_read(sd, ed - sd) == machine.mem_read(si, ed - sd)
        assert not any(machine.mem_read(sb, eb - sb))
        reached += run_until(machine, image, image.address('SystemInit'), 'main', ('__libc_init_array',))
        assert reached == ['Reset_Handler', 'SystemInit', '__libc_init_array', 'main']
        assert read_u32(machine, image.address('system_core_clock')) == 8000000
        return stack
    reached = run_until(machine, image, entry, 'main',
                        ('Reset_Handler', 'SystemInit', '__scatterload', '__scatterload_zeroinit'))
    assert reached == ['Reset_Handler', 'SystemInit', '__scatterload', '__scatterload_zeroinit', 'main']
    assert read_u32(machine, image.address('system_core_clock')) == 8000000
    return stack


def check_initial_memory(machine, iap, app):
    iap_stack = boot_to_main(machine, iap, 0x08000000)
    assert struct.unpack('<II', machine.mem_read(iap.address('s_baud'), 8)) == (38400, 9600)
    assert not any(machine.mem_read(iap.address('s_packet'), iap.sizes['s_packet']))
    return iap_stack


def check_app_initial_memory(machine, app):
    app_stack = boot_to_main(machine, app, 0x08008000)
    assert struct.unpack('<H', machine.mem_read(app.address('s_last_address_code'), 2))[0] == 1
    assert struct.unpack('<8h', machine.mem_read(app.address('g_temp_raw'), 16)) == (-1000,) * 8
    for symbol in ('s_task_timer', 'SysPara', 'g_app_diagnostics', 'g_app_reset_flags',
                   'g_datasave_max_duration_us'):
        assert not any(machine.mem_read(app.address(symbol), app.sizes[symbol])), symbol
    return app_stack


def check_reset_handoff(machine, iap, app):
    # 状态寄存器中包含 WDT/POR 复位标志，同时保留 LICK 使能和就绪位。
    original = 0x28000003
    reset_flags = original & RESET_FLAGS_MASK
    keys = []
    clear_writes = []
    pending_clear = [False]

    def record_write(uc, access, address, size, value, data):
        if address == WDT_KEY:
            keys.append(value)
        if address == CRM_CTRLSTS and value & RESET_CLEAR_BIT:
            clear_writes.append(value)
            pending_clear[0] = True

    def hardware_clear(uc, address, size, data):
        if pending_clear[0]:
            value = read_u32(uc, CRM_CTRLSTS)
            write_u32(uc, CRM_CTRLSTS, value & ~(RESET_FLAGS_MASK | RESET_CLEAR_BIT))
            pending_clear[0] = False

    write_u32(machine, CRM_CTRLSTS, original)
    watch = machine.hook_add(UC_HOOK_MEM_WRITE, record_write)
    hardware = machine.hook_add(UC_HOOK_CODE, hardware_clear)
    try:
        check_initial_memory(machine, iap, app)
        assert not any(machine.mem_read(iap.address('g_iap_reset_flags'), 4))
        run_until(machine, iap, iap.address('main'), 'iap_board_init')
        assert read_u32(machine, iap.address('g_iap_reset_flags')) == reset_flags
        assert read_u32(machine, CRM_CTRLSTS) == original
        assert not clear_writes

        app_stack = check_app_initial_memory(machine, app)
        assert read_u32(machine, CRM_CTRLSTS) == original
        run_until(machine, app, app.address('main'), 'nvic_priority_group_config')
        assert read_u32(machine, app.address('g_app_reset_flags')) == reset_flags
        assert len(clear_writes) == 1
        assert clear_writes[0] & 3 == original & 3
        assert read_u32(machine, CRM_CTRLSTS) == original & 3
        assert keys.count(0xCCCC) == 2 and keys.count(0xAAAA) == 2
    finally:
        machine.hook_del(hardware)
        machine.hook_del(watch)
    return app_stack


def check_datasave_timing(machine, app, stack):
    calls = []
    ticks = []

    def timer(uc, address, size, data):
        uc.reg_write(UC_ARM_REG_R0, ticks.pop(0))
        uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR))

    def save(uc, address, size, data):
        calls.append(1)
        uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR))

    timer_address = app.address('bsp_timer_now_us') & ~1
    save_address = app.address('task_datasave') & ~1
    timer_hook = machine.hook_add(UC_HOOK_CODE, timer, begin=timer_address, end=timer_address)
    save_hook = machine.hook_add(UC_HOOK_CODE, save, begin=save_address, end=save_address)
    try:
        for start, end, expected in ((1000, 1500, 500), (2000, 2400, 500),
                                     (0xFFFFFFF0, 0x20, 500), (0xFFFFFF00, 0x300, 1024)):
            ticks[:] = [start, end]
            machine.reg_write(UC_ARM_REG_SP, stack)
            machine.reg_write(UC_ARM_REG_LR, STOP | 1)
            machine.emu_start(app.address('task_datasave_timed') | 1, STOP, count=100000)
            assert machine.reg_read(UC_ARM_REG_PC) == STOP
            assert not ticks
            assert read_u32(machine, app.address('g_datasave_max_duration_us')) == expected
        assert len(calls) == 4
    finally:
        machine.hook_del(timer_hook)
        machine.hook_del(save_hook)


def startup(app_axf, iap_axf, chain):
    machine = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    for address, size in ((0x08000000, 0x40000), (RAM_START, 0x10000),
                          (0x40023000, 0x1000), (0x40003000, 0x1000),
                          (0xE000E000, 0x1000)):
        machine.mem_map(address, size)
    iap = Image(iap_axf, machine, chain)
    app = Image(app_axf, machine, chain)
    write_u32(machine, 0x40023800, 0x83)
    write_u32(machine, 0x40023808, 0x40000000)
    stack = check_reset_handoff(machine, iap, app)
    check_datasave_timing(machine, app, stack)
