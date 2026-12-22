"""4660 指令回放夹具，沿用 P10 的 verify_920_firmware。"""
from io import BytesIO
import struct

from elftools.elf.elffile import ELFFile
from elftools.dwarf.dwarf_expr import DWARFExprParser
from unicorn import Uc, UcError, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE, UC_HOOK_MEM_WRITE
from unicorn.arm_const import *


class Firmware:
    # 工厂恢复用 P10 联合夹具，不挂接独立 APP 才有的 GPIO、CRM 和当前帧缓冲。
    crm_reset_pending = False
    scratch = 0x2000D000
    stop = 0x2000F000

    def __init__(self, axf, *, factory=False):
        self.stream = BytesIO(axf)
        self.elf = ELFFile(self.stream)
        self.symbols = {s.name: s['st_value'] for s in self.elf.get_section_by_name('.symtab').iter_symbols() if s.name}
        self.sizes = {s.name: s['st_size'] for s in self.elf.get_section_by_name('.symtab').iter_symbols() if s.name}
        self.types = {}
        dwarf = self.elf.get_dwarf_info()
        self.expr = DWARFExprParser(dwarf.structs)
        for cu in dwarf.iter_CUs():
            for die in cu.iter_DIEs():
                name = die.attributes.get('DW_AT_name')
                if name and die.tag in ('DW_TAG_typedef', 'DW_TAG_structure_type'):
                    self.types.setdefault(name.value.decode(), die)
        self.uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        self.uc.mem_map(0x08000000, 0x40000)
        self.uc.mem_map(0x20000000, 0x10000)
        if not factory:
            # WDT 保留真实寄存器读写；同步标志为就绪，不模拟 LICK 倒计数或复位。
            self.uc.mem_map(0x40003000, 0x1000)
            # CRM 复位标志写清位由硬件自清，保留实际固件读写路径。
            self.uc.mem_map(0x40023000, 0x1000)
            self.crm_reset_pending = False
            self.uc.hook_add(UC_HOOK_MEM_WRITE, self.crm_reset_write, begin=0x40023874, end=0x40023877)
        for section in self.elf.iter_sections():
            if section['sh_flags'] & 2 and section['sh_type'] != 'SHT_NOBITS':
                self.uc.mem_write(section['sh_addr'], section.data())
        self.uc.reg_write(UC_ARM_REG_C1_C0_2, 0x00F00000)
        self.uc.reg_write(UC_ARM_REG_FPEXC, 0x40000000)
        self.uc.mem_write(self.stop, b'\x00\xbe')
        self.hooks = {}
        self.save_ok = 1
        self.saves = []
        self.sent = []
        self.fram = bytearray(8192)
        self.stub('FM24CLxxSaveDataWrite', self.save)
        self.stub('NoBackupSaveDataWrite', self.save)
        self.stub('FM24CLxxSaveDataRead', self.load)
        self.stub('NoBackupSaveDataRead', self.load)
        self.stub('drv_sd8826_set_time', lambda: 1)
        self.stub('bsp_buzzer_off', lambda: 0)
        if not factory:
            # 普通协议回归替代 LED GPIO；运行态场景单独捕获这三个输出接口。
            self.stub('bsp_led_on', lambda: 0)
            self.stub('bsp_led_off', lambda: 0)
            self.stub('bsp_led_toggle', lambda: 0)
            # 非编址场景将板级输出作为硬件边界；编址专项另行观察实际 GPIO 调用。
            self.stub('bsp_auto_address_set', lambda: 0)
        self.stub('MODS_SendWithCRC', self.send)
        self.stub('app_modbus_master_set_do_state', lambda: 0)
        self.uc.hook_add(UC_HOOK_CODE, self.dispatch)
        self.call('SysPara_Restore')
        self.call('Modbus_RegMap')
        self.call('App_AlarmModule_Init', self.addr('g_alarm'))
        self.write(self.addr('pCom'), '<I', self.addr('g_tCom'))
        if not factory:
            # 函数级夹具不执行 scatterload，显式还原当前帧视图的 RW 初值。
            if 's_mods_rx_view' in self.symbols:
                self.write(self.addr('s_mods_rx_view'), '<I', self.member('g_tCom', 'COM_T', 'RxBuf'))
        self.initial_ram = bytes(self.uc.mem_read(0x20000000, 0x10000))

    def reset(self):
        self.uc.mem_write(0x20000000, self.initial_ram)
        self.save_ok = 1
        self.sent.clear()
        self.saves.clear()
        self.fram[:] = bytes(len(self.fram))

    def addr(self, name):
        return self.symbols[name]

    def base_type(self, die):
        while die.tag in ('DW_TAG_typedef', 'DW_TAG_const_type', 'DW_TAG_volatile_type'):
            die = die.get_DIE_from_attribute('DW_AT_type')
        return die

    def field(self, name, field):
        die = self.base_type(self.types[name])
        offset = 0
        for part in field.split('.'):
            child = next(c for c in die.iter_children() if c.tag == 'DW_TAG_member' and c.attributes['DW_AT_name'].value.decode() == part)
            attr = child.attributes['DW_AT_data_member_location']
            if isinstance(attr.value, list):
                offset += self.expr.parse_expr(attr.value)[0].args[0]
            else:
                offset += attr.value
            die = self.base_type(child.get_DIE_from_attribute('DW_AT_type'))
        return offset

    def type_size(self, name):
        return self.base_type(self.types[name]).attributes['DW_AT_byte_size'].value

    def member(self, symbol, typename, field):
        return self.addr(symbol) + self.field(typename, field)

    def write(self, address, fmt, *values):
        self.uc.mem_write(address, struct.pack(fmt, *values))

    def read(self, address, fmt):
        return struct.unpack(fmt, self.uc.mem_read(address, struct.calcsize(fmt)))

    def param(self, field, value=None, fmt='<H'):
        address = self.member('SysPara', 'SysPara_typdef', field)
        if value is not None:
            self.write(address, fmt, value)
        return self.read(address, fmt)[0]

    def stub(self, name, function):
        if name not in self.symbols:
            raise ValueError(f"缺少外设替代符号 {name}")
        self.hooks[self.addr(name) & ~1] = function

    def crm_reset_write(self, uc, access, address, size, value, user_data):
        if value & 0x01000000:
            self.crm_reset_pending = True

    def dispatch(self, uc, address, size, data):
        if self.crm_reset_pending:
            flags = struct.unpack('<I', uc.mem_read(0x40023874, 4))[0]
            uc.mem_write(0x40023874, struct.pack('<I', flags & 0x02FFFFFF))
            self.crm_reset_pending = False
        if address == self.stop:
            uc.emu_stop()
        elif address in self.hooks:
            result = self.hooks[address]()
            uc.reg_write(UC_ARM_REG_R0, result)
            uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR))

    def args(self):
        return [self.uc.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3)]

    def save(self):
        address, buffer, size, _ = self.args()
        self.saves.append((address, size, self.save_ok))
        if self.save_ok:
            assert address + size <= len(self.fram)
            self.fram[address:address + size] = self.uc.mem_read(buffer, size)
        return self.save_ok

    def load(self):
        address, buffer, size, _ = self.args()
        self.uc.mem_write(buffer, bytes(self.fram[address:address + size]))
        return 0

    def send(self):
        buffer, size, _, _ = self.args()
        self.sent.append(bytes(self.uc.mem_read(buffer, size)))
        return 0

    def call(self, name, *args):
        for register, value in zip((UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3), args):
            self.uc.reg_write(register, value)
        self.uc.reg_write(UC_ARM_REG_SP, 0x2000C000)
        self.uc.reg_write(UC_ARM_REG_LR, self.stop | 1)
        try:
            self.uc.emu_start(self.addr(name) | 1, self.stop, count=4000000)
        except UcError as error:
            raise RuntimeError(f'{name}: {error}, pc={self.uc.reg_read(UC_ARM_REG_PC):08x}') from error
        assert self.uc.reg_read(UC_ARM_REG_PC) == self.stop, f'{name}: instruction budget exhausted'
        return self.uc.reg_read(UC_ARM_REG_R0)

    def tick(self, value):
        self.write(self.addr('s_tick_ms'), '<I', value & 0xFFFFFFFF)

    def register(self, address):
        return self.call('modbus_regmap_read_value', address)

    def request(self, function, address, values):
        if function == 6:
            payload = struct.pack('>BBHH', 1, function, address, values[0]) + b'\0\0'
        elif function == 16:
            payload = struct.pack('>BBHHB', 1, function, address, len(values), len(values)*2)
            payload += struct.pack('>' + 'H'*len(values), *values) + b'\0\0'
        else:
            payload = struct.pack('>BBHH', 1, function, address, values[0]) + b'\0\0'
        self.uc.mem_write(self.member('g_tCom', 'COM_T', 'RxBuf'), payload)
        self.write(self.member('g_tCom', 'COM_T', 'RxCount'), '<H', len(payload))
        self.call({6: 'MODS_06H', 16: 'MODS_10H', 3: 'MODS_03H'}[function])
        return self.read(self.member('g_tCom', 'COM_T', 'RspCode'), '<B')[0]

    def runtime(self, loop, field, fmt='<f'):
        address = self.addr('s_Runtime') + loop*self.type_size('Meter_StatsLoopRuntime_t')
        return self.read(address + self.field('Meter_StatsLoopRuntime_t', field), fmt)

    def alarm(self, field, fmt='<H'):
        return self.read(self.member('g_alarm', 'App_AlarmModule_t', field), fmt)[0]


def test_energy_time(f):
    f.call('Meter_Stats_Init')
    f.write(f.scratch, '<3f', 36, 0, 0)
    f.write(f.scratch+16, '<3f', 0, 0, 0)
    for time_ms in (0, 250, 500, 1000):
        f.tick(time_ms)
        f.call('Meter_Stats_AccumulateEnergy', 0, f.scratch, f.scratch+16, f.scratch)
    assert f.runtime(0, 'energy_p_phase', '<3Q')[0] == 1
    # A stale gap is not backfilled from the next valid sample.
    f.tick(11000)
    f.call('Meter_Stats_AccumulateEnergy', 0, f.scratch, f.scratch+16, f.scratch)
    assert f.runtime(0, 'energy_p_phase', '<3Q')[0] == 1
    f.call('Meter_Stats_InputInvalid', 0)
    f.tick(12000)
    f.call('Meter_Stats_AccumulateEnergy', 0, f.scratch, f.scratch+16, f.scratch)
    assert f.runtime(0, 'energy_p_phase', '<3Q')[0] == 1
    f.tick(13000)
    f.call('Meter_Stats_AccumulateEnergy', 0, f.scratch, f.scratch+16, f.scratch)
    assert f.runtime(0, 'energy_p_phase', '<3Q')[0] == 2
