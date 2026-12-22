"""蜂鸣器、采样恢复、看门狗、状态灯和内部诊断。"""
from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_WRITE
from unicorn.arm_const import UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3, UC_ARM_REG_SP, UC_ARM_REG_LR, UC_ARM_REG_PC


def test_buzzer(f):
    calls=[]
    f.stub('bsp_buzzer_on',lambda:calls.append(1) or 0)
    f.stub('bsp_buzzer_off',lambda:calls.append(0) or 0)
    alarm=f.addr('g_alarm')
    fields=['voltage_alarm','local_over_temp_alarm','local_under_temp_alarm','ext_over_temp_alarm','ext_under_temp_alarm','di_active_alarm','di_passive_alarm','di_passive_open_alarm','head_box_alarm']
    slots=[f.member('g_alarm','App_AlarmModule_t',n) for n in fields]
    slots += [f.member('g_alarm','App_AlarmModule_t','ch_current_alarm')+2*i for i in range(4)]
    def service():
        f.call('app_alarm_buzzer_task',alarm)
        return calls[-1]
    f.param('beepenalbe',1,'<B')
    assert service()==0
    for slot in slots:
        f.write(slot,'<H',128)
        assert service()==1
        f.write(slot,'<H',0)
        assert service()==0
    f.write(slots[0],'<H',128)
    assert service()==1
    # Existing protocol command must silence immediately and remain muted.
    fram=bytes(f.fram[0x1900:0x1d00])
    runtime=bytes(f.uc.mem_read(f.addr('s_Runtime'),4*f.type_size('Meter_StatsLoopRuntime_t')))
    assert f.request(6,0x1f,[0x33ff])==0
    assert calls[-1]==0
    for _ in range(20): assert service()==0
    assert bytes(f.fram[0x1900:0x1d00])==fram, 'silence must not change calibration banks'
    assert bytes(f.uc.mem_read(f.addr('s_Runtime'),len(runtime)))==runtime, 'silence must not clear energy/demand'
    f.write(slots[1],'<H',1)
    assert service()==0, 'another alarm in same continuous cycle stays muted'
    f.call('app_status_comm_activity')
    f.call('task_led')
    assert service()==0, 'communication and LED updates must not rearm a muted alarm'
    f.write(slots[0],'<H',0);f.write(slots[1],'<H',0)
    assert service()==0
    f.write(slots[0],'<H',128)
    assert service()==1, 'all clear must rearm next alarm'
    f.param('beepenalbe',0,'<B');assert service()==0
    f.param('beepenalbe',1,'<B');assert service()==1
    # Real task must actually call the new service, with DO hardware stubbed.
    for name in ('update_alarm_input','App_AlarmModule_Detect','App_AlarmModule_DOProcess'):
        f.stub(name,lambda:0)
    calls.clear();f.call('task_alarm');assert calls==[1]
    f.call('task_led')
    assert calls==[1], 'periodic LED update must not call the buzzer a second time'


def acquisition_fixture(f):
    f.reset()
    now=[0];actions=[]
    f.stub('bsp_systick_ms',lambda:now[0])
    for name in ('bsp_current_cd4051_select','drv_ht7034l_set_buffer_capture','app_ht_sync_diag_finish','app_ht_update_frequency','app_ht_calibration_task','app_ht_harmonic_init'):
        f.stub(name,lambda:0)
    f.stub('drv_ht7034l_waveform_cancel',lambda:actions.append('cancel') or 0)
    f.stub('drv_ht7034l_get_last_status',lambda:0)
    f.stub('drv_ht7034l_init',lambda:actions.append('init') or 0)
    f.stub('drv_ht7034l_configure',lambda:actions.append('configure') or 0)
    f.stub('drv_ht7034l_set_frequency',lambda:0)
    # 与启动任务共用采样初始化，建立正常轮询的选路状态后再注入准备失败。
    f.call('app_ht_measure_init')
    assert f.call('app_ht_measure_is_ready') == 1
    actions.clear()
    f.stub('app_ht_calibration_prepare',lambda:actions.append('prepare') or 0)
    return f,now,actions


def test_recovery(f):
    hooks=f.hooks.copy()
    f,now,actions=acquisition_fixture(f)
    record=bytes(f.uc.mem_read(f.addr('s_active'),512))
    for n in range(5):
        now[0]=n*101
        f.call('app_ht_service_waveform',now[0])
        assert actions.count('prepare') == n+1, ('采样准备调用次数', now[0], actions)
        count = f.read(f.addr('s_frame_fail_count'),'<B')[0]
        assert count == n+1, ('连续失败计数', now[0], n+1, count)
        assert f.read(f.addr('s_last_error'),'<B')[0]==5, 'local prepare failure must not become NO_DATA'
        assert f.read(f.addr('s_measure_ready'),'<B')[0]==int(n<4)
        assert f.read(f.addr('g_ht_frame_count'),'<4I')==(0,0,0,0)
    assert actions.count('cancel')==5
    deadline=f.read(f.addr('s_next_retry_ms'),'<I')[0]
    assert deadline==now[0]+1000
    now[0]=deadline-1;f.call('app_ht_measure_task');assert 'init' not in actions
    now[0]=deadline;f.call('app_ht_measure_task')
    assert actions[-2:]==['init','configure']
    assert f.read(f.addr('s_measure_ready'),'<B')[0]==1
    assert f.read(f.addr('s_frame_fail_count'),'<B')[0]==0
    assert bytes(f.uc.mem_read(f.addr('s_active'),512))==record
    # Successful full frame breaks a failure streak; a zero electrical signal is valid.
    for _ in range(4):f.call('app_ht_finish_channel',0)
    f.call('app_ht_finish_channel',1)
    assert f.read(f.addr('s_frame_fail_count'),'<B')[0]==0
    f.call('app_ht_finish_channel',0)
    assert f.read(f.addr('s_measure_ready'),'<B')[0]==1
    # Every finish path, including DMA service, has the same limit.
    for _ in range(4):f.call('app_ht_finish_channel',0)
    assert f.read(f.addr('s_measure_ready'),'<B')[0]==0
    # The old early-return frequency error must join the common handler.
    f.hooks=hooks.copy()
    f,now,_=acquisition_fixture(f)
    f.stub('drv_ht7034l_read_reg32',lambda:4)
    for n in range(5):
        f.write(f.addr('s_sample_step'),'<B',3)
        f.write(f.addr('s_next_waveform_ms'),'<I',0)
        f.call('app_ht_service_waveform',1000)
        assert f.read(f.addr('s_last_error'),'<B')[0]==4
    assert f.read(f.addr('s_measure_ready'),'<B')[0]==0
    # DMA failure reason is captured before diagnostic/CS cleanup can replace it.
    for error in (3,4,5,8):
        f.hooks=hooks.copy()
        f,now,_=acquisition_fixture(f)
        state=[error]
        f.stub('drv_ht7034l_get_last_status',lambda:state[0])
        f.stub('app_ht_sync_diag_finish',lambda:state.__setitem__(0,0) or 0)
        f.write(f.addr('s_sample_step'),'<B',7)
        f.call('app_ht_service_waveform',0)
        assert f.read(f.addr('s_last_error'),'<B')[0]==error
        assert f.read(f.addr('s_frame_fail_count'),'<B')[0]==1
    # Deadline comparison stays valid across uint32 tick rollover.
    f.hooks=hooks.copy()
    f,now,_=acquisition_fixture(f);now[0]=0xffffff00
    for _ in range(5):f.call('app_ht_finish_channel',0)
    assert f.read(f.addr('s_next_retry_ms'),'<I')[0]==744


def run_bounded(f, name, *args, count=100000):
    for register, value in zip((UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3), args):
        f.uc.reg_write(register, value)
    f.uc.reg_write(UC_ARM_REG_SP, 0x2000C000)
    f.uc.reg_write(UC_ARM_REG_LR, f.stop | 1)
    f.uc.emu_start(f.addr(name) | 1, f.stop, count=count)
    return f.uc.reg_read(UC_ARM_REG_PC)


def test_watchdog_routes(f):
    hooks = f.hooks.copy()
    writes = []
    round_index = [0]

    def observe(uc, access, address, size, value, user):
        writes.append((address, value, round_index[0]))

    watch = f.uc.hook_add(UC_HOOK_MEM_WRITE, observe, begin=0x40003000, end=0x40003013)
    try:
        f.write(0x4000300C, '<I', 0)
        f.write(0x40003010, '<I', 0xFFF)
        writes.clear()
        f.call('bsp_iwdt_init')
        assert [value for address, value, _ in writes if address == 0x40003000] == [0xCCCC, 0x5555, 0xAAAA, 0]
        assert f.read(0x40003004, '<I')[0] & 7 == 6
        assert f.read(0x40003008, '<I')[0] == 1999
        assert f.read(0x40003010, '<I')[0] == 0xFFF
        f.call('bsp_clear_wdt')
        assert writes[-1][:2] == (0x40003000, 0xAAAA)

        # 同步标志永久不就绪时，启动已发出且故障等待不能继续 reload。
        f.write(0x4000300C, '<I', 3)
        writes.clear()
        assert run_bounded(f, 'bsp_iwdt_init', count=20000) != f.stop
        assert [value for address, value, _ in writes if address == 0x40003000] == [0xCCCC, 0x5555]
        f.write(0x4000300C, '<I', 0)

        for name in ('nvic_priority_group_config', 'nvic_vector_table_set', 'system_clock_config', 'task_init'):
            f.stub(name, lambda: 0)
        tick = [0]
        f.stub('bsp_systick_ms', lambda: tick[0])

        def task_round():
            round_index[0] += 1
            if round_index[0] == 4:
                f.uc.emu_stop()
            else:
                tick[0] = (1, 1, 2)[round_index[0] - 1]
            return 0

        f.stub('task_run', task_round)
        writes.clear()
        run_bounded(f, 'main')
        assert round_index[0] == 4
        assert [index for address, value, index in writes if address == 0x40003000 and value == 0xAAAA] == [0, 1, 3]

        # 在真实调度器第一项入口停住，主循环尚未获得完整轮询返回。
        f.hooks = hooks.copy()
        for name in ('nvic_priority_group_config', 'nvic_vector_table_set', 'system_clock_config', 'task_init'):
            f.stub(name, lambda: 0)
        f.stub('bsp_systick_ms', lambda: 1)
        f.uc.mem_write(f.addr('s_task_timer'), bytes(f.sizes['s_task_timer']))
        reached = []

        def stop_at_handler(uc, address, size, user):
            reached.append(address)
            uc.emu_stop()

        first_task = 'app_auto_address_tick' if 'app_auto_address_tick' in f.symbols else 'task_modbus_slave'
        blocker = f.uc.hook_add(UC_HOOK_CODE, stop_at_handler,
                                begin=f.addr(first_task) & ~1,
                                end=f.addr(first_task) & ~1)
        try:
            writes.clear()
            round_index[0] = 0
            run_bounded(f, 'main')
            assert reached
            assert [value for address, value, _ in writes if address == 0x40003000 and value == 0xAAAA] == [0xAAAA]
        finally:
            f.uc.hook_del(blocker)

        # RTC 80 ms 启动等待的时基冻结应交由 WDT 恢复。
        writes.clear()
        assert run_bounded(f, 'drv_sd8826_wait_ready', count=20000) != f.stop
        assert not any(address == 0x40003000 and value == 0xAAAA for address, value, _ in writes)
    finally:
        f.hooks = hooks
        f.uc.hook_del(watch)


def test_status_leds(f, prepare_ports, feed_com, rtu_frame, *, legacy=False, legacy_com=False):
    # 4660 当前产品每秒翻转 RUN。旧 500 ms 判据只用于历史对比，不作为失败时的重试。
    hooks = f.hooks.copy()
    now = [0]
    leds = [0, 0, 0]
    toggles = []

    def led_on():
        leds[f.args()[0]] = 1
        return 0

    def led_off():
        leds[f.args()[0]] = 0
        return 0

    def led_toggle():
        index = f.args()[0]
        leds[index] ^= 1
        toggles.append((index, now[0]))
        return 0

    try:
        f.stub('bsp_systick_ms', lambda: now[0])
        f.stub('bsp_led_on', led_on)
        f.stub('bsp_led_off', led_off)
        f.stub('bsp_led_toggle', led_toggle)
        ticks = ((0, 0), (499, 0), (500, 1), (999, 1), (1000, 0)) if legacy else (
            (0, 0), (499, 0), (500, 0), (999, 0), (1000, 1))
        for tick, expected in ticks:
            now[0] = tick
            f.call('task_led')
            assert leds[0] == expected, f'{tick} ms RUN 应为 {expected}，实测 {leds[0]}'
            assert leds[1:] == [0, 0], '空闲 COM/ALARM 不应周期闪烁'
        assert toggles == ([(0, 500), (0, 1000)] if legacy else [(0, 1000)])

        com1, com2 = prepare_ports(f)
        feed_com(f, com1, rtu_frame(2, 3, 0x20, [1]))
        assert leds[1] == 0, '其他站号不触发通信灯'
        invalid = bytearray(rtu_frame(1, 3, 0x20, [1]))
        invalid[-1] ^= 1
        feed_com(f, com1, bytes(invalid))
        assert leds[1] == 0, '错误 CRC 不触发通信灯'
        feed_com(f, com1, rtu_frame(1, 3, 0x20, [1]))
        assert leds[1] == 1
        if legacy or legacy_com:
            now[0] = 1099
            f.call('task_led')
            assert leds[1] == 1, '1099 ms 旧判据要求 COM 继续亮灯'
            now[0] = 1100
            feed_com(f, com2, rtu_frame(1, 3, 0x20, [1]))
            now[0] = 1199
            f.call('task_led')
            assert leds[1] == 1, '1199 ms 旧判据要求新通信续亮 100 ms，实测已灭灯'
            now[0] = 1200
            f.call('task_led')
            assert leds[1] == 0
        else:
            for tick, port, expected in ((1069, com2, 1), (1070, None, 0), (1139, com1, 0),
                                         (1140, None, 1), (1238, None, 1), (1239, None, 0)):
                now[0] = tick
                if port is not None:
                    feed_com(f, port, rtu_frame(1, 3, 0x20, [1]))
                f.call('task_led')
                assert leds[1] == expected, f'{tick} ms 通信灯应为 {expected}，实测 {leds[1]}'
            assert toggles == [(0, 1000), (1, 1070), (1, 1140)]
            for tick, expected in ((1999, 1), (2000, 0)):
                now[0] = tick
                f.call('task_led')
                assert leds == [expected, 0, 0], '第二次 RUN 翻转时序异常'

        fields = ('voltage_alarm', 'local_over_temp_alarm', 'local_under_temp_alarm',
                  'ext_over_temp_alarm', 'ext_under_temp_alarm', 'di_active_alarm',
                  'di_passive_alarm', 'di_passive_open_alarm', 'head_box_alarm')
        slots = [f.member('g_alarm', 'App_AlarmModule_t', name) for name in fields]
        slots += [f.member('g_alarm', 'App_AlarmModule_t', 'ch_current_alarm') + 2 * index for index in range(4)]
        f.param('beepenalbe', 0, '<B')
        for slot in slots:
            f.write(slot, '<H', 1)
            f.call('task_led')
            assert leds[2] == 1, '关闭声音不清除有效报警灯'
            f.call('app_alarm_buzzer_silence')
            f.call('task_led')
            assert leds[2] == 1, '消音不清除有效报警灯'
            f.write(slot, '<H', 0)
            f.call('task_led')
            assert leds[2] == 0
        f.write(f.addr('s_run_tick_ms'), '<I', 0xFFFFFFF0)
        now[0] = 0x1E3 if legacy else 0x3D7
        before = len(toggles)
        f.call('task_led')
        assert len(toggles) == before
        now[0] = 0x1E4 if legacy else 0x3D8
        f.call('task_led')
        assert len(toggles) == before + 1
    finally:
        f.hooks = hooks


def test_internal_diagnostics(f):
    hooks = f.hooks.copy()
    try:
        assert f.type_size('app_diagnostics_t') == 12
        f, now, _ = acquisition_fixture(f)
        for name in ('bsp_led_on', 'bsp_led_off', 'bsp_led_toggle'):
            f.stub(name, lambda: 0)
        f.hooks.pop(f.addr('FramData_IsCurrentFormat') & ~1, None)
        f.call('FramData_EnsureFormat')
        f.stub('drv_ht7034l_get_last_status', lambda: 5)
        for _ in range(5):
            f.call('app_ht_finish_channel', 0)
        assert f.call('app_ht_measure_is_ready') == 0
        f.write(f.addr('g_sd8826_ready'), '<B', 1)
        f.stub('drv_sd8826_read_sequence', lambda: 0)
        assert f.call('drv_sd8826_read_time', f.scratch) == 0
        f.save_ok = 0
        assert f.request(6, 0x21, [60]) == 4
        f.write(f.addr('g_meter_stats_need_save'), '<B', 0x0F)
        for _ in range(60):
            f.call('task_datasave')

        def field(name, fmt='<B'):
            return f.read(f.member('g_app_diagnostics', 'app_diagnostics_t', name), fmt)[0]

        now[0] = 1000
        saved_count = len(f.saves)
        sent_count = len(f.sent)
        f.call('app_status_task')
        assert field('updated_ms', '<I') == 1000
        assert (field('rtc_error'), field('rtc_ready')) == (4, 1)
        assert (field('measurement_error'), field('measurement_ready')) == (5, 0)
        assert (field('syspara_save_pending'), field('fram_format_valid'), field('stats_save_pending')) == (1, 0, 0x0F)
        assert (len(f.saves), len(f.sent)) == (saved_count, sent_count), '诊断更新不触发保存或业务串口输出'

        # RTC 的有效芯片输入和采集真实重配使诊断状态恢复。
        def rtc_read():
            _, pointer, length, _ = f.args()
            raw = bytes((0, 0, 0x12, 2, 0x12, 0x11, 0x26))
            assert length == len(raw)
            f.uc.mem_write(pointer, raw)
            return 1

        f.stub('drv_sd8826_read_sequence', rtc_read)
        assert f.call('drv_sd8826_read_time', f.scratch) == 1
        for name in ('drv_ht7034l_init', 'drv_ht7034l_configure', 'drv_ht7034l_set_frequency'):
            f.stub(name, lambda: 0)
        now[0] = f.read(f.addr('s_next_retry_ms'), '<I')[0]
        f.call('app_ht_measure_task')
        f.save_ok = 1
        for _ in range(60):
            f.call('task_datasave')
        f.call('app_status_task')
        assert (field('rtc_error'), field('rtc_ready')) == (0, 1)
        assert (field('measurement_error'), field('measurement_ready')) == (0, 1)
        assert (field('syspara_save_pending'), field('fram_format_valid'), field('stats_save_pending')) == (0, 1, 0)
    finally:
        f.hooks = hooks
