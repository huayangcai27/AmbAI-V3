"""沿用 P10 verify_10_9_firmware 的 22 项函数及执行顺序。"""
import struct
from unicorn.arm_const import UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3, UC_ARM_REG_SP, UC_ARM_REG_LR, UC_ARM_REG_PC
from unicorn import UC_HOOK_MEM_WRITE
from .firmware import test_energy_time
from .runtime import test_buzzer, test_recovery, test_watchdog_routes, test_status_leds, test_internal_diagnostics
from .frames import test_modbus_frames, test_auto_address


def put_member(f, symbol, typename, field, value, fmt='<H'):
    f.write(f.member(symbol, typename, field), fmt, value)


def put_runtime(f, loop, field, values, fmt='<3Q'):
    addr=f.addr('s_Runtime')+loop*f.type_size('Meter_StatsLoopRuntime_t')+f.field('Meter_StatsLoopRuntime_t',field)
    f.write(addr,fmt,*values)


def call_many(f,name,*args):
    registers=(UC_ARM_REG_R0,UC_ARM_REG_R1,UC_ARM_REG_R2,UC_ARM_REG_R3)
    for register,value in zip(registers,args):
        f.uc.reg_write(register,value)
    stack=0x2000BFE0
    for index,value in enumerate(args[4:]):
        f.write(stack+index*4,'<I',value)
    f.uc.reg_write(UC_ARM_REG_SP,stack)
    f.uc.reg_write(UC_ARM_REG_LR,f.stop|1)
    f.uc.emu_start(f.addr(name)|1,f.stop,count=4000000)
    assert f.uc.reg_read(UC_ARM_REG_PC)==f.stop
    return f.uc.reg_read(UC_ARM_REG_R0)


def test_layout_config(f):
    assert f.type_size('SysPara_typdef')==534
    assert f.type_size('sys_para_extension_t')==146
    assert f.type_size('Energy_StatsArchive_t')==1416
    assert f.type_size('Demand_StatsArchive_t')==568
    assert f.sizes['modbus_HoldReg']==2364*4
    ranges=((0,0x6b),(0x6c,0xad),(0xb6,0xee),(0xf6,0x93b))
    pointers=f.addr('modbus_HoldReg')
    for low,high in ranges:
        for address in range(low,high+1):
            assert f.read(pointers+4*address,'<I')[0] != 0,hex(address)
    for address in (0xae,0xb5,0xef,0xf5):
        assert f.read(pointers+4*address,'<I')[0]==0
        assert f.request(3,address,[1])==0
        assert f.request(6,address,[65535])==0 and f.register(address)==0
    for address in (0x093c,0x0d8b,0xffff):
        assert f.request(3,address,[1])==2
        assert f.request(6,address,[0])==2
    assert f.register(0x21)==15
    assert f.register(0xa2)==50 and f.register(0xa3)==50
    assert f.register(0xa4)==5 and f.register(0xab)==5
    assert (f.register(4),f.register(5),f.register(6))==(f.version_expectation[1],f.version_expectation[2],4)
    assert f.request(6,0x12,[200])==0 and f.register(0x1a)==200
    assert f.request(6,0x1a,[150])==0 and f.register(0x12)==200
    assert f.request(6,0x16,[300])==0
    assert [f.register(a) for a in range(0x1a,0x1e)]==[300]*4
    for value in (0,61,65535):
        assert f.request(6,0x21,[value])==3
    before=f.register(0x23)
    assert f.request(16,0x23,[3,2,0])==3
    assert f.register(0x23)==before
    assert f.request(6,7,[0x4142])==3
    assert f.request(16,7,[0x4142])==3
    assert f.request(16,7,[0x4142,0x4344,0x4546,0x4748,0x494a,0x4b4c,0x4d4e])==0
    assert bytes(f.uc.mem_read(f.member('SysPara','SysPara_typdef','serialnumber'),14))==b'ABCDEFGHIJKLMN'
    assert f.request(6,0x6c,[300])==3
    assert (f.register(0x6c),f.register(0x6d))==(500,300)
    assert f.request(16,0x6c,[200,100])==0
    assert f.request(16,0x6c,[100,200])==3
    assert (f.register(0x6c),f.register(0x6d))==(200,100)


def test_firmware_identity(f):
    software_code,expected_version,development=f.version_expectation
    assert f.register(0x0003)==software_code
    version_address=f.member('g_soft_info','SoftInfo_t','soft_version')
    assert f.read(version_address,'<H')[0]==expected_version
    assert f.register(0x0005)==development and f.register(0x0006)==4
    product=f.read(f.member('g_soft_info','SoftInfo_t','product_name'),'<I')[0]
    assert bytes(f.uc.mem_read(product,16)).split(b'\0',1)[0]==b'AMB500-510-234S'
    packet=b'\x01\x11\xfe\xdc\xba\x98\x76\x54\x32\x10\0\0'
    # 修改仿真内存只验证两种版本值的实际读帧，不代表重新编译了正式版。
    try:
        for version in (expected_version & 0x7fff,expected_version | 0x8000):
            f.write(version_address,'<H',version)
            assert f.request(3,0x0004,[3])==0
            assert f.sent[-1]==b'\x01\x03\x06'+struct.pack('>HHH',version,development,4)
            f.uc.mem_write(f.member('g_tCom','COM_T','RxBuf'),packet)
            f.write(f.member('g_tCom','COM_T','RxCount'),'<H',len(packet))
            f.call('MODS_11H')
            assert f.sent[-1]==b'\x01\x11\x0a'+struct.pack('>HHH',software_code,0,version)+bytes(4)
    finally:
        f.write(version_address,'<H',expected_version)
    before=(f.register(0x0001),f.register(0x0002))
    save_count=len(f.saves)
    assert f.request(16,0x0001,[4,1,0,0,0,0])==2
    assert (f.register(0x0001),f.register(0x0002))==before
    for address,expected in ((0x0004,expected_version),(0x0005,development),(0x0006,4)):
        for function in (6,16):
            for value in (0,1,2,3,4,65535):
                assert f.request(function,address,[value])==2,(function,hex(address),value)
                assert f.register(address)==expected
    serial_address=f.member('SysPara','SysPara_typdef','serialnumber')
    serial_before=bytes(f.uc.mem_read(serial_address,14))
    assert f.request(16,0x0006,[4,0x4142,0x4344,0x4546,0x4748,0x494a,0x4b4c,0x4d4e])==2
    assert bytes(f.uc.mem_read(serial_address,14))==serial_before
    assert len(f.saves)==save_count


def test_buzzer_rearm(f):
    hooks=f.hooks.copy()
    try:
        test_buzzer(f)
    finally:
        f.hooks=hooks


def test_acquisition_recovery(f):
    hooks=f.hooks.copy()
    try:
        test_recovery(f)
    finally:
        f.hooks=hooks


def seed_measurements(f):
    for loop in range(4):
        address=f.call('app_ht_measure_get_loop',loop)
        f.write(address+f.field('app_ht_loop_data_t','physical_valid'),'<B',1)
        f.write(address+f.field('app_ht_loop_data_t','current_valid'),'<B',1)
        values={'ua':220,'ub':221,'uc':222,'freq':50,'ia':10+loop,'ib':20+loop,'ic':30+loop,
                'pa':10,'pb':-4,'pc':2,'qa':2,'qb':-1,'qc':0.5,'sa':11,'sb':5,'sc':3,
                'pfa':0.5,'pfb':-0.25,'pfc':0.75}
        for field,value in values.items():
            f.write(address+f.field('app_ht_loop_data_t',field),'<f',value)
        for kind,field in enumerate(('energy_p_phase','energy_n_phase','energy_qp_phase','energy_qn_phase','energy_sp_phase')):
            put_runtime(f,loop,field,[100000*(loop+1)+10000*kind+1000*p+7 for p in range(3)])
    for index in range(15):
        f.write(f.addr('g_modbus_harmonic')+index*2,'<H',200+index)
    for index in range(16):
        f.write(f.member('g_alarm','App_AlarmModule_t','temp')+index*4,'<i',-1000+index)
    f.call('Modbus_RegMap_UpdateRuntime')


def test_sources(f):
    seed_measurements(f)
    put_runtime(f,0,'energy_sp_phase',[100,200,300])
    put_runtime(f,0,'energy_sn_phase',[10,20,30])
    f.call('Modbus_RegMap_UpdateRuntime')
    assert [(f.register(a)<<16)|f.register(a+1) for a in (0x220,0x222,0x224,0x226)]==[110,220,330,660]
    assert f.request(6,0x26,[1])==0
    assert f.request(6,0x1a,[499])==0
    f.call('Modbus_RegMap_UpdateRuntime')
    assert f.register(0x174)==1000
    assert f.request(6,0x37,[0x3737])==0
    f.call('Modbus_RegMap_UpdateRuntime')
    assert f.register(0x12e)==1000
    assert f.request(6,0x1a,[500])==0
    f.call('Modbus_RegMap_UpdateRuntime')
    assert f.register(0x174)==100 and f.register(0x12e)==100
    assert f.request(6,0x26,[0])==0
    assert f.request(6,0x1a,[100])==0
    f.call('Modbus_RegMap_UpdateRuntime')
    assert [f.register(a) for a in range(0x177,0x17b)]==[1000,65536-400,200,800]
    assert [f.register(a) for a in range(0x183,0x186)]==[500,65536-250,750]
    assert f.register(0x186)==421
    assert f.register(0x138)==(65536-1000)
    assert f.register(0x163)==0, 'new public source54 must expose raw passive DI state'
    meter=f.call('app_ht_measure_get_loop',0)
    f.write(meter+f.field('app_ht_loop_data_t','pa'),'<f',-100000)
    f.call('Modbus_RegMap_UpdateRuntime')
    assert f.register(0x177)==0x8000, 'int16 negative power must saturate rather than wrap'
    f.write(meter+f.field('app_ht_loop_data_t','pa'),'<f',10)
    f.call('Modbus_RegMap_UpdateRuntime')
    for code in range(1,130):
        assert f.request(6,0x37,[(code<<8)|code])==0
        first=f.register(0x12e)
        assert f.register(0x12f)==first, ('duplicate source',code)
        if code<=53:
            expected=0
            if code<=3: expected=(219+code)*10
            elif code==7: expected=500
            elif 11<=code<=26: expected=(65536-1000+code-11)&65535
            elif 27<=code<=41: expected=200+code-27
            elif 42<=code<=53:
                loop=(code-42)//3; phase=(code-42)%3
                expected=(10+loop+phase*10)*10
            if code not in (4,5,6):
                assert first==expected,(code,first,expected)
        elif code==54:
            assert first==0
        elif code<=89:
            assert first==f.register(0x174+code-55),(code,first)
        else:
            assert first==f.register(0x200+code-90),(code,first)
    assert f.request(6,0x37,[0])==0 and f.register(0x12e)==0
    assert f.request(6,0x37,[0x8200])==3
    assert f.request(6,0x37,[0x3600])==0 and f.register(0x12e)==f.register(0x163)
    assert f.request(6,0x37,[0x8200])==3
    assert f.request(6,0x5a,[0x0100])==3
    assert f.request(6,0x5a,[0x8200])==3
    assert f.request(6,0x6b,[0x8100])==0
    assert f.request(6,0x6b,[0x5801])==3
    before=f.register(0x37)
    assert f.request(16,0x37,[0x0102,0x8200])==3 and f.register(0x37)==before
    fixed=[f.register(a) for a in range(0x200,0x2e0)]
    assert f.request(16,0x5a,[0]*18)==0
    assert all(f.register(a)==0 for a in range(0x174,0x200))
    assert [f.register(a) for a in range(0x200,0x2e0)]==fixed
    for code in range(55,130):
        assert f.request(6,0x5a,[code<<8])==0
        for loop in range(4):
            actual=f.register(0x174+35*loop)
            if code>=90:
                assert actual==f.register(0x200+40*loop+code-90),(loop,code)
    f.call('sys_para_extension_reset')
    f.call('Modbus_RegMap')
    f.call('Modbus_RegMap_UpdateRuntime')
    assert f.register(6)==4
    for address in (0x75,0x76,0x83,0x93,0x9a,0x9e,0xa8,0xac,0xad,0x12a):
        assert f.register(address)==0 and f.request(6,address,[65535])==0


def test_demand(f):
    f.call('Meter_Stats_Init')
    samples=f.scratch
    f.uc.mem_write(samples,struct.pack('<6f',10,20,30,-10,4,-2))
    time=f.scratch+128
    f.uc.mem_write(time,bytes((26,10,9,14,0,0)))
    for window in (1,15,60):
        f.call('meter_stats_set_window',window)
        f.call('meter_stats_reset_window',0)
        for minute in range(window-1):
            f.call('UpdateLoopStats',f.addr('s_Runtime'),0,samples,time)
            assert f.runtime(0,'p_demand_cur','<3f')==(0.0,0.0,0.0)
        f.call('UpdateLoopStats',f.addr('s_Runtime'),0,samples,time)
        assert f.runtime(0,'p_demand_cur','<3f')==(-10.0,4.0,-2.0)
        assert f.runtime(0,'p_demand_max','<3f')[0]==-10.0
        assert f.runtime(0,'p_demand_max_total','<f')[0]==-8.0
    f.call('meter_stats_set_window',2)
    f.uc.mem_write(samples,struct.pack('<6f',10,20,30,10,0,0))
    f.call('UpdateLoopStats',f.addr('s_Runtime'),0,samples,time)
    f.uc.mem_write(samples,struct.pack('<6f',10,20,30,-10,0,0))
    f.call('UpdateLoopStats',f.addr('s_Runtime'),0,samples,time)
    assert f.runtime(0,'p_demand_cur','<3f')[0]==0.0
    f.uc.mem_write(samples,struct.pack('<6f',10,20,30,-100,0,0))
    f.call('UpdateLoopStats',f.addr('s_Runtime'),0,samples,time)
    assert f.runtime(0,'p_demand_max','<3f')[0]==-55.0
    put_runtime(f,0,'p_cur',[-100,5,0],'<3f')
    f.call('update_instant_extrema',f.addr('s_Runtime'),0,time)
    assert f.runtime(0,'p_max','<3f')[0]==-100.0
    assert f.runtime(0,'p_max_total','<f')[0]==-95.0
    assert f.request(6,0x21,[15])==0
    assert f.runtime(0,'p_demand_cur','<3f')==(0.0,0.0,0.0)
    assert f.runtime(0,'p_demand_max','<3f')[0]==-55.0


def test_persistence_crc(f):
    f.save_ok=0
    assert f.request(6,0x21,[60])==4
    assert f.register(0x21)==60
    f.save_ok=1
    assert f.call('sys_para_time1s_callback')==1
    stored=bytes(f.fram[:534])
    assert stored==bytes(f.uc.mem_read(f.addr('SysPara'),534))
    f.call('SysPara_Restore')
    f.stub('FramData_IsCurrentFormat',lambda:1)
    f.call('SysPara_Init')
    assert f.register(0x21)==60
    assert f.request(6,0x1f,[0x22ff])==0
    assert f.register(0x21)==15
    assert f.register(0x26)==0
    assert f.request(6,0x26,[2])==3
    assert f.request(6,0x26,[1])==0 and f.register(0x26)==1
    assert f.request(6,0x26,[0])==0
    f.param('CT',999)
    f.call('SysPara_Init')
    assert f.register(0x12)==100
    for function,symbol,typename,start in (
        ('MonthEpEqData_Save','s_EnergyArchive','Energy_StatsArchive_t',3090),
        ('DemandData_Save','s_DemandArchive','Demand_StatsArchive_t',4506)):
        length=f.field(typename,'crc16')+2
        assert f.call(function)==1
        assert f.saves[-1][:2]==(start,length)
        assert f.call('CalCrc16',f.addr(symbol),length)==0
    assert f.request(6,0x21,[60])==0
    f.uc.mem_write(f.member('g_tCom','COM_T','RxBuf'),b'\x01\xdd'+bytes(11))
    f.write(f.member('g_tCom','COM_T','RxCount'),'<H',13)
    f.call('MODS_DDH')
    assert f.register(0x21)==15
    assert f.read(f.addr('s_window_min'),'<H')[0]==15


def test_history(f):
    f.call('Meter_Stats_Init')
    archive=f.addr('s_EnergyArchive')
    month=archive+f.field('Energy_StatsArchive_t','last_frozen_month')
    flags=archive+f.field('Energy_StatsArchive_t','bank')
    f.write(month,'<H',26*12+12)
    f.write(flags,'<H',0x8001)
    p_history=archive+f.field('Energy_StatsArchive_t','energy_p')
    f.write(p_history,'<Q',111)
    f.write(archive+f.field('Energy_StatsArchive_t','last_frozen_p'),'<Q',100)
    put_runtime(f,0,'energy_epsp',[600],'<Q')
    time=f.scratch
    f.uc.mem_write(time,bytes((26,12,31,23,59,59)))
    f.call('meter_stats_update_month',time,0)
    f.uc.mem_write(time,bytes((27,1,1,0,0,0)))
    f.call('meter_stats_update_month',time,0)
    assert f.read(month,'<H')[0]==27*12+1
    assert f.read(p_history,'<2Q')==(500,111)
    f.call('Modbus_RegMap_UpdateRuntime')
    assert (f.register(0x601)<<16)|f.register(0x602)==500
    f.uc.mem_write(time,bytes((27,4,9,14,0,0)))
    f.call('meter_stats_update_month',time,1)
    assert f.read(p_history,'<5Q')==(0,0,0,500,111)
    assert f.read(flags,'<H')[0]==0x18
    f.uc.mem_write(time,bytes((27,3,10,14,0,0)))
    f.call('meter_stats_update_month',time,1)
    assert f.read(p_history,'<4Q')==(0,0,500,111)
    assert f.read(flags,'<H')[0]==0xc
    f.call('Modbus_RegMap_UpdateRuntime')
    assert f.register(0x601)==0 and f.register(0x602)==0
    f.write(flags,'<H',0x800c)
    f.uc.mem_write(time,bytes((27,3,10,14,0,1)))
    f.call('meter_stats_update_month',time,0)
    assert f.read(flags,'<H')[0]==0x800c
    f.uc.mem_write(time,bytes((27,3,11,14,0,0)))
    f.call('meter_stats_update_month',time,0)
    assert f.read(flags,'<H')[0]==0xc, 'same-month RTC jump must invalidate current month'
    f.write(flags,'<H',0x800c)
    f.uc.mem_write(f.member('g_tCom','COM_T','RxBuf'),
                   bytes((0,0x41,0,7,0,4,8,27,3,12,1,14,0,0,0,0,0)))
    f.write(f.member('g_tCom','COM_T','RxCount'),'<H',17)
    f.call('MODS_41H')
    assert f.read(flags,'<H')[0]==0xc, 'broadcast time change must invalidate current month'


def test_alarm_hysteresis(f):
    sample=f.member('g_alarm','App_AlarmModule_t','sample')
    f.write(sample+f.field('LoopSample_t','valid'),'<B',1)
    f.param('alarm_cfg.voltage_alarm_en',1<<7)
    f.param('alarm_cfg.over_voltage_l2',1000)
    f.param('alarm_cfg.delay_voltage',0)
    f.call('App_AlarmModule_RefreshConfig',f.addr('g_alarm'))
    def voltage(value):
        for field in ('ua','ub','uc'):
            f.write(sample+f.field('LoopSample_t',field),'<f',value)
        f.call('App_AlarmModule_Detect',f.addr('g_alarm'))
        return f.alarm('voltage_alarm')
    assert voltage(230)==128
    assert voltage(219.5)==128
    assert voltage(218)==0
    assert f.request(6,0xa9,[50])==0
    assert voltage(230)==128
    assert voltage(215)==128
    assert voltage(208)==0
    f.param('alarm_cfg.voltage_alarm_en',2)
    f.param('alarm_cfg.delay_thdu',0)
    f.call('App_AlarmModule_RefreshConfig',f.addr('g_alarm'))
    for thd,expected in ((5.1,2),(4.8,2),(4.4,0)):
        f.write(sample+f.field('LoopSample_t','u_thdu'),'<f',thd)
        f.call('App_AlarmModule_Detect',f.addr('g_alarm'))
        assert f.alarm('voltage_alarm')==expected


def prepare_ports(f):
    f.stub('bsp_InitUart',lambda:0)
    f.stub('MODS_BindUart',lambda:0)
    f.stub('bsp_timer_now_us',lambda:1000000)
    f.stub('bsp_timer_timeout_get',lambda:1)
    f.stub('bsp_timer_timeout_clear',lambda:0)
    f.stub('bsp_timer_has_elapsed',lambda:0)
    f.stub('bsp_timer_restart',lambda:0)
    f.stub('bsp_uart_set_baud_code',lambda:0)
    f.stub('comTxIsIdle',lambda:0)
    f.call('app_modbus_slave_init')
    return f.addr('g_tCom'),f.addr('g_tCom2')


def rtu_frame(station,function,address,values):
    if function==16:
        data=struct.pack('>BBHHB',station,function,address,len(values),len(values)*2)
        data+=struct.pack('>'+'H'*len(values),*values)
    else:
        data=struct.pack('>BBHH',station,function,address,values[0])
    crc=0xffff
    for byte in data:
        crc^=byte
        for _ in range(8):
            if crc&1: crc=(crc>>1)^0xa001
            else: crc>>=1
    return data+struct.pack('<H',crc)


def feed_com(f,com,frame,method='MODS_Poll'):
    if method=='MODS_Poll':
        for byte in frame:
            f.call('MODS_ReciveNew',com,byte)
    else:
        f.uc.mem_write(com+f.field('COM_T','RxBuf'),frame)
        f.write(com+f.field('COM_T','RxCount'),'<H',len(frame))
    f.call(method,com)


def test_runtime_leds(f):
    test_status_leds(f,prepare_ports,feed_com,rtu_frame)


def test_ports_and_comm_failure(f):
    f.param('md_addr',7)
    com1,com2=prepare_ports(f)
    f.sent.clear()
    feed_com(f,com2,rtu_frame(1,3,0x20,[1]))
    assert f.sent[-1][:3]==b'\x01\x03\x02'
    before=len(f.sent)
    feed_com(f,com2,rtu_frame(2,3,0x20,[1]))
    assert len(f.sent)==before
    feed_com(f,com1,rtu_frame(7,3,0x20,[1]))
    assert f.sent[-1][0]==7
    feed_com(f,com2,rtu_frame(254,3,0x20,[1]))
    assert f.sent[-1][0]==254
    changed=[]
    def baud_change():
        changed.append(tuple(f.args()[:2]))
        return 0
    f.stub('bsp_uart_set_baud_code',baud_change)
    f.save_ok=0
    feed_com(f,com1,rtu_frame(7,16,0,[9,3,0x202]))
    assert f.sent[-1]==b'\x07\x90\x04'
    assert f.param('md_addr')==9 and not changed
    f.stub('comTxIsIdle',lambda:1)
    feed_com(f,com2,b'')
    assert changed==[(0,3)]
    feed_com(f,com1,rtu_frame(9,3,0x20,[1]))
    assert f.sent[-1][0]==9
    before=len(f.sent)
    feed_com(f,com1,rtu_frame(7,3,0x20,[1]))
    assert len(f.sent)==before
    f.save_ok=1
    assert f.call('sys_para_time1s_callback')==1


def test_rtc_retry(f):
    attempts = []
    allowed = [False]
    rtc = f.addr('g_sd8826_time')
    january_31 = bytes((26, 1, 31, 6, 10, 8, 9))

    def set_time():
        pointer = f.args()[0]
        attempts.append(bytes(f.uc.mem_read(pointer, 7)))
        return int(allowed[0])

    f.stub('drv_sd8826_set_time', set_time)
    f.uc.mem_write(rtc, january_31)
    f.call('Modbus_RegMap_UpdateRuntime')
    original_pt = f.register(0x0011)
    assert f.request(6, 0x000E, [0x1A02]) == 4
    assert f.request(16, 0x000E, [0x1A02, 0x1F0A, 0x0809, original_pt + 1]) == 4
    f.call('Modbus_RegMap_UpdateRuntime')
    assert attempts == []
    assert bytes(f.uc.mem_read(rtc, 7)) == january_31
    assert f.register(0x000E) == 0x011A
    assert f.register(0x0011) == original_pt, 'invalid RTC must reject the full FC10 frame'

    # 合法的 RTC 写入失败可后台重试，其他参数写入照常应答。
    assert f.request(6, 0x0010, [0x0102]) == 4
    assert bytes(f.uc.mem_read(rtc, 7)) == january_31
    assert f.register(0x0010) == 0x0908
    assert f.request(6, 0x0020, [1]) == 0 and f.register(0x0020) == 1
    assert f.request(16, 0x0020, [0]) == 0 and f.register(0x0020) == 0
    assert f.request(6, 0x000E, [0x1A02]) == 4
    assert attempts == [january_31[:5] + b'\x01\x02']
    allowed[0] = True
    f.call('Modbus_RegMap_UpdateRuntime')
    assert attempts == [january_31[:5] + b'\x01\x02'] * 2
    assert f.register(0x0010) == 0x0201

    # 同帧跨月修改需要按最终日期校验，闰年二月 29 日可正常写入并读回。
    leap_day = [0x1C02, 0x1D0A, 0x0B0C]
    assert f.request(16, 0x000E, leap_day) == 0
    assert f.request(3, 0x000E, [3]) == 0
    assert f.sent[-1][3:9] == struct.pack('>3H', *leap_day)

    # 新的 0x41 广播校时成功后，旧待写时间不会覆盖它。
    allowed[0] = False
    assert f.request(6, 0x0010, [0x0102]) == 4
    allowed[0] = True
    broadcast = bytes.fromhex('00 41 00 07 00 04 08 28 03 01 04 05 06 07 00 00 00')
    f.uc.mem_write(f.member('g_tCom', 'COM_T', 'RxBuf'), broadcast)
    f.write(f.member('g_tCom', 'COM_T', 'RxCount'), '<H', len(broadcast))
    f.call('MODS_41H')
    attempt_count = len(attempts)
    f.call('Modbus_RegMap_UpdateRuntime')
    assert len(attempts) == attempt_count
    assert bytes(f.uc.mem_read(rtc, 7)) == bytes((28, 3, 1, 4, 5, 6, 7))


def test_app_dual_iap(f):
    f.param('md_addr',7)
    com1,com2=prepare_ports(f)
    sent=[]
    def send():
        port,pointer,length,_=f.args()
        sent.append((port,bytes(f.uc.mem_read(pointer,length))))
        return 0
    def read_record():
        address,pointer,length,_=f.args()
        f.uc.mem_write(pointer,bytes(f.fram[address:address+length]))
        return 1
    def write_record():
        address,pointer,length,_=f.args()
        assert (address,length)==(0x1ff0,16)
        if not f.save_ok: return 0
        f.fram[address:address+length]=f.uc.mem_read(pointer,length)
        return 1
    f.stub('comSendBuf',send)
    f.stub('iap_fram_read',read_record)
    f.stub('iap_fram_write',write_record)
    feed_com(f,com1,b'007fw','MODS_TryIapCommand')
    feed_com(f,com2,b'update','MODS_TryIapCommand')
    assert not any(b'FLAG:OK' in data for _,data in sent)
    feed_com(f,com2,b'001fwupdate','MODS_TryIapCommand')
    assert sent[-1]==(1,b'[IAP:FLAG:OK]')
    record=bytes(f.fram[0x1ff0:])
    assert record[2]==2 and struct.unpack_from('<H',record,12)[0]==2
    feed_com(f,com1,b'update','MODS_TryIapCommand')
    assert bytes(f.fram[0x1ff0:])==record
    before=f.register(0x21)
    feed_com(f,com1,rtu_frame(7,6,0x21,[60]))
    assert f.register(0x21)==before
    f.call('app_modbus_slave_init')
    sent.clear()
    f.save_ok=0
    feed_com(f,com1,b'007fwupdate','MODS_TryIapCommand')
    assert sent[-1]==(0,b'[IAP:FLAG:FAIL]')
    f.save_ok=1
    feed_com(f,com1,b'007fwupdate','MODS_TryIapCommand')
    assert sent[-1]==(0,b'[IAP:FLAG:OK]')
    assert struct.unpack_from('<H',f.fram,0x1ffc)[0]==1
    f.call('app_modbus_slave_init')
    before=bytes(f.fram[0x1ff0:])
    f.stub('FM24CLxxSaveDataWrite',lambda:0)
    f.param('md_check',0x202)
    feed_com(f,com1,b'007fwupdate','MODS_TryIapCommand')
    assert sent[-1]==(0,b'[IAP:FLAG:FAIL]')
    assert bytes(f.fram[0x1ff0:])==before, 'unsaved COM1 format must not start BootLoader'
    f.stub('FM24CLxxSaveDataWrite',f.save)
    f.call('app_modbus_slave_init')
    feed_com(f,com2,b'001fwupdate','MODS_TryIapCommand')
    f.uc.mem_map(0xe000e000,0x1000)
    resets=[]
    def reset_write(uc,access,address,size,value,user):
        if address==0xe000ed0c and value&4:
            resets.append(value)
            uc.emu_stop()
    hook=f.uc.hook_add(UC_HOOK_MEM_WRITE,reset_write)
    f.stub('comTxIsIdle',lambda:1)
    feed_com(f,com1,b'')
    assert not resets, 'other port must not trigger the pending reset'
    f.uc.reg_write(UC_ARM_REG_R0,com2)
    f.uc.reg_write(UC_ARM_REG_SP,0x2000c000)
    f.uc.reg_write(UC_ARM_REG_LR,f.stop|1)
    f.uc.emu_start(f.addr('MODS_Poll')|1,f.stop,count=100000)
    assert len(resets)==1
    f.uc.hook_del(hook)


def test_register_defaults(f):
    # 产品已确认的出厂值。每段从起始地址连续排列，独立于待测固件的初始化代码。
    defaults = (
        (0x00, (1,)), (0x02, (1,)),
        (0x11, (1, 100, 100, 100, 100, 0, 200, 3, 220, 100, 100, 100, 100)),
        (0x20, (0, 15)), (0x23, (0, 0, 0, 0, 1000, 10, 10)),
        (0x6c, (500, 300, 3000, 2000, 20, 200, 5100, 4900)),
        (0x74, (600, 100, 80, 1500, 1200, 800, 600, 800, 600, 200, 100, 800, 600, 100)),
        (0x82, (0, 20, 10, 800, 600, 2046)),
        (0x88, (127,) * 4 + (65535,) * 6 + (0, 0)),
        (0x94, (100,) * 14 + (50, 50) + (5,) * 10),
        (0xb6, (0,) + ((200,) + (65535,) * 13) * 4),
    )
    for start, values in defaults:
        for address, expected in enumerate(values, start):
            if not f.call('modbus_regmap_is_ignored', address, 4):
                actual = f.register(address)
                assert actual == expected, (hex(address), expected, actual)

    codes = list(range(1, 55)) + [0] * 16 + list(range(55, 90)) + [0]
    words = [(codes[i] << 8) | codes[i + 1] for i in range(0, len(codes), 2)]
    assert [f.register(a) for a in range(0x37, 0x6c)] == words

    # 记录出厂输出页，再用同一回路的首个槽位逐一选源，核对 70 个公共槽和四组 35 个回路槽。
    seed_measurements(f)
    page = [f.register(a) for a in range(0x12e, 0x200)]
    assert page[54:70] == [0] * 16
    for slot, code in enumerate(codes[:54]):
        assert f.request(6, 0x37, [code << 8]) == 0
        assert page[slot] == f.register(0x12e), (slot, code)
    for slot, code in enumerate(codes[70:105]):
        assert f.request(6, 0x5a, [code << 8]) == 0
        for loop in range(4):
            assert page[70 + loop * 35 + slot] == f.register(0x174 + loop * 35), (loop, slot, code)


def check_active_di_contract(f):
    module = f.addr('g_alarm')

    def configure(initial, delay, enabled=0x078f):
        f.reset()
        assert f.request(6, 0xa1, [delay]) == 0
        assert f.request(6, 0x92, [enabled]) == 0
        f.write(f.addr('g_app_active_di_state'), '<H', initial)
        f.call('App_AlarmModule_InputDIActive', module, initial)

    def sample(state, ticks=1):
        f.write(f.addr('g_app_active_di_state'), '<H', state)
        f.call('App_AlarmModule_InputDIActive', module, state)
        f.call('Modbus_RegMap_UpdateRuntime')
        assert f.register(0x12c) == state, '有源DI状态应即时更新，不等待告警延时'
        for _ in range(ticks):
            f.call('App_AlarmModule_Detect', module)
        f.call('Modbus_RegMap_UpdateRuntime')
        assert f.request(3, 0x129, [1]) == 0
        value = f.register(0x129)
        assert f.sent[-1][3:5] == struct.pack('>H', value)
        return value

    configure(0, 3)
    assert f.request(6, 0x92, [0xffff]) == 0
    assert f.register(0x92) == 0x078f, '使能应保留4路分闸及4路合闸位，屏蔽未支持位'
    assert f.param('alarm_cfg.di_active_en') == 0x078f
    assert f.request(16, 0x92, [0xff80]) == 0
    assert f.register(0x92) == 0x0780 and f.param('alarm_cfg.di_active_en') == 0x0780
    assert f.request(16, 0x92, [0xffff]) == 0
    assert f.register(0x92) == 0x078f
    hooks = f.hooks.copy()
    try:
        f.stub('FramData_IsCurrentFormat', lambda: 1)
        f.call('SysPara_Init')
        f.call('Modbus_RegMap')
        assert f.register(0x92) == 0x078f, '双向使能应保存并从FRAM恢复'
    finally:
        f.hooks = hooks
    assert f.register(0x0006) == 4, 'FRAM恢复后仪表类型仍固定为4S'

    for channel in range(4):
        bit = 1 << channel
        for initial in (0, 0xf):
            first_alarm = bit << 7 if initial == 0 else bit
            reverse_alarm = bit if initial == 0 else bit << 7
            changed = initial ^ bit
            for delay in (0, 3):
                configure(initial, delay)
                assert sample(initial, 5) == 0, '首个输入只建立基准，开合初态均不报警'
                if delay:
                    assert sample(changed, 2) == 0
                assert sample(changed) == first_alarm, (channel, initial, delay)
                if delay:
                    assert sample(initial, 2) == 0, '反向立即解除原告警，新方向仍需完整延时'
                assert sample(initial) == reverse_alarm
                rising = f.read(f.member('g_alarm', 'App_AlarmModule_t', 'di_active_rise_count'), '<7H')
                falling = f.read(f.member('g_alarm', 'App_AlarmModule_t', 'di_active_fall_count'), '<7H')
                assert rising[channel] == 1 and falling[channel] == 1
                assert sum(rising) == 1 and sum(falling) == 1

            configure(initial, 3)
            assert sample(changed) == 0
            assert sample(initial) == 0
            assert sample(changed, 2) == 0, '短暂反向后必须重新累计本方向延时'
            assert sample(changed) == first_alarm
            configure(initial, 0, reverse_alarm)
            assert sample(changed) == 0, '未使能方向不得报警'
            assert sample(initial) == reverse_alarm, '两个方向使能彼此独立'

    configure(0, 3, 0x80)
    assert sample(1) == 0
    assert f.request(6, 0x92, [0]) == 0
    assert f.alarm('di_active_alarm') == 0
    assert f.request(6, 0x92, [0x80]) == 0
    assert sample(1, 2) == 0, '两次检测之间关闭再重开也必须清除旧计时'
    assert sample(1) == 0x80
    assert f.request(6, 0x92, [0]) == 0
    assert f.alarm('di_active_alarm') == 0, '关闭使能立即解除已确认告警'
    assert sample(1, 4) == 0
    assert f.request(6, 0x92, [0x80]) == 0
    assert sample(1, 3) == 0x80
    assert f.request(6, 0x1f, [0x44ff]) == 0
    assert f.alarm('di_active_alarm') == 0
    assert sample(1, 2) == 0, '清事件后保持状态的候选需重新计满延时'
    assert sample(1) == 0x80

    configure(0, 0, 0x80)
    assert f.request(6, 0xb6, [0xffff]) == 0
    for output in range(4):
        base = 0xb7 + output * 14
        assert f.request(6, base, [3]) == 0
        for relation in range(1, 14):
            assert f.request(6, base + relation, [0]) == 0
        assert f.request(6, base + 12, [0x80]) == 0
    assert sample(1) == 0x80, '无源DI极性不影响有源DI方向'
    assert f.call('app_alarm_active_mask', module) == 0x80
    f.call('App_AlarmModule_DOProcess', module)
    f.call('App_AlarmModule_DOProcess', module)
    assert f.read(f.member('g_alarm', 'App_AlarmModule_t', 'do_out'), '<4B') == (1, 1, 1, 1)
    hooks = f.hooks.copy()
    leds = [0, 0, 0]
    buzzer = [0]

    def led_on():
        leds[f.args()[0]] = 1
        return 0

    def led_off():
        leds[f.args()[0]] = 0
        return 0

    def buzzer_on():
        buzzer[0] = 1
        return 0

    def buzzer_off():
        buzzer[0] = 0
        return 0

    try:
        f.stub('bsp_led_on', led_on)
        f.stub('bsp_led_off', led_off)
        f.stub('bsp_buzzer_on', buzzer_on)
        f.stub('bsp_buzzer_off', buzzer_off)
        f.param('beepenalbe', 1, '<B')
        f.call('app_alarm_buzzer_task', module)
        f.call('task_led')
        assert leds[2] == 1 and buzzer[0] == 1, '合闸告警应进入原报警灯及蜂鸣器路线'
        assert sample(0) == 0
        assert f.call('app_alarm_active_mask', module) == 0
        f.call('App_AlarmModule_DOProcess', module)
        f.call('app_alarm_buzzer_task', module)
        f.call('task_led')
        assert f.read(f.member('g_alarm', 'App_AlarmModule_t', 'do_out'), '<4B') == (0, 0, 0, 0)
        assert leds[2] == 0 and buzzer[0] == 0
    finally:
        f.hooks = hooks
        f.reset()


def test_latest_di_edges(f):
    check_active_di_contract(f)
    module = f.addr('g_alarm')
    extension = f.call('sys_para_get_extension')
    f.param('alarm_cfg.delay_di', 2)
    f.param('alarm_cfg.di_passive_en', 1)
    f.write(extension + f.field('sys_para_extension_t', 'di_open_alarm_en'), '<H', 1)
    f.call('App_AlarmModule_RefreshConfig', module)

    def sample(state, ticks=1):
        f.call('App_AlarmModule_InputDI', module, state)
        for _ in range(ticks):
            f.call('App_AlarmModule_Detect', module)
        f.call('Modbus_RegMap_UpdateRuntime')
        return f.register(0x127), f.register(0x128)

    assert sample(0, 3) == (0, 0), 'startup level is not an alarm event'
    assert sample(1) == (0, 0)
    assert sample(0, 3) == (0, 0), 'short reverse pulse must cancel'
    assert sample(1, 2) == (1, 0)
    assert sample(0) == (1, 0), 'original direction stays until reverse confirmation'
    assert sample(0) == (0, 1)
    assert f.request(6, 0x55ff, [0]) == 2, 'command belongs in maintenance register'
    assert f.request(6, 0x1f, [0x55ff]) == 0
    assert sample(0, 3) == (0, 0), 'reset must establish a new baseline'
    before = f.alarm('di_rise_count') + f.alarm('di_fall_count')
    assert f.request(6, 0xb6, [1]) == 0
    assert sample(0, 3) == (0, 0), 'changing polarity must not raise alarms'
    assert f.register(0x12b) == 1, 'state must reflect polarity'
    assert sample(1, 2) == (0, 1)
    assert f.register(0x12b) == 0
    assert f.alarm('di_rise_count') + f.alarm('di_fall_count') == before + 1
    assert f.request(6, 0x1f, [0x55ff]) == 0
    f.param('alarm_cfg.delay_di', 0)
    f.call('App_AlarmModule_RefreshConfig', module)
    assert sample(0) == (1, 0), 'zero delay confirms immediately'


def test_latest_do_links_and_storage(f):
    module = f.addr('g_alarm')
    extension = f.call('sys_para_get_extension')
    for output in range(4):
        base = 0xb7 + output * 14
        assert f.request(6, base, [3]) == 0
        for relation in range(1, 14):
            assert f.request(6, base + relation, [0]) == 0
        assert f.request(6, base + 10, [1]) == 0
        assert f.request(6, base + 11, [2]) == 0
        assert f.register(base + 10) == 1 and f.register(base + 11) == 2
        assert f.request(6, base, [0xfc00]) == 3
    put_member(f, 'g_alarm', 'App_AlarmModule_t', 'di_passive_alarm', 1)
    f.call('App_AlarmModule_DOProcess', module)
    assert f.read(f.member('g_alarm', 'App_AlarmModule_t', 'do_out'), '<4B') == (1, 0, 1, 0)
    f.call('App_AlarmModule_DOProcess', module)
    assert f.read(f.member('g_alarm', 'App_AlarmModule_t', 'do_out'), '<4B') == (1, 1, 1, 1)
    put_member(f, 'g_alarm', 'App_AlarmModule_t', 'di_passive_alarm', 0)
    put_member(f, 'g_alarm', 'App_AlarmModule_t', 'di_passive_open_alarm', 2)
    f.call('App_AlarmModule_DOProcess', module)
    assert f.read(f.member('g_alarm', 'App_AlarmModule_t', 'do_out'), '<4B') == (1, 1, 1, 1)
    put_member(f, 'g_alarm', 'App_AlarmModule_t', 'di_passive_open_alarm', 0)
    f.call('App_AlarmModule_DOProcess', module)
    assert f.read(f.member('g_alarm', 'App_AlarmModule_t', 'do_out'), '<4B') == (0, 0, 0, 0)
    assert f.request(6, 0x91, [0x1234]) == 0
    f.stub('FramData_IsCurrentFormat', lambda: 1)
    f.call('SysPara_Init')
    f.call('Modbus_RegMap')
    assert f.register(0x91) == 0x1234
    assert [f.register(0xc2 + i * 14) for i in range(4)] == [2] * 4
    f.param('CT', 321)
    f.write(extension + f.field('sys_para_extension_t', 'source_code') + 53, '<B', 54)
    f.write(extension + f.field('sys_para_extension_t', 'source_code') + 104, '<B', 128)
    f.write(extension + f.field('sys_para_extension_t', 'version'), '<H', 1)
    f.write(extension + f.field('sys_para_extension_t', 'di_open_alarm_en'), '<H', 0xdead)
    f.call('SysPara_Save')
    f.call('SysPara_Init')
    assert f.param('CT') == 321
    assert f.read(extension + f.field('sys_para_extension_t', 'version'), '<H')[0] == 3
    assert f.read(extension + f.field('sys_para_extension_t', 'di_open_alarm_en'), '<H')[0] == f.param('alarm_cfg.di_passive_en')
    assert f.read(extension + f.field('sys_para_extension_t', 'do_di_open_relate'), '<4H') == (1, 1, 1, 1)
    migrated_sources = f.read(extension + f.field('sys_para_extension_t', 'source_code'), '<105B')
    assert migrated_sources[53] == 55 and migrated_sources[104] == 129
    assert f.read(f.addr('SysPara') + f.field('SysPara_typdef', 'blank') + 146, '<B')[0] == 0


def test_latest_di_first_frames(f):
    f.stub('bsp_buzzer_on', lambda: 0)
    f.param('alarm_cfg.delay_di', 0)
    f.call('App_AlarmModule_RefreshConfig', f.addr('g_alarm'))

    def master(index, field, value, fmt='<B'):
        address = f.addr('g_master') + index * f.type_size('MasterInst_t')
        f.write(address + f.field('MasterInst_t', field), fmt, value)

    def di(index, value):
        f.write(f.addr('modbus_m_HoldReg') + (index * 64 + 2) * 2, '<H', value)

    def tick():
        f.call('task_alarm')
        return f.alarm('di_passive_alarm'), f.alarm('di_passive_open_alarm')

    assert tick() == (0, 0)
    master(0, 'ok_flag', 1)
    master(0, 'active_function', 1)
    assert tick() == (0, 0), 'a DO response is not a DI startup snapshot'
    master(0, 'active_function', 0)
    master(0, 'state', 1)
    assert tick() == (0, 0), 'a pending read is not a DI startup snapshot'
    di(0, 1)
    master(0, 'state', 0)
    assert tick() == (0, 0), 'first module arrives already closed: no startup alarm'
    assert f.alarm('di_rise_count') == 0
    di(0, 0)
    assert tick() == (0, 1), 'later edges must still alarm'
    di(1, 1)
    master(1, 'ok_flag', 1)
    assert tick() == (0, 1), 'second module arrival preserves the first module event'
    di(1, 0)
    assert tick() == (0, 0x101)
    counts = f.read(f.member('g_alarm', 'App_AlarmModule_t', 'di_fall_count'), '<16H')
    assert counts[0] == 1 and counts[8] == 1
    check_active_di_uart_startup(f)


def check_active_di_uart_startup(f):
    # 本场景只推进输入边沿；在线超时由 verify_active_di_online 单独推进时间。
    f.stub('bsp_timer_now_us', lambda: 0)
    def alarm_ticks(count):
        for _ in range(count):
            f.call('task_alarm')

    def frame(value, valid_crc=True):
        body = bytes.fromhex('01 10 03 1D 00 01 02 00') + bytes((value,))
        f.uc.mem_write(f.scratch, body)
        crc = f.call('CRC16_Modbus', f.scratch, len(body))
        if not valid_crc:
            crc ^= 1
        return body + crc.to_bytes(2, 'little')

    def feed(*frames):
        data = iter(b''.join(frames))

        def read_byte():
            byte = next(data, None)
            if byte is None:
                return 0
            f.write(f.args()[0], '<B', byte)
            return 1

        f.stub('bsp_uart8_get_byte', read_byte)
        f.call('task_active_di')

    for initial in (0, 1):
        f.reset()
        f.call('app_active_di_init')
        assert f.request(6, 0x00A1, [3]) == 0
        assert f.request(6, 0x0092, [0x0081]) == 0
        f.call('task_alarm')
        feed(frame(1, valid_crc=False))
        f.call('task_alarm')
        has_startup_baseline = f.alarm('di_active_state_valid', '<B')
        assert has_startup_baseline == 0, 'an empty or corrupt UART8 stream cannot establish the baseline'
        feed(frame(initial))
        alarm_ticks(3)
        assert f.alarm('di_active_state_valid', '<B') == 1
        f.call('Modbus_RegMap_UpdateRuntime')
        assert f.register(0x012C) == (initial | 0x0200)
        assert f.register(0x0129) == 0, 'the first real UART8 frame must not create an alarm'
        feed(frame(initial ^ 1))
        alarm_ticks(2)
        f.call('Modbus_RegMap_UpdateRuntime')
        assert f.register(0x0129) == 0
        f.call('task_alarm')
        f.call('Modbus_RegMap_UpdateRuntime')
        assert f.register(0x0129) == (0x01 if initial else 0x80)

    f.reset()
    f.call('app_active_di_init')
    assert f.request(6, 0x00A1, [3]) == 0
    assert f.request(6, 0x0092, [0x0080]) == 0
    feed(frame(0), frame(1))
    alarm_ticks(3)
    f.call('Modbus_RegMap_UpdateRuntime')
    assert f.register(0x0129) == 0x80, 'two frames in one receive cycle still start from the true first frame'


CHECKS = (test_layout_config,test_sources,test_demand,test_energy_time,test_persistence_crc,test_history,
                 test_alarm_hysteresis,test_ports_and_comm_failure,test_rtc_retry,test_app_dual_iap,
                 test_register_defaults,test_latest_di_edges,test_latest_do_links_and_storage,
                 test_latest_di_first_frames,test_firmware_identity,test_buzzer_rearm,test_acquisition_recovery,
                 test_watchdog_routes,test_runtime_leds,test_internal_diagnostics,test_modbus_frames,
                 test_auto_address)
