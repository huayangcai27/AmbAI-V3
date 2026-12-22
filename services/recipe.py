"""按已选择的组件准备工程输入。硬件绑定由具体产品提供。"""
import hashlib
import os
import json
from pathlib import Path
import project

BASE = Path(__file__).parent / 'platforms/f423'


def iap(a, source, files):
    row=json.loads((BASE/'iap-lock.json').read_text('utf8')).get(a['chip'])
    if not row or a['roles']!='pair' or a['chain'] not in ('both','AC5'):
        raise ValueError('整体引用要求 APP + IAP、Keil AC5和已登记的 AT32F423 型号。')
    if int(a['boot'])!=row['boot'] or int(a['gap'])!=row['gap']:
        raise ValueError(f"原 IAP 要求 {row['boot']} KiB 引导区和 {row['gap']} KiB 预留区。")
    if any(k.lower().startswith('iap/') for k in files):
        raise ValueError('整体引用不能混入单独选取的 IAP 文件。')
    # 只信任随应用登记的基准文件，包括原链接配置和原生工程。
    for k,digest in row['files'].items():
        src=project.checked(source,k)
        if not src.is_file() or src.stat().st_size>8*1024*1024:
            raise ValueError('缺少完整 IAP 来源或型号不同 · '+k)
        data=src.read_bytes()
        if hashlib.sha256(data).hexdigest()!=digest:
            raise ValueError('来源与已核对 IAP 不一致 · '+k)
        if k.startswith('Iap/') or k in ('cmake/iap.ld','CMakeLists.txt'):
            if a["chain"]=="AC5" and (not k.startswith("Iap/") or k.endswith("CMakeLists.txt")):
                continue
            files[k]=data
    files['Docs/IapReference.json']=json.dumps(row,indent=2)
    return row


def rtos(a,files,write,profile):
    if profile and not profile['fp']:
        raise ValueError('该 FreeRTOS 移植层需要 Cortex-M4F。')
    hz=a.get('cpuHz','')
    if not str(hz).isdigit() or not 100000<=int(hz)<=500000000 or int(hz)%1000:
        raise ValueError('请填写实际内核频率（Hz），须能整分为 1 kHz 节拍。')
    installed=Path(os.environ.get('CMSIS_PACK_ROOT',Path.home()/'AppData/Local/Arm/Packs'))
    base=installed/'ARM/CMSIS-FreeRTOS/10.3.1'
    src=base/'Source'
    def copy(path,out):
        if not path.is_file():
            raise ValueError('缺少本机 ARM CMSIS-FreeRTOS 10.3.1 文件 · '+path.name)
        files['App/rtos/'+out]=path.read_bytes()
    for name in ['tasks.c','list.c','queue.c','portable/MemMang/heap_4.c']:
        copy(src/name,Path(name).name)
    copy(base/'License/license.txt','license.txt')
    for name in ['FreeRTOS.h','task.h','portable.h','projdefs.h','queue.h','list.h','mpu_wrappers.h',
                 'stack_macros.h','deprecated_definitions.h','semphr.h','timers.h','event_groups.h','message_buffer.h','stream_buffer.h']:
        copy(src/'include'/name,'include/'+name)
    for port,skip in [('GCC','AC5'),('RVDS','GCC')]:
        if a['chain']!=skip:
            for name in ('port.c','portmacro.h'):
                copy(src/'portable'/port/'ARM_CM4F'/name,port+'/'+name)
    write('rtos/include/FreeRTOSConfig.h',f'''#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#define configUSE_PREEMPTION 1
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 0
#define configCPU_CLOCK_HZ {int(hz)}UL
#define configTICK_RATE_HZ 1000U
#define configMAX_PRIORITIES 5
#define configMINIMAL_STACK_SIZE 128
#define configTOTAL_HEAP_SIZE 4096U
#define configMAX_TASK_NAME_LEN 12
#define configUSE_16_BIT_TICKS 0
#define configUSE_MUTEXES 1
#define configUSE_CO_ROUTINES 0
#define configMAX_CO_ROUTINE_PRIORITIES 1
#define configKERNEL_INTERRUPT_PRIORITY 255
#define configMAX_SYSCALL_INTERRUPT_PRIORITY 128
#define INCLUDE_vTaskDelay 1
#define INCLUDE_vTaskSuspend 1
#define INCLUDE_vTaskDelete 0
#define INCLUDE_vTaskPrioritySet 0
#define INCLUDE_uxTaskPriorityGet 0
#define INCLUDE_vTaskDelayUntil 0
#define INCLUDE_xTaskGetSchedulerState 0
#endif
''')


def reset(text,gcc,start,fp):
    # APP 可能位于 IAP 之后。进入 C 运行库前先指向本镜像的向量表。
    lines=['LDR r0, =0xE000ED08','LDR r1, ='+start,'STR r1, [r0]']
    if fp:
        lines+=['LDR r0, =0xE000ED88','LDR r1, [r0]','ORR r1, r1, #0x00F00000','STR r1, [r0]']
    lines+=['DSB','ISB']
    anchor='Reset_Handler:\n' if gcc else '        IMPORT __main\n'
    return text.replace(anchor,anchor+''.join('        '+line+'\n' for line in lines))


def vector(text,gcc):
    handlers=['vPortSVCHandler','xPortPendSVHandler','xPortSysTickHandler']
    entries=['trap']*9+[handlers[0],'trap','trap',*handlers[1:]]
    if gcc:
        return text.replace('.rept 126',''.join('.word '+h+'\n' for h in entries)+'.rept 112')
    return text.replace('        GBLA n',''.join('        IMPORT '+h+'\n' for h in handlers)
                        +'        DCD '+', '.join(entries)+'\n        GBLA n').replace('SETA 126','SETA 112')


def groups_for(groups,gcc):
    items=dict(groups)
    inc=list(groups)
    if 'rtos' in groups:
        excluded='rtos/RVDS/' if gcc else 'rtos/GCC/'
        items['rtos']=[k for k in groups['rtos'] if not k.startswith(excluded) and not k.endswith('.txt')]
        inc.extend(['rtos/include','rtos/GCC' if gcc else 'rtos/RVDS'])
    return items,inc


TASK='''static void RunTask(void *arg)
{
    (void)arg;
    for (;;) {
        task();
        vTaskDelay(1U);
    }
}

'''
START='''    if (xTaskCreate(RunTask, "App", 256, 0, 1, 0) == pdPASS) {
        vTaskStartScheduler();
    }
    for (;;) { /* 任务或调度器创建失败 */ }'''


def app(a,files,write,profile):
    mods=set(a.get('modules',[]))
    if 'rtos' in mods:
        rtos(a,files,write,profile)
    inc=''
    for module in sorted(mods-{'rtos'}):
        if module not in ('fifo','master','slave','storage','watchdog','log','upgrade'):
            raise ValueError('无法识别的 APP 组件。')
        folder='protocol' if module in ('master','slave','upgrade') else 'common'
        path=folder+'/Amb_'+module
        header,body=(BASE/(module+'.txt')).read_text('utf8').split('\n---\n')
        guard='AMB_'+module.upper()+'_H'
        write(path+'.h','#ifndef '+guard+'\n#define '+guard+'\n'+header+'\n#endif\n')
        write(path+'.c','#include "../user/Include.h"\n\n'+body)
        inc+='#include "../'+path+'.h"\n'
    if 'rtos' in mods:
        inc+='#include "FreeRTOS.h"\n#include "task.h"\n'
    return inc
