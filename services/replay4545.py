"""4545 PDU 测温 T101 的同链 ARM 指令回放。串口、FRAM、Flash 均在内存中模拟。"""

from binascii import crc_hqx
from collections import deque
from pathlib import Path
from struct import pack, unpack
from traceback import extract_tb

import unicorn as u
import unicorn.arm_const as a
from elftools.elf.elffile import ELFFile

FLASH, REQUEST, FAILURE, APP, LIMIT = 0x08000000, 0x08003000, 0x08003800, 0x08004000, 0x08040000
RAM, RAMEND, SCRATCH = 0x20000000, 0x2000c000, 0x20008000
VTOR, CRM, STOP = 0xe000ed08, 0x40023800, 0x10000000
REGS = [a.UC_ARM_REG_R0, a.UC_ARM_REG_R1, a.UC_ARM_REG_R2, a.UC_ARM_REG_R3]


def word(value):
    return pack('<I', value)


def modbus_crc(data):
    crc = 0xffff
    for n in data:
        crc ^= n
        for _ in range(8):
            crc = (crc >> 1) ^ ((crc & 1) * 0xa001)
    return crc


def frame(data):
    return data + pack('<H', modbus_crc(data))


class Image:
    def __init__(self, root, role, chain, path):
        self.chain = chain
        self.base, self.limit = (APP, LIMIT) if role == 'app' else (FLASH, REQUEST)
        path = path.resolve(strict=True)
        binfile = path.with_suffix('.bin').resolve(strict=True)
        if not path.is_relative_to(root) or not binfile.is_relative_to(root):
            raise ValueError(f'{role.upper()} 产物不在当前工程内')
        if path.suffix.lower() != ('.axf' if chain == 'AC5' else '.elf'):
            raise ValueError(f'{role.upper()} 的产物与 {chain} 不匹配')
        self.image = binfile.read_bytes()
        self.sp, self.reset = unpack('<II', self.image[:8])
        assert RAM < self.sp <= RAMEND and not self.sp % 8
        assert self.reset & 1 and self.base <= self.reset - 1 < self.base + len(self.image) <= self.limit
        self.vector = unpack('<120I', self.image[:480])
        assert all(x == 0 or (x & 1 and self.base <= x - 1 < self.base + len(self.image)) for x in self.vector[1:])
        with path.open('rb') as f:
            obj = ELFFile(f)
            assert obj.little_endian and obj['e_machine'] == 'EM_ARM', '需要 ARM 小端 ELF'
            self.syms = {s.name: (s['st_value'], s['st_size']) for s in obj.get_section_by_name('.symtab').iter_symbols() if s.name}
            assert self.reset == self.addr('Reset_Handler')
            chunks = []
            for seg in obj.iter_segments():
                if seg['p_type'] == 'PT_LOAD' and seg['p_filesz']:
                    idx = seg['p_paddr'] - self.base
                    assert idx >= 0 and self.image[idx:idx + seg['p_filesz']] == seg.data(), 'BIN 与 ELF 段内容不符'
                    chunks.append((idx, idx + seg['p_filesz']))
            assert min(x for x,y in chunks) == 0 and max(y for x,y in chunks) == len(self.image)
            self.data = [(s['sh_addr'], s.data()) for s in obj.iter_sections() if s['sh_flags'] & 2 and RAM <= s['sh_addr'] < RAMEND and s['sh_type'] == 'SHT_PROGBITS']
            self.bss = [(s['sh_addr'], s['sh_size']) for s in obj.iter_sections() if s['sh_flags'] & 2 and RAM <= s['sh_addr'] < RAMEND and s['sh_type'] == 'SHT_NOBITS' and s.name != '._user_heap_stack']
            assert self.data and self.bss
        if chain == 'AC5':
            self.stack_start, self.stack_bytes = self.syms['STACK']
            assert self.stack_start + self.stack_bytes == self.sp
            self.bss = [(addr, min(sz, self.stack_start - addr)) for addr,sz in self.bss]
        else:
            self.stack_bytes = self.addr('_Min_Stack_Size')
            self.stack_start = self.sp - self.stack_bytes

    def addr(self, name):
        return self.syms[name][0]


class CPU:
    def __init__(self, image):
        self.fw = image
        self.mu = u.Uc(u.UC_ARCH_ARM, u.UC_MODE_THUMB | u.UC_MODE_MCLASS)
        self.mu.ctl_set_cpu_model(a.UC_CPU_ARM_CORTEX_M4)
        self.r, self.w = self.mu.reg_read, self.mu.reg_write
        self.put = self.mu.mem_write
        self.mu.mem_map(FLASH, LIMIT - FLASH, u.UC_PROT_READ | u.UC_PROT_EXEC)
        self.mu.mem_map(RAM, RAMEND - RAM)
        self.mu.mem_map(0x40000000, 0x30000)
        self.mu.mem_map(0xe000e000, 0x2000)
        self.mu.mem_map(STOP, 4096)
        self.put(FLASH, b'\xff' * (LIMIT-FLASH))
        self.put(image.base, image.image)
        self.put(RAM, b'\xa5' * (RAMEND-RAM))
        self.put(CRM, word(2))  # 固定 HICK 稳定标志，不模拟真实时钟。
        self.w(a.UC_ARM_REG_MSP, image.sp)
        self.w(a.UC_ARM_REG_SP, image.sp)
        self.w(a.UC_ARM_REG_XPSR, 0x01000000)
        self.hooks = []
        self.calls = {}
        self.min_sp = image.sp
        self.stack_writes = []

    def read(self, address, n):
        return bytes(self.mu.mem_read(address, n))

    def uint(self, address):
        return unpack('<I', self.read(address, 4))[0]

    def obj(self, name):
        return self.read(*self.fw.syms[name])

    @property
    def sp(self):
        return self.r(a.UC_ARM_REG_SP)

    def hook(self, name, fn=None, watch=False):
        addr = self.fw.addr(name) & ~1
        def callback(mu, pc, length, data):
            self.calls[name] = self.calls.get(name, 0) + 1
            self.min_sp = min(self.min_sp, self.sp)
            if watch:
                return
            if fn:
                ret = fn(*[self.r(reg) for reg in REGS])
                if ret is not None:
                    self.w(REGS[0], ret)
            self.w(a.UC_ARM_REG_PC, self.r(a.UC_ARM_REG_LR))
        self.hooks.append(self.mu.hook_add(u.UC_HOOK_CODE, callback, begin=addr, end=addr))

    def track_stack(self):
        def on_write(mu, kind, addr, size, value, user):
            sp = self.sp
            self.min_sp = min(self.min_sp, sp)
            if sp <= addr < self.fw.stack_start and len(self.stack_writes) < 10:
                self.stack_writes.append([hex(addr), size, hex(self.r(a.UC_ARM_REG_PC)), hex(sp)])
        self.hooks.append(self.mu.hook_add(u.UC_HOOK_MEM_WRITE, on_write, begin=RAM, end=self.fw.sp-1))

    def run(self, start, end, budget=1000000):
        self.mu.emu_start(start | 1, end & ~1, count=budget)
        assert self.r(a.UC_ARM_REG_PC) == end & ~1, (hex(self.r(a.UC_ARM_REG_PC)), hex(end), 'instruction limit')

    def call(self, name, *args, budget=1000000, end=STOP):
        sp0 = self.sp
        for i,n in enumerate(args):
            self.w(REGS[i], n)
        self.w(a.UC_ARM_REG_LR, STOP | 1)
        self.run(self.fw.addr(name), end, budget)
        if end == STOP:
            assert self.sp == sp0
        return self.r(REGS[0])

    def boot(self):
        fw = self.fw
        marker = '__scatterload' if fw.chain == 'AC5' else '__libc_init_array'
        self.hook('SystemInit', watch=True)
        self.hook(marker, watch=True)
        self.run(fw.reset, fw.addr('main'))
        assert self.calls['SystemInit'] == self.calls[marker] == 1
        assert self.sp == fw.sp and self.uint(VTOR) == FLASH
        for address, expected in fw.data:
            assert self.read(address, len(expected)) == expected, ('data', hex(address))
        for address, size in fw.bss:
            actual = self.read(address, size)
            assert not any(actual), ('bss', [(hex(address+i),b) for i,b in enumerate(actual) if b][:12])
        return dict(reached='main', runtime=marker, data='match', bss='zero', vtor_before_main=hex(self.uint(VTOR)))


def exercise_app(image, cases):
    cpu = CPU(image)
    startup = cpu.boot()
    # 执行 main 初段，保留真实向量表重定位函数。
    for name in ('usart_reset', 'system_clock_config'):
        cpu.hook(name)
    cpu.hook('nvic_vector_table_set', watch=True)
    cpu.run(image.addr('main'), image.addr('periph_clock_config'))
    assert cpu.uint(VTOR) == APP and cpu.calls['nvic_vector_table_set'] == 1
    startup['vtor_main'] = hex(cpu.uint(VTOR))
    # 重新复位使函数调用从正常栈顶开始。
    cpu = CPU(image)
    cpu.boot()
    assert image.syms['SysData'][1] == 40 and image.syms['SoftData'][1] == 8
    assert image.syms['eu_TransData'][1] == 524
    fram = bytearray(b'\xff' * 120)
    writes = []
    faults = []
    def fram_read(offset, dst, count, _):
        assert offset in (0, 40, 80) and count == 40
        cpu.put(dst, bytes(fram[offset:offset + count]))
    def fram_write(offset, src, count, _):
        assert offset in (0, 40, 80) and count == 40
        writes.append(offset)
        if faults and faults[0] == offset:
            faults.pop(0)
            return
        fram[offset:offset+count] = cpu.read(src, count)
    cpu.hook('FM24CLxx_ReadByte', fram_read)
    cpu.hook('FM24CLxx_WriteByte', fram_write)
    cpu.hook('wdt_counter_reload')
    for sample in [b'123456789', b'\x01\x03\x00\x00\x00\x0a', bytes(range(256))]:
        cpu.put(SCRATCH, sample)
        assert cpu.call('CalCrc16', SCRATCH, len(sample)) == modbus_crc(sample)
    assert modbus_crc(b'123456789') == 0x4b37
    cpu.call('SoftData_Init')
    soft = unpack('<4H', cpu.obj('SoftData'))
    assert soft == (4545, 0x8065, 0, 0), soft
    cases.append(check('APP 启动与版本', '复位、重定位、CRC 和 SoftData_Init',
                       'VTOR 0x8004000 · 4545 / 0x8065 / 0 / 0',
                       f"VTOR {startup['vtor_main']} · {soft[0]} / {soft[1]:#x} / {soft[2]} / {soft[3]}"))

    def config(host=6,down=3,first=0,second=0,addr=230,mark=0x6091):
        return frame(pack('<11H',addr,host,down,down,down,first,second,20,3,mark,0x101)+bytes(16))
    def verify_config(want):
        assert cpu.obj('SysData') == want, cpu.obj('SysData').hex()
        assert bytes(fram) == want*3, bytes(fram).hex()
        assert modbus_crc(want) == 0
    cpu.call('SysData_Init')
    verify_config(config())
    assert writes == [0,40,80]
    def req(name, request, expected, ret=0, channel=0, damage=False):
        src = frame(bytes.fromhex(request))
        if damage:
            src = src[:-1] + bytes([src[-1] ^ 1])
        want = frame(bytes.fromhex(expected)) if expected else b''
        base = image.addr('eu_TransData')
        cpu.put(base, b'\x00' * 258)
        cpu.put(SCRATCH, src)
        rc = cpu.call('eu_TransRecPro', channel, SCRATCH, len(src))
        n = unpack('<H', cpu.read(base+256,2))[0]
        assert n <= 256, (name, n, rc)
        response = cpu.read(base, n)
        cases.append(check('Modbus · ' + name, f"通道 {channel} · {src.hex(' ').upper()}",
                           f"{want.hex(' ').upper() or '无应答'} · 返回 {ret}",
                           f"{response.hex(' ').upper() or '无应答'} · 返回 {rc}"))

    req('默认参数', 'e60300000003','e6030600e600000000')
    req('波特率', 'e60400070002', 'e6040400060003')
    req('软件版本', 'e611fedcba9876543210', 'e6110a11c10000806500000000')
    req('软件信息读写','fd1107111104abcd1234','fd110a11c100008065abcd1234')
    req('无效信息','e6110000000000000000','e69103')
    req('错误通道','e60300000003','',ret=1,channel=1)
    req('短帧','e6','',ret=2)
    req('错误 CRC','e60300000003','',ret=3,damage=True)
    req('其他站号','e50300000003','',ret=4)
    req('非法功能码','e61200000001','e69201')
    req('非法寄存器','e60300030001','e68302')
    req('读取数量为零','e60300000000','e68303')
    req('读取数量超限','e6030000007e','e68303')
    req('非法波特率','e60600080008','e68603')
    req('非法站号','e60600000000','e68603')
    req('非法多写','e610000100020400010033','e69003')
    verify_config(config())
    assert writes == [0,40,80]
    req('写波特率', 'e60600080007', 'e60600080007')
    verify_config(config(down=7))
    req('写通道参数', 'e610000100020400010032', 'e61000010002')
    changed = config(down=7,first=1,second=50)
    verify_config(changed)
    req('回读参数','e60300000003','e6030600e600010032')
    writes.clear()
    faults += [40]*10
    req('校验重试耗尽','e60600070001','e68604')
    assert writes == [0]+[40]*10+[0,40,80] and not faults, writes
    assert cpu.obj('UartReinitPending') == b'\0'
    verify_config(changed)
    for n in (1,2):
        fram[:40*n] = b'\xff'*(40*n)
        writes.clear()
        cpu.put(image.addr('SysData'), bytes(40))
        cpu.call('SysData_Init')
        verify_config(changed)
        assert writes == [0,40][:n]
    fram[:] = config(mark=0x6090)*3
    cpu.call('SysData_Init')
    verify_config(config())
    cases.append(check('FRAM 持久化与恢复', '空白、写入失败、损坏副本、标识异常',
                       '三份配置一致，失败回滚，损坏恢复，标识异常恢复默认',
                       f"各项一致 · 读取 {cpu.calls['FM24CLxx_ReadByte']} 次，写入 {cpu.calls['FM24CLxx_WriteByte']} 次",
                       ok=True))


class Board:
    def __init__(self, cpu, fault=None):
        self.cpu = cpu
        self.lines, self.tx, self.erase_ops, self.words = [], bytearray(), [], []
        self.locked = True
        self.fault = fault
        self.rx = deque()
        self.armed = False
        self.failed = False
        for name in ('usart_reset','system_clock_config','periph_clock_config','timebase_init','wdt_init','wdt_counter_reload','RS485_1_init'):
            cpu.hook(name)
        cpu.hook('Serial_PutString', self.line)
        cpu.hook('flash_unlock', self.unlock)
        cpu.hook('flash_lock', self.lock)
        cpu.hook('flash_sector_erase', self.erase)
        cpu.hook('flash_word_program', self.program)
        cpu.hook('SerialKeyPressed', self.read_key)
        cpu.hook('SerialPutChar', self.write_char)
        # 仅记录这些入口，执行固件的真实指令。
        for name in ('nvic_vector_table_set', 'ExecuteUserProgram', 'Main_Menu', 'Ymodem_Receive', 'SerialDownload'):
            cpu.hook(name, watch=True)

    def line(self, addr, *_):
        src = self.cpu.read(addr, 150).partition(b'\0')[0]
        if b'[UPGRADE:' in src:
            self.lines.append(src.decode('ascii').strip())

    def unlock(self, *_):
        self.locked = False

    def lock(self, *_):
        self.locked = True

    def erase(self, addr, *_):
        assert not self.locked and addr % 2048 == 0
        assert addr == FAILURE or APP <= addr <= LIMIT-2048, hex(addr)
        self.erase_ops.append(addr)
        if addr >= APP and self.fault == 'erase':
            self.failed = True
            return 2
        self.cpu.put(addr,b'\xff'*2048)
        return 3

    def program(self, addr, val, *_):
        assert not self.locked and addr % 4 == 0
        assert addr in (REQUEST, FAILURE) or APP <= addr <= LIMIT-4, hex(addr)
        old = self.cpu.uint(addr)
        assert old & val == val
        self.words.append((addr,val))
        if addr >= APP and self.fault == 'write':
            self.failed = True
            return 2
        if addr >= APP and self.fault == 'verify':
            self.failed = True
            val &= val - 1
        self.cpu.put(addr, word(val))
        return 3

    def write_char(self, value, *_):
        self.tx.append(value)
        self.armed = True

    def read_key(self, dst, *_):
        if self.armed and self.rx:
            self.cpu.put(dst, bytes([self.rx.popleft()]))
            return 1
        # 缺少后续数据时直接模拟 SysTick 超时。
        if self.armed:
            assert self.fault == 'timeout' or self.tx.endswith(b'\x18\x18') or self.lines, self.tx.hex()
        return 0


def validate_iap(image):
    cpu = CPU(image)
    startup = cpu.boot()
    for data in [b'123456789', bytes(range(256)), bytes(1024)]:
        cpu.put(SCRATCH, data)
        assert cpu.call('Cal_CRC16',SCRATCH,len(data)) == crc_hqx(data,0)
    assert crc_hqx(b'123456789',0) == 0x31c3
    # 按 4545 原有行为检查。固件接受四字节对齐和 SRAM 起始地址，后者无法继续压栈。
    cases = [
        ('unaligned', RAMEND-2, APP+0x201, 0),
        ('below_sram', RAM-4, APP+0x201, 0),
        ('above_sram', RAMEND+4, APP+0x201, 0),
        ('sram_top', RAMEND, APP+0x201, 1),
        ('sram_base', RAM, APP+0x201, 1),
        ('four_byte_aligned', RAMEND-4, APP+0x201, 1),
        ('reset_thumb_clear', RAMEND, APP+0x200, 0),
        ('reset_below_app', RAMEND, APP-1, 0),
        ('reset_last_halfword', RAMEND, LIMIT-1, 1),
        ('reset_after_flash', RAMEND, LIMIT+1, 0),
        ('erased', 0xffffffff, 0xffffffff, 0)]
    bounds = []
    for name, sp, reset, want in cases:
        cpu.put(APP, pack('<II', sp, reset))
        result = cpu.call('ApplicationIsValid')
        assert result == want, (name,result)
        bounds.append(dict(name=name, msp=hex(sp), reset=hex(reset), accepted=bool(result)))
    return dict(startup=startup, vectors=bounds)


def dispatch(iap, app, method):
    cpu = CPU(iap)
    cpu.boot()
    board = Board(cpu)
    cpu.put(APP, app.image)
    cpu.put(0xe000e010, pack('<III',7,0xffffff,0x123456))
    if method == 'erased':
        cpu.put(APP, b'\xff'*8)
    if method in ('request','both'):
        cpu.put(REQUEST, pack('<II',0x11111111,6))
    if method in ('failure','both'):
        cpu.put(FAILURE, word(0x11111111))
    menu = method != 'jump'
    cpu.run(iap.addr('main'), iap.addr('Main_Menu') if menu else app.reset)
    result = dict(path=method, request=hex(cpu.uint(REQUEST)), failure=hex(cpu.uint(FAILURE)), vtor=hex(cpu.uint(VTOR)))
    assert board.locked and not board.erase_ops
    if menu:
        assert cpu.uint(VTOR) == FLASH
        if method == 'request':
            assert board.words == [(REQUEST,0)] and cpu.uint(REQUEST+4)==6 and cpu.uint(REQUEST)==0
        else:
            assert not board.words
        if method in ('failure','both'):
            assert cpu.uint(FAILURE) == 0x11111111 and cpu.calls.get('ExecuteUserProgram', 0) == 0
        if method == 'both':
            assert cpu.uint(REQUEST) == 0x11111111 and cpu.uint(REQUEST+4) == 6
        result['stop'] = 'menu'
    else:
        assert cpu.calls['ExecuteUserProgram'] == 1 and cpu.uint(VTOR)==APP
        assert cpu.sp == app.sp and cpu.r(a.UC_ARM_REG_MSP)==app.sp
        assert cpu.r(a.UC_ARM_REG_PRIMASK)==1 and not any(cpu.read(0xe000e010,12))
        result.update(msp=hex(cpu.sp), reached=hex(app.reset), primask=1, systick='stopped')
        cpu.run(app.reset, app.addr('main'))
        assert cpu.sp == app.sp
        for addr, data in app.data:
            assert cpu.read(addr,len(data)) == data
        for addr, n in app.bss:
            assert not any(cpu.read(addr,n))
        result['stop'] = 'app_main'
    return result


def packet(number, body, size=128):
    assert len(body) <= size and size in (128,1024)
    payload = body.ljust(size, b'\0' if size==128 else b'\x1a')
    return bytes([1 if size==128 else 2, number, number^0xff]) + payload + pack('>H',crc_hqx(payload,0))


def download(iap, app, mode):
    cpu = CPU(iap)
    cpu.boot()
    board = Board(cpu, mode)
    cpu.put(REQUEST, pack('<II',0x11111111,6))
    cpu.track_stack()
    # 通过存储的请求触发升级，在文件名未使用的尾部放置哨兵，检测栈越界。
    fn, n = iap.syms['file_name']
    assert n == 256
    cpu.put(fn,b'\xa5'*n)
    cpu.run(iap.addr('main'), iap.addr('GetKey'))
    assert cpu.uint(REQUEST)==0 and cpu.uint(REQUEST+4)==6 and board.words == [(REQUEST,0)]
    assert cpu.calls['Main_Menu'] == 1
    # 模拟按键 1，从菜单原调用点继续执行。
    cpu.w(REGS[0],0x31)
    data = app.image if mode == 'full' else app.image[:37]
    length = LIMIT - APP + 1 if mode=='oversize' else len(data)
    header = packet(0,b'4545.bin\0'+str(length).encode('ascii')+b'\0')
    blocks = b''.join(packet(n+1,data[p:p+1024],1024) for n,p in enumerate(range(0,len(data),1024)))
    incoming = header + blocks + b'\x04' + packet(0,b'')
    expected = DOWNLOADS[mode][1]
    good = mode == 'full'
    if mode=='cancel':
        incoming = b'\x18'
    elif mode in ('oversize','erase','timeout'):
        incoming = header
    elif mode in ('write','verify'):
        incoming = header + blocks
    elif mode=='crc':
        incoming = header + (blocks[:-1]+bytes([blocks[-1]^1]))*5
    elif mode=='incomplete':
        incoming = header+b'\x04'
    board.rx.extend(incoming)
    cpu.run(cpu.r(a.UC_ARM_REG_LR), app.reset if good else iap.addr('GetKey'), budget=25000000)
    assert board.lines == [expected] and not board.rx, (board.lines, expected, len(board.rx), board.tx.hex())
    assert cpu.calls['SerialDownload']==1 and cpu.calls['Ymodem_Receive']==1 and board.locked
    assert board.words[:2] == [(REQUEST,0),(FAILURE,0x11111111)]
    assert board.erase_ops[0] == FAILURE
    assert cpu.uint(REQUEST+4)==6 and cpu.uint(REQUEST)==0
    assert cpu.uint(FAILURE)==(0 if good else 0x11111111)
    assert (mode in ['write','erase','verify']) == board.failed
    if good:
        assert board.words[-1] == (FAILURE,0) and board.erase_ops[-1]==FAILURE
        assert cpu.uint(VTOR)==APP and cpu.sp==app.sp
        expected_tx = b'\x43\x06\x43' + b'\x06'*((len(data)+1023)//1024) + b'\x06\x43\x06'
        assert bytes(board.tx) == expected_tx
        padded = data.ljust((len(data)+3)//4*4,b'\xff')
        assert cpu.read(APP,len(padded))==padded
        assert board.words[2:-1] == [(APP+i,unpack('<I', padded[i:i+4])[0]) for i in range(0,len(padded),4)]
        assert board.erase_ops[1:-1]==list(range(APP,APP+len(data),2048))
    else:
        assert board.tx.endswith(b'\x18\x18') and cpu.calls.get('ExecuteUserProgram',0)==0
        if mode in ('cancel','oversize'):
            assert len(board.erase_ops)==1 and len(board.words)==2
        if mode=='crc' or mode=='timeout' or mode=='incomplete':
            assert len(board.words)==2
        if mode == 'crc':
            assert board.tx.count(b'\x15')==4
    fname = cpu.obj('file_name')
    changed_tail = [i for i in range(128,256) if fname[i]!=0xa5]
    stack = dict(min_observed_sp=hex(cpu.min_sp), observed_use=iap.sp-cpu.min_sp,
                 beyond_reserved=max(0,iap.stack_start-cpu.min_sp), writes_below_reservation=cpu.stack_writes,
                 file_name_tail_changed=len(changed_tail))
    return board.lines[0], stack


BOOT = {
    'jump': '正常启动', 'request': '升级请求', 'failure': '失败标记',
    'both': '升级请求与失败标记并存', 'erased': 'APP 向量已擦除',
}
DOWNLOADS = {
    'full': ('完整下载', '[UPGRADE:OK]'),
    'cancel': ('取消', '[UPGRADE:CANCEL]'),
    'oversize': ('超长', '[UPGRADE:FAIL:SIZE]'),
    'crc': ('错误 CRC', '[UPGRADE:FAIL:CRC]'),
    'timeout': ('接收超时', '[UPGRADE:FAIL:TIMEOUT]'),
    'erase': ('擦除失败', '[UPGRADE:FAIL:ERASE]'),
    'write': ('写入失败', '[UPGRADE:FAIL:WRITE]'),
    'verify': ('校验不符', '[UPGRADE:FAIL:VERIFY]'),
    'incomplete': ('数据不完整', '[UPGRADE:FAIL:VERIFY]'),
}


def check(name, stimulus, expected, actual, ok=None):
    return dict(name=name, input=stimulus, expected=expected, actual=actual,
                ok=expected == actual if ok is None else ok)


def failure(error):
    # 无自定义消息的断言仍显示失败条件，区分同一场景中的多个检查点。
    frame = extract_tb(error.__traceback__)[-1]
    return f'{frame.name} · {frame.line} · {error}'[:500].rstrip(' ·')


def run(root: Path, app: Path, iap: Path, chain: str, *, cases=None) -> list[dict]:
    if not __debug__:
        raise RuntimeError('4545 回归需要启用 Python 断言')
    if chain != 'AC5':
        raise ValueError('4545 仅支持 Keil AC5 同链回归')
    root = root.resolve(strict=True)
    try:
        application = Image(root, 'app', chain, app)
        bootloader = Image(root, 'iap', chain, iap)
    except Exception as error:
        raise ValueError(f'4545 镜像、向量或符号表无法核验，{failure(error)}') from error
    if cases is None:
        cases = []
    # APP 会话内保留 FRAM 状态，初始化中断后不补造后续结果。
    try:
        exercise_app(application, cases)
    except (AssertionError, u.UcError) as error:
        name = 'APP 启动与版本' if not cases else 'FRAM 与报文状态检查'
        cases.append(check(name, 'APP 固件', '状态校验完成', failure(error), ok=False))
    try:
        result = validate_iap(bootloader)
        count = len(result['vectors'])
        cases.append(check('IAP 启动与向量', '复位、CRC 和 ApplicationIsValid',
                           '到达 main · 11 组向量符合预期',
                           f"到达 {result['startup']['reached']} · {count} 组向量符合预期"))
    except (AssertionError, u.UcError) as error:
        cases.append(check('IAP 启动与向量', 'IAP 固件', '启动、CRC 与向量校验完成', failure(error), ok=False))

    # 各启动和升级场景均从独立的模拟系统复位，不受其他用例失败影响。
    for method, label in BOOT.items():
        expected = 'APP main' if method == 'jump' else 'IAP 菜单'
        try:
            stop = dispatch(bootloader, application, method)['stop']
            actual = {'app_main': 'APP main', 'menu': 'IAP 菜单'}[stop]
        except (AssertionError, u.UcError) as error:
            actual = failure(error)
        cases.append(check('启动 · ' + label, method, expected, actual))

    stacks = []
    for mode, (label, expected) in DOWNLOADS.items():
        try:
            actual, stack = download(bootloader, application, mode)
            stacks.append(stack)
        except (AssertionError, u.UcError) as error:
            actual = failure(error)
        cases.append(check('升级 · ' + label, mode, expected, actual))
    if len(stacks) == len(DOWNLOADS):
        highest = max(x['observed_use'] for x in stacks)
        spill = max(x['beyond_reserved'] for x in stacks)
        tail = max(x['file_name_tail_changed'] for x in stacks)
        violation = any(x['writes_below_reservation'] for x in stacks)
        cases.append(check('IAP 栈边界', '9 类升级流程',
                           '预留 2048 B，无越界写入，文件名尾部未变',
                           f'预留 {bootloader.stack_bytes} B，观测峰值 {highest} B，超界 {spill} B，'
                           f'越界写入 {"有" if violation else "无"}，文件名尾部变化 {tail} B',
                           ok=bootloader.stack_bytes == 2048 and not (spill or tail or violation)))
    return cases
