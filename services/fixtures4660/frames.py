"""UART 回调、帧间隔和自动编址。"""
import struct
from unicorn import UC_HOOK_CODE
from unicorn.arm_const import (
    UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3,
    UC_ARM_REG_SP, UC_ARM_REG_LR, UC_ARM_REG_PC,
)


def _frame(payload):
    crc = 0xffff
    for byte in payload:
        crc ^= byte
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xa001
            else:
                crc >>= 1
    return bytes(payload) + struct.pack('<H', crc)


class ReceiverHarness:
    """运行实际接收、定时器和帧处理指令，按测试时刻替代硬件标志。"""

    def __init__(self, firmware):
        self.f = firmware
        self.now = 100000
        self.pending_flags = set()
        self.sent = []
        self.rtc_calls = 0
        firmware.reset()
        for name in ('bsp_timer_timeout_get', 'bsp_timer_timeout_clear',
                     'bsp_timer_restart', 'bsp_timer_has_elapsed',
                     'bsp_timer_take_rx_error', 'bsp_timer_mark_rx_error'):
            if name in firmware.symbols:
                firmware.hooks.pop(firmware.addr(name) & ~1, None)
        firmware.stub('bsp_InitUart', lambda: 0)
        firmware.stub('MODS_BindUart', lambda: 0)
        firmware.stub('bsp_uart_set_baud_code', lambda: 0)
        firmware.stub('comTxIsIdle', lambda: 0)
        firmware.stub('bsp_timer_now_us', lambda: self.now)
        firmware.stub('tmr_counter_value_get', lambda: self.now)
        firmware.stub('tmr_flag_clear', self._clear_flag)
        firmware.stub('tmr_channel_value_set', lambda: 0)
        firmware.stub('tmr_interrupt_enable', lambda: 0)
        firmware.stub('tmr_interrupt_flag_get', self._flag_get)
        firmware.stub('drv_sd8826_set_time', self._set_time)
        firmware.stub('comSendBuf', self._send)
        firmware.stub('iap_fram_read', self._fram_read)
        firmware.stub('iap_fram_write', self._fram_write)
        firmware.fram[:] = b'\xff' * len(firmware.fram)
        firmware.param('md_addr', 1)
        firmware.call('app_modbus_slave_init')
        self.com = [firmware.addr('g_tCom'), firmware.addr('g_tCom2')]
        self.timer = firmware.addr('s_bsp_timer')
        self.timer_size = firmware.type_size('BSP_TIMER_T')
        self.timeout_offset = firmware.field('BSP_TIMER_T', 'timeout_us')
        self.deadline_offset = firmware.field('BSP_TIMER_T', 'deadline_us')
        for port in (0, 1):
            timeout = 2000 if port == 0 else 3646
            firmware.write(self.timer + port * self.timer_size + self.timeout_offset,
                           '<I', timeout)
        firmware.sent.clear()

    def _clear_flag(self):
        self.pending_flags.discard(self.f.args()[1])
        return 0

    def _flag_get(self):
        return int(self.f.args()[1] in self.pending_flags)

    def _set_time(self):
        self.rtc_calls += 1
        return 1

    def _send(self):
        port, pointer, length, _ = self.f.args()
        self.sent.append((port, bytes(self.f.uc.mem_read(pointer, length))))
        return 0

    def _fram_read(self):
        address, pointer, length, _ = self.f.args()
        self.f.uc.mem_write(pointer, bytes(self.f.fram[address:address + length]))
        return 1

    def _fram_write(self):
        address, pointer, length, _ = self.f.args()
        self.f.fram[address:address + length] = self.f.uc.mem_read(pointer, length)
        return 1

    def call(self, name, *args, interrupt=False):
        if not interrupt:
            return self.f.call(name, *args)
        for register, value in zip((UC_ARM_REG_R0, UC_ARM_REG_R1,
                                    UC_ARM_REG_R2, UC_ARM_REG_R3), args):
            self.f.uc.reg_write(register, value)
        self.f.uc.reg_write(UC_ARM_REG_SP, 0x2000e000)
        self.f.uc.reg_write(UC_ARM_REG_LR, self.f.stop | 1)
        self.f.uc.emu_start(self.f.addr(name) | 1, self.f.stop, count=4000000)
        assert self.f.uc.reg_read(UC_ARM_REG_PC) == self.f.stop, name
        return self.f.uc.reg_read(UC_ARM_REG_R0)

    def send(self, port, payload, interrupt=False):
        for value in payload:
            self.now = (self.now + (250 if port == 0 else 1000)) & 0xffffffff
            self.call('MODS_ReciveNew', self.com[port], value, interrupt=interrupt)

    def gap(self, port):
        address = self.timer + port * self.timer_size + self.deadline_offset
        self.now = (self.f.read(address, '<I')[0] + 1) & 0xffffffff

    def timeout(self, port, interrupt=False):
        self.gap(port)
        self.pending_flags.add(2 << port)
        self.call('TMR2_GLOBAL_IRQHandler', interrupt=interrupt)

    def poll(self, port):
        self.f.call('MODS_Poll', self.com[port])

    def parity_error(self):
        f = self.f
        uart = f.addr('g_tUart1')
        f.write(uart + f.field('UART_T', 'uart'), '<I', 0x40011400)
        f.write(f.addr('s_com1_rx_error_callback'), '<I', f.addr('mods_rx_com1_error') | 1)
        f.write(f.addr('s_com1_rx_error_arg'), '<I', self.com[0])
        f.stub('usart_interrupt_flag_get', lambda: int(f.args()[1] == 0x20))
        f.stub('usart_flag_get', lambda: int(f.args()[1] == 1))
        f.stub('usart_data_receive', lambda: 0)
        f.stub('usart_flag_clear', lambda: 0)
        f.call('USART6_IRQHandler')


def test_modbus_frames(f):
    """验证帧间隔、处理中交错、双口、错误帧和升级静默。"""
    query = _frame(bytes.fromhex('01 03 00 20 00 01'))
    broadcast = _frame(bytes([0, 0x41, 0, 7, 0, 4, 8,
                              26, 11, 12, 4, 13, 34, 0, 0]))

    # 上一帧已达间隔、定时器中断尚未执行，新帧先进入 UART 回调。
    h = ReceiverHarness(f)
    h.send(1, broadcast)
    h.gap(1)
    h.send(1, query)
    h.timeout(1)
    h.poll(1)
    h.poll(1)
    assert h.rtc_calls == 1 and len(f.sent) == 1 and f.sent[0][:3] == b'\x01\x03\x02'

    # TMR2 32 位计数回绕时，跨回绕的间隔仍能分离两帧。
    h = ReceiverHarness(f)
    h.now = (0xfffff800 - len(query) * 1000) & 0xffffffff
    h.send(1, query)
    h.gap(1)
    h.send(1, query)
    h.timeout(1)
    h.poll(1)
    h.poll(1)
    assert len(f.sent) == 2

    # 暂停在旧帧分析入口，以备用栈运行下一帧的真实回调和定时器中断。
    h = ReceiverHarness(f)
    h.send(1, broadcast)
    h.timeout(1)
    stopped = []
    target = f.addr('MODS_AnalyzeApp') & ~1
    def pause(uc, address, size, data):
        stopped.append(address)
        uc.emu_stop()
    hook = f.uc.hook_add(UC_HOOK_CODE, pause, begin=target, end=target)
    f.uc.reg_write(UC_ARM_REG_R0, h.com[1])
    f.uc.reg_write(UC_ARM_REG_SP, 0x2000c000)
    f.uc.reg_write(UC_ARM_REG_LR, f.stop | 1)
    f.uc.emu_start(f.addr('MODS_Poll') | 1, f.stop, count=4000000)
    assert stopped and f.uc.reg_read(UC_ARM_REG_PC) == target
    context = f.uc.context_save()
    f.uc.hook_del(hook)
    h.send(1, query, interrupt=True)
    h.timeout(1, interrupt=True)
    f.uc.context_restore(context)
    f.uc.emu_start(target | 1, f.stop, count=4000000)
    assert f.uc.reg_read(UC_ARM_REG_PC) == f.stop
    h.poll(1)
    assert h.rtc_calls == 1 and len(f.sent) == 1 and f.sent[0][:3] == b'\x01\x03\x02'

    # 两口并发、单帧超过 255 字节、队列满，之后均恢复到完整新帧。
    h = ReceiverHarness(f)
    h.send(0, query)
    h.send(1, query)
    h.timeout(0)
    h.timeout(1)
    h.poll(0)
    h.poll(1)
    assert len(f.sent) == 2
    h = ReceiverHarness(f)
    h.send(1, bytes(256))
    h.gap(1)
    h.send(1, query)
    h.timeout(1)
    h.poll(1)
    h.poll(1)
    assert len(f.sent) == 1 and f.sent[0][:3] == b'\x01\x03\x02'
    h = ReceiverHarness(f)
    h.send(1, query)
    h.gap(1)
    h.send(1, query)
    h.gap(1)
    h.send(1, query)
    h.timeout(1)
    h.poll(1)
    h.poll(1)
    assert len(f.sent) == 2
    h.send(1, query)
    h.timeout(1)
    h.poll(1)
    assert len(f.sent) == 3

    # COM1 下一帧首字节发生奇偶错误，前一帧仍成功，错误帧丢弃后恢复。
    h = ReceiverHarness(f)
    h.send(0, query)
    h.gap(0)
    h.parity_error()
    h.poll(0)
    h.send(0, query[1:])
    h.timeout(0)
    h.poll(0)
    assert len(f.sent) == 1
    h.send(0, query)
    h.timeout(0)
    h.poll(0)
    assert len(f.sent) == 2

    # 其他站口令进入静默；本站口令仍经实际接收回调进入升级。
    h = ReceiverHarness(f)
    h.send(0, b'002')
    h.timeout(0)
    h.poll(0)
    assert f.call('app_iap_network_quiet') == 1
    h.send(0, query)
    h.poll(0)
    assert not f.sent
    h = ReceiverHarness(f)
    h.send(0, b'001fwupdate')
    h.timeout(0)
    h.poll(0)
    assert any(b'[IAP:FLAG:OK]' in data for _, data in h.sent), h.sent
    assert f.read(f.addr('s_iap_reset_pending'), '<B')[0] == 1


BEGIN = _frame(bytes.fromhex('fe 99 00 00 00 00'))


END = _frame(bytes.fromhex('ff 99 00 00 00 00'))


def assignment(address):
    return _frame(bytes.fromhex('fe 98 00 00 00 00 00 00') + bytes((address,)))


class AutoAddressHarness(ReceiverHarness):
    """通过真实接收流程输入报文，模拟 PA9～PA12 的外部电平。"""

    def __init__(self, firmware, tail=False):
        super().__init__(firmware)
        firmware.hooks.pop(firmware.addr('bsp_auto_address_set') & ~1, None)
        self.inputs = (1 << 10) | ((1 << 12) if tail else 0)
        self.outputs = 0
        self.gpio_events = []
        self.comm_activities = 0
        firmware.stub('crm_periph_clock_enable', lambda: 0)
        firmware.stub('gpio_default_para_init', lambda: 0)
        firmware.stub('gpio_init', lambda: 0)
        firmware.stub('gpio_input_data_read', lambda: self.inputs | self.outputs)
        firmware.stub('gpio_bits_set', self._set)
        firmware.stub('gpio_bits_reset', self._reset)
        firmware.stub('app_status_comm_activity', self._activity)
        firmware.call('app_auto_address_init')

    def _set(self):
        pins = self.f.args()[1]
        self.outputs |= pins
        self.gpio_events.append(('set', pins))
        return 0

    def _reset(self):
        pins = self.f.args()[1]
        self.outputs &= ~pins
        self.gpio_events.append(('reset', pins))
        return 0

    def _activity(self):
        self.comm_activities += 1
        return 0

    def a1(self, high):
        if high:
            self.inputs |= 1 << 10
        else:
            self.inputs &= ~(1 << 10)

    def ticks(self, count):
        for _ in range(count):
            self.now = (self.now + 1000) & 0xffffffff
            self.f.call('app_auto_address_tick')

    def exchange(self, data, port=0):
        self.send(port, data)
        self.timeout(port)
        self.poll(port)

    def selected(self):
        self.exchange(BEGIN)
        self.a1(False)
        self.ticks(4)

    def b1(self):
        return bool(self.outputs & (1 << 11))


def _test_chain_and_debounce(f):
    h = AutoAddressHarness(f)
    assert h.b1() and not (h.outputs & (1 << 9)), '上电应为 A2 低、B1 高'
    assert not any(kind == 'reset' and pins & (1 << 11)
                   for kind, pins in h.gpio_events), '初始化期间 B1 不应先拉低'

    bad = BEGIN[:-1] + bytes((BEGIN[-1] ^ 1,))
    h.exchange(bad)
    assert h.comm_activities == 0, '错误 CRC 不应通知通信活动'
    h.exchange(assignment(2))
    assert h.comm_activities == 1, 'CRC 合格的编址帧应通知通信活动'
    assert not h.sent and not f.sent and f.param('md_addr') == 1

    h.exchange(BEGIN)
    h.a1(False)
    h.ticks(3)
    h.exchange(assignment(2))
    assert not h.sent, '三次低电平采样不能提前选中'
    h.ticks(1)

    # 长度含 CRC：9、10 字节的地址位置实际上属于 CRC。
    h.exchange(_frame(bytes.fromhex('fe 98 00 00 00 00 01')))
    h.exchange(_frame(bytes.fromhex('fe 98 00 00 00 00 00 01')))
    h.exchange(assignment(0))
    h.exchange(assignment(248))
    assert not h.sent and not f.sent, '短帧和非法地址应静默'

    h.exchange(assignment(2))
    report = _frame(bytes.fromhex('fe 97 12 34 56 78 9a bc 02'))
    assert h.sent == [(0, report)] and not h.b1(), '中间节点应交棒'
    h.exchange(assignment(2))
    h.exchange(assignment(3))
    assert h.sent == [(0, report), (0, report)], '同地址重发、其他地址静默'
    assert f.param('md_addr') == 1 and not f.saves, '结束帧前不应提交地址'

    h.exchange(END)
    assert f.param('md_addr') == 2 and h.b1()
    assert f.saves and f.saves[-1][2] == 1
    h.poll(0)
    assert f.read(f.addr('s_last_address_code'), '<H')[0] == 2
    assert f.read(f.addr('s_iap_last_address'), '<H')[0] == 2

    # 模拟重启后从替代的 FRAM 恢复，验证实际 SysPara_Init 读取链路。
    persisted = bytes(f.fram)
    f.reset()
    f.fram[:] = persisted
    f.write(f.addr('s_fram_format_valid'), '<B', 1)
    f.call('SysPara_Init')
    assert f.param('md_addr') == 2, '保存成功后重启应恢复新地址'


def _test_tail_and_timeouts(f):
    h = AutoAddressHarness(f, tail=True)
    h.selected()
    h.exchange(assignment(9))
    assert h.sent == [(0, _frame(bytes.fromhex('fe 96 00 00 00 01 02 00 09')))]
    assert h.b1(), '链尾 B1 保持高电平'
    h.now = (h.now + 30000001) & 0xffffffff
    h.f.call('app_auto_address_tick')
    h.exchange(END)
    assert f.param('md_addr') == 1 and not f.saves, '未收到结束帧超时应放弃地址'

    h = AutoAddressHarness(f)
    h.exchange(BEGIN)
    h.now = (h.now + 5000001) & 0xffffffff
    h.f.call('app_auto_address_tick')
    h.a1(False)
    h.ticks(4)
    h.exchange(assignment(8))
    assert not h.sent and h.b1(), '等待选中超时后应回到空闲'

    h = AutoAddressHarness(f)
    h.selected()
    h.now = (h.now + 5000001) & 0xffffffff
    h.f.call('app_auto_address_tick')
    h.exchange(assignment(8))
    assert not h.sent and h.b1(), '等待地址超时后应回到空闲'

    h = AutoAddressHarness(f)
    h.now = 0xfffe0000
    h.selected()
    h.exchange(assignment(8))
    assert not h.b1()
    before_wrap = h.now
    h.now = (h.now + 30000001) & 0xffffffff
    assert h.now < before_wrap, '计时器必须在已应答状态跨越 32 位回绕'
    h.f.call('app_auto_address_tick')
    h.exchange(END)
    assert h.b1() and f.param('md_addr') == 1, '计时回绕后超时应释放交棒'

    h = AutoAddressHarness(f)
    h.selected()
    h.exchange(assignment(8))
    assert not h.b1()
    h.exchange(BEGIN)
    h.exchange(END)
    assert h.b1() and f.param('md_addr') == 1, '新的开始帧应清除上一轮暂存'


def _test_truncated_control_frames(f):
    h = AutoAddressHarness(f)
    h.exchange(_frame(bytes.fromhex('fe 99 00 00 00')))
    h.a1(False)
    h.ticks(4)
    h.exchange(assignment(2))
    assert not h.sent and not f.sent, '短开始帧不能启动编址或产生异常应答'

    h = AutoAddressHarness(f)
    h.selected()
    h.exchange(assignment(2))
    h.exchange(_frame(bytes.fromhex('ff 99 00 00 00')))
    assert f.param('md_addr') == 1 and not h.b1(), '短结束帧不能提交或终止本轮'
    h.exchange(END)
    assert f.param('md_addr') == 2 and h.b1(), '完整结束帧仍应提交地址'


def _test_next_frame_and_dual_port(f):
    h = AutoAddressHarness(f)
    h.selected()
    h.exchange(assignment(2))
    f.sent.clear()

    # 完成帧尚未处理时，新地址查询先进入第二个接收槽。
    query_new = _frame(bytes.fromhex('02 03 00 03 00 01'))
    h.send(0, END)
    h.gap(0)
    h.send(0, query_new)
    h.timeout(0)
    h.poll(0)
    h.poll(0)
    assert f.sent and f.sent[-1][:2] == b'\x02\x03', '地址切换不能清掉下一帧'

    f.sent.clear()
    h.exchange(_frame(bytes.fromhex('01 03 00 03 00 01')))
    assert not f.sent, 'COM1 旧地址应失效'
    h.exchange(_frame(bytes.fromhex('01 03 00 03 00 01')), port=1)
    assert f.sent and f.sent[-1][:2] == b'\x01\x03', 'COM2 应继续使用固定地址 1'


def _test_save_failure_and_iap(f):
    h = AutoAddressHarness(f)
    assert f.call('SysPara_Save') == 1
    old_fram = bytes(f.fram)
    f.saves.clear()
    h.selected()
    h.exchange(assignment(2))
    f.save_ok = 0
    h.exchange(END)
    assert f.param('md_addr') == 2 and f.call('sys_para_is_save_pending') == 1
    assert bytes(f.fram) == old_fram, '模拟写入失败时存储仍为旧地址'
    h.poll(0)
    assert f.read(f.addr('s_last_address_code'), '<H')[0] == 2
    assert f.read(f.addr('s_iap_last_address'), '<H')[0] == 2

    h.sent.clear()
    h.exchange(b'002fwupdate')
    assert any(b'[IAP:FLAG:FAIL]' in data for _, data in h.sent)
    assert f.read(f.addr('s_iap_reset_pending'), '<B')[0] == 0
    f.save_ok = 1
    assert f.call('sys_para_time1s_callback') == 1
    assert f.call('sys_para_is_save_pending') == 0
    h.sent.clear()
    h.exchange(b'002fwupdate')
    assert any(b'[IAP:FLAG:OK]' in data for _, data in h.sent)
    assert f.read(f.addr('s_iap_reset_pending'), '<B')[0] == 1

    persisted = bytes(f.fram)
    f.reset()
    f.fram[:] = persisted
    f.write(f.addr('s_fram_format_valid'), '<B', 1)
    f.call('SysPara_Init')
    assert f.param('md_addr') == 2, '重试成功后重启应恢复新地址'


def _test_power_loss_before_retry(f):
    h = AutoAddressHarness(f)
    assert f.call('SysPara_Save') == 1
    h.selected()
    h.exchange(assignment(2))
    f.save_ok = 0
    h.exchange(END)
    assert f.param('md_addr') == 2 and f.call('sys_para_is_save_pending') == 1
    persisted = bytes(f.fram)
    f.reset()
    f.fram[:] = persisted
    f.write(f.addr('s_fram_format_valid'), '<B', 1)
    f.call('SysPara_Init')
    assert f.param('md_addr') == 1, '模拟保存失败后立即断电应恢复原地址'


def _test_com2_iap_with_unsaved_address(f):
    h = AutoAddressHarness(f)
    assert f.call('SysPara_Save') == 1
    h.selected()
    h.exchange(assignment(2))
    f.save_ok = 0
    h.exchange(END)
    assert f.call('sys_para_is_save_pending') == 1
    h.sent.clear()
    h.exchange(b'001fwupdate', port=1)
    assert any(b'[IAP:FLAG:FAIL]' in data for _, data in h.sent)
    assert f.read(f.addr('s_iap_reset_pending'), '<B')[0] == 0
    assert f.call('sys_para_is_save_pending') == 1
    f.save_ok = 1
    h.sent.clear()
    h.exchange(b'001fwupdate', port=1)
    assert any(b'[IAP:FLAG:OK]' in data for _, data in h.sent)
    assert f.call('sys_para_is_save_pending') == 0
    assert f.read(f.addr('s_iap_reset_pending'), '<B')[0] == 2


def _test_upgrade_abort(f):
    h = AutoAddressHarness(f)
    h.selected()
    h.exchange(assignment(2))
    assert not h.b1()
    h.exchange(b'003')
    assert f.call('app_iap_network_quiet') == 1
    h.poll(0)
    h.ticks(1)
    assert h.b1() and f.param('md_addr') == 1, 'COM1 静默应放弃未提交编址'
    h.now = (h.now + 45000001) & 0xffffffff
    h.poll(0)
    assert f.call('app_iap_network_quiet') == 0
    h.exchange(END)
    assert f.param('md_addr') == 1, '静默结束后旧结束帧不能提交地址'

    h = AutoAddressHarness(f)
    h.selected()
    h.exchange(assignment(2))
    assert not h.b1()
    h.exchange(b'001fwupdate', port=1)
    assert f.read(f.addr('s_iap_reset_pending'), '<B')[0] == 2
    h.ticks(1)
    assert h.b1() and f.param('md_addr') == 1, 'COM2 升级应放弃未提交编址'


def test_auto_address(f):
    _test_chain_and_debounce(f)
    _test_tail_and_timeouts(f)
    _test_truncated_control_frames(f)
    _test_next_frame_and_dual_port(f)
    _test_save_failure_and_iap(f)
    _test_power_loss_before_retry(f)
    _test_com2_iap_with_unsaved_address(f)
    _test_upgrade_abort(f)
