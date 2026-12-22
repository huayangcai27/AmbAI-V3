"""离线创建。预览与落盘使用同一份文件计划，不继承项目脚本、会话或身份。"""
from pathlib import Path
import hashlib
import json
import re
import tempfile
import uuid
from xml.sax.saxutils import escape
import project
import pack_catalog
import recipe

BASE = Path(__file__).parent / 'platforms/f423'
CHIPS = {'AT32F423RCT7': 'LQFP64', 'AT32F423CCT7': 'LQFP48'}
PACK = 'ArteryTek.AT32F423_DFP.2.0.9'


def template(name):
    return (BASE / name).read_text('utf8').rstrip() + '\n'


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, indent=2) + '\n'


def field(value):
    if not re.fullmatch(r'[\w\u4e00-\u9fff-]{1,40}', value) or '_' in value or re.fullmatch(
            r'CON|PRN|AUX|NUL|COM\d|LPT\d', value, re.I):
        raise ValueError('型号和描述只用汉字、字母、数字或短横线，不能使用设备保留名。')
    return value


def ver(text):
    if not re.fullmatch('[VT](0|[1-9][0-9]{0,4})', text) or int(text[1:]) > 32767:
        raise ValueError('版本应为 V 或 T 加 0 至 32767，例如 V100。')
    return int(text[1:]) | (0x8000 if text.startswith('T') else 0)


def components(root):
    # 只列举可独立复用的自研源码，明确排除启动、版本、工程和客户资料。
    return sorted(n for n in project.walk(root) if re.fullmatch(
        r'(App|Iap)/(common|protocol|bsp|drv|task|app)/[A-Za-z0-9_-]+\.[ch]', n, re.I))


def plan(a):
    chip, code = a['chip'], a['code']
    if chip in CHIPS and a.get('stamp'):
        raise ValueError('内置模板不能使用外部器件描述，请重新选择芯片。')
    profile = None if chip in CHIPS else pack_catalog.resolve(a)
    capacity = profile['flash'] if profile else 0x40000
    ram = profile['ram'] if profile else 0xC000
    pack = profile['pack'] if profile else PACK
    package = CHIPS.get(chip,'封装待核实')
    if profile and a['roles']!='app':
        raise ValueError('新器件须先用单 APP 核对布局。尚未登记该器件的擦除边界与升级分区。')
    if not re.fullmatch('[1-9][0-9]{0,4}', code) or int(code) > 65535:
        raise ValueError('编号范围为 1 至 65535。')
    model, description = field(a['model']), field(a['description'])
    roles = {'pair': ['app', 'iap'], 'app': ['app'], 'iap': ['iap']}[a['roles']]
    modules=set(a.get('modules',[]))
    if modules and 'app' not in roles:
        raise ValueError('所选组件需要 APP。')
    if a.get('mature') and not a.get('source'):
        raise ValueError('请先选择完整 IAP 来源。')
    chain = a['chain']
    if chain != 'AC5':
        raise ValueError('新工程仅支持 Keil AC5 构建，GCC 工具链已移除。')
    gcc, ac5 = False, True
    initial = a.get('app', '')
    app_version = ver(initial) if 'app' in roles else None
    series = 'IAP' if app_version is None else (initial[:-2] + 'xx' if len(initial) > 3 else initial)
    folder = '_'.join([code, model, chip, description, series])
    boot, gap = (int(a[k]) * 1024 for k in ('boot', 'gap'))
    if roles == ['app']:
        boot = gap = 0
    if (boot < 0 or gap < 0 or ('iap' in roles and boot < 2048) or
            (boot + gap) >= capacity or boot % 2048 or gap % 2048):
        raise ValueError('IAP 和预留区按 2 KiB 对齐，总量须小于 256 KiB。')
    flash = 0x08000000
    layout = {'app': (flash + boot + gap, capacity - boot - gap), 'iap': (flash, boot)}
    files, targets, configs, builds = {}, [], [], []
    meta = dict(model=model, chip=chip, description=description)
    if a.get('board'):
        meta['hardware_version'] = field(a['board'])
    manifest = dict(schema_version=2, project_id=str(uuid.UUID(a['id'])), name=model, product=meta,
                    firmware_targets=targets)
    if a.get('source'):
        source = Path(a['source']).resolve(strict=True)
        allowed = set(components(source))
        if (not a.get('files') and not a.get('mature')) or not set(a['files']) <= allowed:
            raise ValueError('请逐项选取要继承的组件。')
        if source.name.startswith(code + '_') or any(
                json.loads(f.read_text('utf-8-sig')).get('project_id') == manifest['project_id']
                for f in source.glob('*.ambaiproj') if not f.is_symlink()):
            raise ValueError('派生需要新编号和独立身份。')
        if a.get('origin') == 'derive' or a.get('mature'):
            from standard import inspect_standard
            firmware = inspect_standard({'entry':str(source)})['firmware']
            if any(int(code) in (f.get('buildCode'),f.get('code')) for f in firmware):
                raise ValueError('来源工程已使用此编号，请更换。')
        for name in a.get('files',[]):
            if name.split('/')[0].lower() not in roles:
                raise ValueError('选择的组件不属于新固件。')
            data = project.checked(source, name).read_bytes()
            if re.search(rb'\b(SOFTWARE_CODE|SOFTWARE_VERSION|FW_DEVELOPMENT_NUMBER)\b', data):
                raise ValueError(name + ' 含旧产品标识，须先独立适配。')
            files[name] = data
    ref = recipe.iap(a,source,files) if a.get('mature') else None
    for i, role in enumerate(roles):
        part = role.capitalize()
        start, size = layout[role]
        start_s, size_s = f'0x{start:08X}', f'0x{size:X}'
        def write(name, text):
            if any(k.casefold()==(part+'/'+name).casefold() for k in files):
                raise ValueError('组件文件冲突 · '+name)
            files[part + '/' + name] = text.replace('\n', '\r\n').encode('gbk')
        if ref and role=='iap' and not gcc:
            uv = next(k for k in files if k.endswith('.uvprojx') and k.startswith('Iap/'))
            targets.append(dict(role='iap',project=uv,target=ref['target'],primary=True,release=True))
            continue
        if ref and role=='iap':
            root+='elseif(FIRMWARE_ROLE STREQUAL "iap")\n  add_subdirectory("Iap" iap)\n'
            targets.extend([dict(role='iap',project='CMakePresets.json',target='iap',preset='iap'),
                            dict(role='iap',project=next(k for k in files if k.endswith('.uvprojx') and k.startswith('Iap/')),
                                 target=ref['target'],primary=True,release=True)])
            configs.append(dict(name=role,generator='Ninja',binaryDir='${sourceDir}/.ambai/build/iap/gcc',
                toolchainFile='${sourceDir}/cmake/arm-none-eabi.cmake',cacheVariables=dict(FIRMWARE_ROLE=role)))
            builds.append(dict(name=role,configurePreset=role,targets=[role],vendor={'ambai/firmware/1.0':dict(
                role=role,device=chip,pack=pack,flash_origin=start,flash_length=size)}))
            continue
        version_line = f'#define SOFTWARE_VERSION 0x{app_version:04X}\n' if role == 'app' else ''
        write('user/Version.h', f'#ifndef VERSION_H\n#define VERSION_H\n\n#define SOFTWARE_CODE {code}\n'
              f'{version_line}\n#endif\n')
        tick = role == 'app' and a.get('periodic', True)
        body = '''    /* 只轮询内核计数器。节拍按复位时钟计数，未标定实际毫秒。 */
    volatile unsigned long *timer = (volatile unsigned long *)0xE000E010UL;
    timer[1] = 7999UL;
    timer[2] = 0;
    timer[0] = 5;
    for (;;) {
        if (timer[0] & (1UL << 16)) {
            task();
        }
    }''' if tick else '    for (;;) {\n        task();\n    }'
        inc = '#ifndef INCLUDE_H\n#define INCLUDE_H\n#include "Version.h"\n'
        use_rtos=role=='app' and 'rtos' in modules
        crc=a.get('crc') or (role=='app' and modules.intersection(('master','slave')))
        if role=='app':
            inc+=recipe.app(a,files,write,profile)
        if crc:
            inc += '#include "../common/Amb_crc.h"\n'
        write('user/Include.h', inc + '#endif\n')
        write('user/Main.c', '''#include "Include.h"

static void task(void)
{
    /* 基础框架，未接入产品外设和升级协议。 */
}

''' + (recipe.TASK if use_rtos else '') + '''int main(void)
{
''' + (recipe.START if use_rtos else body) + '\n}\n')
        groups = {'user': ['user/Main.c', 'user/Include.h', 'user/Version.h']}
        for name in list(files):
            if name.startswith(part + '/') and not name.startswith(part + '/user/'):
                groups.setdefault(name.split('/')[1], []).append(name.split('/', 1)[1])
        if crc:
            if any(f.lower().endswith(('/common/amb_crc.c','/common/amb_crc.h')) for f in files if f.startswith(part+'/')):
                raise ValueError('CRC 组件文件冲突。')
            write('common/Amb_crc.h', '#ifndef AMB_CRC_H\n#define AMB_CRC_H\n'
                  'unsigned short AmbCrc16(const unsigned char *data, unsigned int count);\n#endif\n')
            write('common/Amb_crc.c', '''#include "../user/Include.h"

/* Modbus CRC16，多项式 0xA001，返回主机整数值。 */
unsigned short AmbCrc16(const unsigned char *data, unsigned int count)
{
    unsigned int crc = 0xffff, i;
    while (count--) {
        crc ^= *data++;
        for (i = 0; i < 8; i++) {
            if (crc & 1U) crc = (crc >> 1) ^ 0xa001;
            else crc >>= 1;
        }
    }
    return (unsigned short)crc;
}
''')
            groups.setdefault('common', []).extend(['common/Amb_crc.c','common/Amb_crc.h'])
        if gcc:
            targets.append(dict(role=role, project='CMakePresets.json', target=role, preset=role,
                                primary=True, release=True))
            root += ('elseif' if i else 'if') + f'(FIRMWARE_ROLE STREQUAL "{role}")\n  add_subdirectory("{part}" {role})\n'
            configs.append(dict(name=role, generator='Ninja', binaryDir='${sourceDir}/.ambai/build/'+role+'/gcc',
                                toolchainFile='${sourceDir}/cmake/arm-none-eabi.cmake',
                                cacheVariables=dict(FIRMWARE_ROLE=role)))
            builds.append(dict(name=role, configurePreset=role, targets=[role],
                               vendor={'ambai/firmware/1.0':dict(role=role, device=chip, pack=pack,
                                                                flash_origin=start, flash_length=size)}))
            files[f'cmake/{role}.ld'] = template('layout.txt').replace('@START@', start_s).replace('@SIZE@', size_s).replace('0xC000',hex(ram))
            startup=template('startup-gcc.txt').replace('cortex-m4',profile['core'].lower() if profile else 'cortex-m4')
            startup=recipe.reset(startup,True,start_s,not profile or profile['fp'])
            write('project/startup.s',recipe.vector(startup,True) if use_rtos else startup)
            gg,includes=recipe.groups_for(groups,True)
            gg['project']=['project/startup.s']
            def paths(items):
                return '\n'.join('  "' + k + '"' for k in items)
            child = f'add_executable({role}\n' + paths(sum(gg.values(), [])) + '\n)\n'
            for group, entries in gg.items():
                child += f'source_group("{group}" FILES\n' + paths(entries) + '\n)\n'
            child += f'target_include_directories({role} PRIVATE\n' + paths(includes) + '\n)\n'
            child += f'target_compile_definitions({role} PRIVATE {chip})\n'
            files[part + '/CMakeLists.txt'] = child + 'firmware_image(' + role + ' "${CMAKE_SOURCE_DIR}/cmake/'+role+'.ld")\n'
        if ac5:
            uv = f'{part}/project/{role}.uvprojx'
            targets.append(dict(role=role, project=uv, target=role, primary=not gcc, release=not gcc))
            startup=recipe.reset(template('startup-keil.txt'),False,start_s,not profile or profile['fp'])
            write('project/boot.s',recipe.vector(startup,False) if use_rtos else startup)
            write('project/layout.sct', f'LR_ROM {start_s} {size_s} {{\n  ER_ROM {start_s} {size_s} {{\n'
                  '    *.o (RESET, +First)\n    *(InRoot$$Sections)\n    .ANY (+RO)\n  }\n'
                  '  RW_RAM 0x20000000 ' + hex(ram) + ' {\n    .ANY (+RW +ZI)\n  }\n}\n')
            xml = ''
            kg,includes=recipe.groups_for(groups,False)
            for group, names in dict(kg, project=['project/boot.s']).items():
                xml += f'<Group><GroupName>{group}</GroupName><Files>'
                for name in names:
                    kind = {'.c': 1, '.s': 2, '.h': 5}[Path(name).suffix.lower()]
                    xml += f'<File><FileName>{Path(name).name}</FileName><FileType>{kind}</FileType><FilePath>..\\' + name.replace('/', '\\') + '</FilePath></File>'
                xml += '</Files></Group>'
            files[uv] = template('keil.txt').format(role=role, chip=chip, start=start_s, length=size_s, groups=xml).replace(
                r'<IncludePath>..\user</IncludePath>', '<IncludePath>' + ';'.join('..\\'+g.replace('/','\\') for g in includes) + '</IncludePath>')
            files[uv]=files[uv].replace('0xC000',hex(ram))
            if profile:
                files[uv]=(files[uv].replace(PACK,pack).replace('>ArteryTek<','>'+escape(profile['vendor'])+'<')
                           .replace('>-'+chip+'<','>'+profile['device']+'<').replace('Cortex-M4',profile['core']))
                if not profile['fp']:
                    files[uv]=files[uv].replace(' FPU2','').replace('<RvdsVP>2','<RvdsVP>0')
    if gcc:
        files['CMakePresets.json'] = encode(dict(version=3, configurePresets=configs, buildPresets=builds))
        files['cmake/arm-none-eabi.cmake'] = template('arm-none-eabi.cmake')
        if profile and not profile['fp']:
            files['cmake/arm-none-eabi.cmake']=files['cmake/arm-none-eabi.cmake'].replace(
                'cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard',profile['core'].lower()+' -mthumb -mfloat-abi=soft')
        files['CMakeLists.txt'] = root + 'else()\n  message(FATAL_ERROR "Unknown firmware role")\nendif()\n'
    files[model + '.ambaiproj'] = encode(manifest)
    if profile:
        files['Docs/Device.json']=encode(profile)
    files['Docs/README.md'] = ('# ' + model + '\n\n组件框架 v2 · ' + chip + ' · ' + package +
        '\n\n新生成的 APP 使用复位时钟，未启用板级外设。' +
        ('参考 IAP 的协议、存储、编号和跳转仍按原产品，禁止直接发布。' if ref else 'IAP 如存在仅为空白入口，尚无跳转和升级逻辑。') +
        '\n\n所选 APP 组件：' + ('、'.join(sorted(modules)) or '基础框架') + '。组件须接入应用任务与板级驱动。' +
        '继承文件须单独检查客户信息、依赖与接口。构建后再评估板级调试、时基和存储分区。\n')
    data = {k: b.encode() if isinstance(b, str) else b for k, b in files.items()}
    digest = hashlib.sha256(encode({k: hashlib.sha256(data[k]).hexdigest() for k in sorted(data)}).encode()).hexdigest()
    return data, dict(folder=folder, files=sorted(data), digest=digest, package=package, pack=pack,
                      partitions=[f'{k.upper()}  0x{layout[k][0]:08X} · {layout[k][1]//1024} KiB' for k in roles])


def run(a):
    if a.get('catalog'):
        return pack_catalog.catalog(a.get('extraPack'))
    if a.get('list'):
        return components(Path(a['source']))
    data, result = plan(a)
    if 'parent' not in a:
        return result
    parent = Path(a['parent']).resolve(strict=True)
    dest = parent / result['folder']
    if a.get('digest') != result['digest'] or dest.exists() or dest.is_symlink() or dest.is_junction():
        raise ValueError('预览已失效或目录已存在，请重新核对。')
    if a.get('source') and parent.is_relative_to(Path(a['source']).resolve()):
        raise ValueError('新产品必须位于来源工程之外。')
    with tempfile.TemporaryDirectory(dir=parent, prefix='ambai-') as tmp:
        stage = Path(tmp) / dest.name
        for name, body in data.items():
            out = stage / name
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(body)
        check = project.inspect({'entry': str(stage)})
        if check['issues'] or check['uid'] != a['id'] or len(check['targets']) != len(json.loads(data[a['model']+'.ambaiproj'])['firmware_targets']):
            raise ValueError('目标解析失败。' + ' '.join(check['issues']))
        stage.rename(dest)
    return dict(result, entry=str(dest / (a['model']+'.ambaiproj')))
