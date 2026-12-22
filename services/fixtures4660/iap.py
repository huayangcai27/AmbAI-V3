"""沿用 P10 verify_10_9_iap 的 11 项函数及执行顺序。"""
from io import BytesIO
import struct
import binascii
from collections import deque
from elftools.elf.elffile import ELFFile
from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE, UC_HOOK_MEM_WRITE
from unicorn.arm_const import *
from .firmware import Firmware


class Iap(Firmware):
    def __init__(self, axf):
        self.stream = BytesIO(axf)
        self.elf = ELFFile(self.stream)
        self.symbols = {s.name: s['st_value'] for s in self.elf.get_section_by_name('.symtab').iter_symbols() if s.name}
        self.uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        self.uc.mem_map(0x08000000, 0x40000)
        self.uc.mem_map(0x20000000, 0x10000)
        # WDT 保留真实寄存器读写；同步标志为就绪，不模拟 LICK 倒计数或复位。
        self.uc.mem_map(0x40003000, 0x1000)
        # IAP 读取 CRM 复位标志，标志保留给随后运行的 APP。
        self.uc.mem_map(0x40023000, 0x1000)
        for sec in self.elf.iter_sections():
            if sec['sh_flags'] & 2 and sec['sh_type'] != 'SHT_NOBITS':
                self.uc.mem_write(sec['sh_addr'], sec.data())
        self.uc.reg_write(UC_ARM_REG_C1_C0_2, 0x00F00000)
        self.uc.reg_write(UC_ARM_REG_FPEXC, 0x40000000)
        self.uc.mem_write(self.stop, b'\x00\xbe')
        self.hooks = {}
        self.stub('iap_now_ms', self.now)
        self.stub('iap_get_byte', self.get_byte)
        self.stub('iap_send_byte', self.put_byte)
        self.stub('iap_rx_clear', lambda: 0)
        self.stub('iap_fram_read', self.fram_read)
        self.stub('iap_fram_write', self.fram_write)
        self.stub('flash_unlock', lambda: 0)
        self.stub('flash_lock', lambda: 0)
        self.stub('flash_sector_erase', self.erase)
        self.stub('flash_word_program', self.program)
        self.stub('iap_jump_app', self.jump)
        self.uc.hook_add(UC_HOOK_CODE, self.dispatch)
        self.initial_ram = bytes(self.uc.mem_read(0x20000000, 0x10000))
        self.reset()

    def reset(self):
        self.uc.mem_write(0x20000000, self.initial_ram)
        self.uc.mem_write(0x08008000, b'\xff'*0x38000)
        self.fram = bytearray(b'\xff'*8192)
        self.read_ok = True
        self.write_ok = True
        self.fail_commit = False
        self.flash_fail = False
        self.corrupt_word = False
        self.rx = deque()
        self.tx = bytearray()
        self.time = 0
        self.erases = []
        self.writes = []
        self.jumps = 0

    def now(self):
        self.time += 1
        return self.time & 0xffffffff

    def get_byte(self):
        dest, timeout, _, _ = self.args()
        if self.rx and self.rx[0][0] <= self.time + timeout:
            when, value = self.rx.popleft()
            self.time = max(self.time, when)
            self.uc.mem_write(dest, bytes([value]))
            return 1
        self.time += timeout
        return 0

    def put_byte(self):
        self.tx.append(self.args()[0] & 255)
        return 0

    def feed(self, data, start=0, spacing=0):
        self.rx.extend((start + spacing*i, b) for i, b in enumerate(data))

    def fram_read(self):
        address, dest, size, _ = self.args()
        if not self.read_ok:
            return 0
        assert address + size <= 8192
        self.uc.mem_write(dest, bytes(self.fram[address:address+size]))
        return 1

    def fram_write(self):
        address, src, size, _ = self.args()
        assert (address, size) == (0x1ff0, 16)
        raw = bytes(self.uc.mem_read(src, size))
        if not self.write_ok or (self.fail_commit and raw[3] == 0):
            return 0
        self.fram[address:address+size] = raw
        return 1

    def erase(self):
        address = self.args()[0]
        assert 0x08008000 <= address <= 0x0803f800 and address % 2048 == 0
        assert self.fram[0x1ff3] & 1, 'erase before durable pending flag'
        self.erases.append(address)
        if self.flash_fail:
            return 1
        self.uc.mem_write(address, b'\xff'*2048)
        return 3

    def program(self):
        address, value, _, _ = self.args()
        assert 0x08008000 <= address <= 0x0803fffc and address % 4 == 0
        self.writes.append(address)
        if self.flash_fail:
            return 1
        if self.corrupt_word:
            value ^= 1
        self.write(address, '<I', value)
        return 3

    def jump(self):
        self.jumps += 1
        return 0

    def ready(self):
        return self.call('iap_app_ready', self.scratch)

    def call(self, name, *args):
        for register, value in zip((UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3), args):
            self.uc.reg_write(register, value)
        self.uc.reg_write(UC_ARM_REG_SP, 0x2000C000)
        self.uc.reg_write(UC_ARM_REG_LR, self.stop | 1)
        self.uc.emu_start(self.addr(name) | 1, self.stop, count=180000000)
        assert self.uc.reg_read(UC_ARM_REG_PC) == self.stop, f'{name}: instruction budget exhausted'
        return self.uc.reg_read(UC_ARM_REG_R0)


def packet(number, data, length=128):
    assert len(data) <= length
    payload = data.ljust(length, b'\x1a')
    return bytes([1 if length == 128 else 2, number & 255, 255-(number & 255)]) + payload + struct.pack('>H', binascii.crc_hqx(payload, 0))


def image(size=259):
    data = bytearray((i % 251 for i in range(size)))
    data[:8] = struct.pack('<II', 0x20008000, 0x08008009)
    return bytes(data)


def transfer(data, block=1024):
    packets = [packet(0, b'app.bin\0'+str(len(data)).encode()+b'\0')]
    packets += [packet(i//block+1, data[i:i+block], block) for i in range(0, len(data), block)]
    return packets + [b'\x04', packet(0, b'\0')]


def test_boot(f):
    assert f.ready() == 0
    f.uc.mem_write(0x08008000, image())
    assert f.ready() == 1
    for stack, entry in ((0x2000c008, 0x08008009), (0x20008001, 0x08008009), (0x20008000, 0x08008008), (0x20008000, 0x08008001), (0x20008000, 0x08000001), (0x20008000, 0x08040001)):
        f.write(0x08008000, '<II', stack, entry)
        assert f.ready() == 0
    f.uc.mem_write(0x08008000, image())
    f.fram[0x1ff0] = 0x33
    assert f.ready() == 0
    f.fram[0x1ff0:] = b'\xff'*16
    f.read_ok = False
    assert f.ready() == 0


def test_bad_packets(f):
    data = image()
    packets = transfer(data)
    damaged = bytearray(packets[1]); damaged[-1] ^= 1
    f.feed(packets[0] + damaged + b''.join(packets[1:]))
    assert f.call('iap_ymodem_receive') == 1 and 0x15 in f.tx
    f.reset()
    f.feed(packets[0] + packet(3, data, 1024) + b''.join(packets[1:]))
    assert f.call('iap_ymodem_receive') == 1
    f.reset()
    f.feed(packets[0] + bytes(damaged)*5)
    assert f.call('iap_ymodem_receive') == 0 and not f.writes
    assert f.ready() == 0


def test_failures(f):
    for content in (b'app\0' + b'229377\0', b'app\0\0', b'app\0-1\0', b'app\09999999999999\0'):
        f.reset(); f.feed(packet(0, content))
        assert f.call('iap_ymodem_receive') == 0 and not f.erases
    for cutoff in (0, 1, 2, 3):
        f.reset()
        packets = transfer(image())
        f.feed(b''.join(packets[:cutoff])+b'\x18')
        assert f.call('iap_ymodem_receive') == 0
        assert b'[UPGRADE:CANCEL]' in f.tx and f.ready() == 0
    for field in ('write_ok', 'flash_fail', 'corrupt_word', 'fail_commit'):
        f.reset()
        setattr(f, field, field != 'write_ok')
        f.feed(b''.join(transfer(image())))
        assert f.call('iap_ymodem_receive') == 0, field
        assert b'[UPGRADE:OK]' not in f.tx
        assert f.ready() == 0
    f.reset()
    assert f.call('iap_ymodem_receive') == 0
    assert 30000 <= f.time < 31000
    f.reset()
    f.feed(transfer(image())[0])
    assert f.call('iap_ymodem_receive') == 0 and f.ready() == 0


def test_jump_cleanup(f):
    saved = f.hooks.copy()
    f.uc.mem_map(0xe000e000, 0x1000)
    f.uc.mem_write(0x08008000, image())
    del f.hooks[f.addr('iap_jump_app') & ~1]
    for name in ('tmr_counter_enable', 'usart_enable', 'gpio_bits_reset', 'crm_periph_reset', 'flash_lock'):
        f.stub(name, lambda: 0)
    reached = []
    def entry(uc, address, size, user):
        if address == 0x08008008:
            reached.append((uc.reg_read(UC_ARM_REG_MSP), uc.reg_read(UC_ARM_REG_PRIMASK)))
            uc.emu_stop()
    hook = f.uc.hook_add(UC_HOOK_CODE, entry, begin=0x08008008, end=0x08008008)
    f.uc.reg_write(UC_ARM_REG_SP, 0x2000c000)
    f.uc.reg_write(UC_ARM_REG_LR, f.stop | 1)
    f.uc.emu_start(f.addr('iap_jump_app') | 1, f.stop, count=100000)
    assert reached == [(0x20008000, 0)]
    assert f.read(0xe000ed08, '<I')[0] == 0x08008000
    assert f.read(0xe000e180, '<8I') == (0xffffffff,)*8
    assert f.read(0xe000e280, '<8I') == (0xffffffff,)*8
    f.uc.hook_del(hook)
    f.hooks = saved


class DualIap(Iap):
    def __init__(self, axf):
        super().__init__(axf)
        self.stub('iap_get_byte_port',self.get_port_byte)
        self.stub('iap_get_byte',self.get_selected_byte)
        self.stub('iap_send_byte',self.put_selected_byte)

    def reset(self):
        super().reset()
        self.queues={1:deque(),2:deque()}
        self.port_tx={1:bytearray(),2:bytearray()}

    def selected(self):
        return self.read(self.addr('s_active_port'),'<B')[0]+1

    def read_queue(self,port,dest,timeout):
        queue=self.queues[port]
        if queue and queue[0][0]<=self.time+timeout:
            when,value=queue.popleft()
            self.time=max(self.time,when)
            self.uc.mem_write(dest,bytes([value]))
            return 1
        self.time+=timeout
        return 0

    def get_port_byte(self):
        port,dest,timeout,_=self.args()
        return self.read_queue(port,dest,timeout)

    def get_selected_byte(self):
        dest,timeout,_,_=self.args()
        return self.read_queue(self.selected(),dest,timeout)

    def put_selected_byte(self):
        value=self.args()[0]&255
        self.port_tx[self.selected()].append(value)
        self.tx.append(value)
        return 0

    def feed(self,data,start=0,spacing=0,port=None):
        if port is None: port=self.selected()
        self.queues[port].extend((start+spacing*i,value) for i,value in enumerate(data))


def test_dual_window(f):
    assert f.call('iap_wait_command')==0 and 2000<=f.time<2200
    for port in (1,2):
        f.reset()
        f.feed(b'fwupdate',start=500,spacing=200,port=port)
        assert f.call('iap_wait_command')==1
        assert f.selected()==port
        assert f.port_tx[port].endswith(b'fwupdate')
        assert not f.port_tx[3-port].endswith(b'fwupdate')
    f.reset()
    f.feed(b'fw',start=100,port=1)
    f.feed(b'update',start=110,port=2)
    assert f.call('iap_wait_command')==0,'cross-port fragments must not form a command'
    f.reset()
    f.feed(b'fwupdate',start=100,port=1)
    f.feed(b'fwupdate',start=100,port=2)
    assert f.call('iap_wait_command')==1 and f.selected()==1


def test_dual_transfer(f):
    for port in (1,2):
        for block,size in ((128,333),(1024,2053)):
            f.reset()
            f.call('iap_uart_select',port)
            data=image(size)
            packets=transfer(data,block)
            packets.insert(2,packets[1])
            f.feed(b''.join(packets),port=port)
            f.feed(b'noise\x18',port=3-port)
            assert f.call('iap_ymodem_receive')==1
            assert bytes(f.uc.mem_read(0x08008000,size))==data
            assert len(f.writes)==(size+3)//4
            assert b'[UPGRADE:OK]' in f.port_tx[port]
            assert not f.port_tx[3-port]
            raw=bytes(f.fram[0x1ff0:])
            assert raw[2]==2 and raw[3]==0
            assert struct.unpack_from('<H',raw,12)[0]==port
            assert f.ready()==1
    f.reset()
    f.call('iap_uart_select',2)
    packets=transfer(image())
    damaged=bytearray(packets[1]); damaged[-1]^=1
    f.feed(packets[0]+damaged+b''.join(packets[1:]),port=2)
    assert f.call('iap_ymodem_receive')==1 and 0x15 in f.port_tx[2]


def test_port_failure_recovery(f):
    for port in (1,2):
        for content in (b'\x18',b''):
            f.reset()
            f.call('iap_uart_select',port)
            f.feed(content,port=port)
            assert f.call('iap_ymodem_receive')==0
            assert f.fram[0x1ff3]&1
            assert struct.unpack_from('<H',f.fram,0x1ffc)[0]==port
            assert f.ready()==0
            persistent=bytes(f.fram)
            partial=bytes(f.uc.mem_read(0x08008000,0x38000))
            f.uc.mem_write(0x20000000,f.initial_ram)
            assert bytes(f.fram)==persistent
            assert bytes(f.uc.mem_read(0x08008000,0x38000))==partial
            assert f.ready()==0
            assert f.call('iap_record_load',f.scratch)==1
            assert f.read(f.scratch+12,'<H')[0]==port
            other=3-port
            f.call('iap_uart_select',other)
            f.feed(b''.join(transfer(image())),port=other)
            assert f.call('iap_ymodem_receive')==1
            assert struct.unpack_from('<H',f.fram,0x1ffc)[0]==other
            assert f.ready()==1


def test_record_validation(f):
    for port in (1,2):
        f.uc.mem_write(f.scratch,struct.pack('<HBBIIHH',0,0,8,0,0,port,0))
        assert f.call('iap_record_save',f.scratch)==1
        assert f.call('iap_record_load',f.scratch+64)==1
        assert f.read(f.scratch+64+12,'<H')[0]==port
    f.uc.mem_write(f.scratch,struct.pack('<HBBIIHH',0,0,8,0,0,0,0))
    assert f.call('iap_record_save',f.scratch)==0
    f.uc.mem_write(f.scratch,struct.pack('<HBBIIHH',0,0,1,0,0,3,0))
    assert f.call('iap_record_save',f.scratch)==0
    f.fram[0x1ff0]^=1
    assert f.call('iap_record_load',f.scratch)==0


def run_main_until_jump(f):
    saved=f.hooks.copy()
    observed=[]
    f.stub('iap_board_init',lambda:0)
    f.stub('iap_wait_command',lambda:0)
    def jump():
        observed.append(f.selected())
        f.uc.emu_stop()
        return 0
    f.stub('iap_jump_app',jump)
    f.uc.reg_write(UC_ARM_REG_SP,0x2000C000)
    f.uc.reg_write(UC_ARM_REG_LR,f.stop|1)
    f.uc.emu_start(f.addr('main')|1,f.stop,count=40000000)
    f.hooks=saved
    assert len(observed)==1
    return observed[0]


def test_main_request_and_recovery(f):
    for port in (1,2):
        f.reset()
        f.uc.mem_write(0x08008000,image())
        f.uc.mem_write(f.scratch,struct.pack('<HBBIIHH',0,0,12,0,0,port,0))
        assert f.call('iap_record_save',f.scratch)==1
        f.feed(b'2',port=port)
        assert run_main_until_jump(f)==port
        assert f.fram[0x1ff3]==4
        assert not f.port_tx[3-port]
    # Cold boot with no valid APP: either menu can start a complete download.
    for port in (1,2):
        f.reset()
        f.feed(b'1'+b''.join(transfer(image())),port=port)
        assert run_main_until_jump(f)==port
        assert f.ready()==1
        assert struct.unpack_from('<H',f.fram,0x1ffc)[0]==port
    # A power-loss PENDING record must allow the other port to recover in main.
    f.reset()
    f.uc.mem_write(f.scratch,struct.pack('<HBBIIHH',0,0,1,200,0,2,0))
    assert f.call('iap_record_save',f.scratch)==1
    f.feed(b'1'+b''.join(transfer(image())),port=1)
    assert run_main_until_jump(f)==1 and f.ready()==1


def test_uart_routing(f):
    saved=f.hooks.copy()
    calls=[]
    def capture(name):
        def invoke():
            calls.append((name,f.args()))
            return 1
        return invoke
    names=('crm_periph_clock_enable','gpio_default_para_init','gpio_init','gpio_bits_reset','gpio_bits_set',
           'gpio_pin_mux_config','usart_init','usart_parity_selection_config','usart_transmitter_enable',
           'usart_receiver_enable','usart_interrupt_enable','nvic_irq_enable','usart_enable',
           'usart_flag_clear','usart_data_transmit','usart_flag_get')
    for name in names:
        f.stub(name,capture(name))
    f.call('iap_uart_config',57600,0x202)
    initializations=[args for name,args in calls if name=='usart_init']
    assert len(initializations)==2
    assert initializations[0][1:3]==[57600,1]
    assert initializations[1][1:3]==[9600,0]
    f.call('iap_uart_select',2)
    assert f.call('iap_packet_timeout_ms')==3072
    del f.hooks[f.addr('iap_send_byte')&~1]
    calls.clear()
    f.call('iap_send_byte',0xa5)
    transmissions=[args for name,args in calls if name=='usart_data_transmit']
    assert transmissions[0][0]==initializations[1][0]
    assert next(args for name,args in calls if name=='gpio_bits_set')[1]==2
    sequence=[name for name,args in calls]
    assert sequence.index('usart_flag_clear')<sequence.index('usart_data_transmit')<sequence.index('gpio_bits_reset')
    f.hooks=saved.copy()
    # Execute the production independent queues, substituting only the millisecond clock.
    del f.hooks[f.addr('iap_get_byte_port')&~1]
    f.write(f.addr('s_rx_in'),'<2H',1,1)
    f.write(f.addr('s_rx_out'),'<2H',0,0)
    f.write(f.addr('s_rx_error'),'<2B',0,0)
    f.write(f.addr('s_rx_buffer'),'<B',0x11)
    f.write(f.addr('s_rx_buffer')+2048,'<B',0x22)
    assert f.call('iap_get_byte_port',2,f.scratch,0)==1
    assert f.read(f.scratch,'<B')[0]==0x22
    assert f.call('iap_get_byte_port',1,f.scratch,0)==1
    assert f.read(f.scratch,'<B')[0]==0x11
    f.hooks=saved


def test_watchdog_routes(f):
    saved=f.hooks.copy()
    writes=[]

    def observe(uc,access,address,size,value,user):
        writes.append((address,value))

    def run_bounded(name,*args,count=6000000):
        for register,value in zip((UC_ARM_REG_R0,UC_ARM_REG_R1,UC_ARM_REG_R2,UC_ARM_REG_R3),args):
            f.uc.reg_write(register,value)
        f.uc.reg_write(UC_ARM_REG_SP,0x2000C000)
        f.uc.reg_write(UC_ARM_REG_LR,f.stop|1)
        f.uc.emu_start(f.addr(name)|1,f.stop,count=count)
        return f.uc.reg_read(UC_ARM_REG_PC)

    def reload_count():
        return writes.count((0x40003000,0xAAAA))

    hook=f.uc.hook_add(UC_HOOK_MEM_WRITE,observe,begin=0x40003000,end=0x40003013)
    try:
        # 前序跳转已执行喂狗；后加写入钩子后重译，避免旧缓存漏记寄存器写入。
        f.uc.ctl_flush_tb()
        f.write(0x4000300C,'<I',0)
        f.write(0x40003010,'<I',0xFFF)
        writes.clear()
        f.call('bsp_iwdt_init')
        assert [value for address,value in writes if address==0x40003000]==[0xCCCC,0x5555,0xAAAA,0]
        assert f.read(0x40003004,'<I')[0]&7==6
        assert f.read(0x40003008,'<I')[0]==1999
        assert f.read(0x40003010,'<I')[0]==0xFFF
        tick=[1]
        f.stub('iap_now_ms',lambda:tick[0])
        writes.clear()
        f.call('iap_watchdog_wait_service')
        assert reload_count()==1
        f.call('iap_watchdog_wait_service')
        assert reload_count()==1
        tick[0]=0xFFFFFFFF
        f.call('iap_watchdog_wait_service')
        tick[0]=0
        f.call('iap_watchdog_wait_service')
        assert reload_count()==3

        # 执行真实 UART 接收等待，覆盖超过最短 WDT 周期的合法长等待。
        f.hooks.pop(f.addr('iap_get_byte_port')&~1,None)
        def advancing_clock():
            tick[0]+=100
            return tick[0]
        f.stub('iap_now_ms',advancing_clock)
        writes.clear()
        assert f.call('iap_get_byte_port',1,f.scratch,30000)==0
        assert tick[0]>=30000 and reload_count()>100
        f.stub('iap_now_ms',lambda:tick[0])
        f.call('iap_watchdog_wait_service')
        writes.clear()
        assert run_bounded('iap_get_byte_port',1,f.scratch,30000,count=20000)!=f.stop
        assert reload_count()==0, '冻结时基的等待不能掩盖故障'

        # 擦写服务跟随真实成功进度；失败不能获得同一成功服务点。
        f.hooks=saved.copy()
        f.reset()
        f.fram[0x1FF3]=1
        f.uc.mem_write(f.scratch,image(16))
        writes.clear()
        assert f.call('iap_flash_write',0,f.scratch,16)==1
        assert reload_count()==5
        f.flash_fail=True
        writes.clear()
        assert f.call('iap_flash_write',0,f.scratch,16)==0
        assert reload_count()==0

        # 两口零超时轮询和已选口菜单都属于允许长期停留的主流程。
        for entered in (0,1):
            f.hooks=saved.copy()
            f.reset()
            polls=[0]
            def clock_until_idle_observed():
                f.time+=100
                if f.time>=31000:
                    f.uc.emu_stop()
                return f.time
            def poll_port():
                polls[0]+=1
                return f.get_port_byte()
            def poll_selected():
                polls[0]+=1
                return f.get_selected_byte()
            f.stub('iap_now_ms',clock_until_idle_observed)
            f.stub('iap_board_init',lambda:0)
            f.stub('iap_wait_command',lambda:entered)
            f.stub('iap_app_ready',lambda:0)
            f.stub('iap_get_byte_port',poll_port)
            f.stub('iap_get_byte',poll_selected)
            writes.clear()
            run_bounded('main')
            assert f.time>=31000 and polls[0]>20
            assert (0x40003000,0xCCCC) in writes and reload_count()>100
    finally:
        f.hooks=saved
        f.uc.hook_del(hook)


CHECKS = (test_boot,test_dual_window,test_dual_transfer,test_bad_packets,test_failures,
           test_port_failure_recovery,test_record_validation,test_main_request_and_recovery,
           test_uart_routing,test_jump_cleanup,test_watchdog_routes)
