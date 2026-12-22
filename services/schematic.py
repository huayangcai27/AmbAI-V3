"""Konium 只解析工程内的上传副本。缓存和人工确认保存在本机。"""
from sheet_archive import read_archive, upload
from pathlib import Path
import json
import re
import hashlib
import subprocess
import os
import uuid
import project
from electrical import compile_pages


def digest(data):
    return hashlib.sha256(data).hexdigest()


def key(obj):
    return digest(json.dumps(obj, sort_keys=True).encode())


def save(path, data):
    tmp = path.with_name(str(uuid.uuid4()) + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False), 'utf8')
    os.replace(tmp, path)


def parse(file, cli, script):
    proc = subprocess.run(['node', str(cli), 'run', str(file), str(script)], cwd=cli.parent,
                          capture_output=True, timeout=40, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if proc.returncode:
        raise ValueError(file.name + ' 无法解析。请核对 Konium、Node 和图纸格式。')
    parts, nets = {}, []
    for line in proc.stdout.decode('utf8').splitlines():
        if line.startswith('COMP '):
            name, comment, package, lib = json.loads(line[5:])
            parts.setdefault(name, []).append([comment, package, lib])
        if line.startswith('NET '):
            nets.append(json.loads(line[4:]))
    return dict(parts=parts, nets=nets)


def gpio_evidence(name,text,refs):
    """只解析本文件可唯一确定的 GPIO 参数，不合并条件编译的不同候选。"""
    clean=re.sub(r'/\*.*?\*/|//[^\n]*',lambda m:'\n'*m[0].count('\n'),text,flags=re.S)
    definitions={}
    for key,value in re.findall(r'^[ \t]*#[ \t]*define[ \t]+(\w+)[ \t]+\(?[ \t]*(GPIO\w+)\b',clean,re.M):
        definitions.setdefault(key,set()).add(value)
    def resolve(s):
        token=s.strip().strip('()').strip()
        values=definitions.get(token,{token})
        return next(iter(values)) if len(values)==1 else ''
    def record(port,pin,signal,where,uses):
        p=re.fullmatch(r'GPIO([A-H])',resolve(port))
        n=re.fullmatch(r'GPIO_PINS?_(?:SOURCE)?(1[0-5]|[0-9])',resolve(pin))
        if p and n:
            refs.setdefault('P'+p[1]+n[1],[]).append(dict(signal=signal,port=where,pin=where,uses=uses))
    state={}
    for match in re.finditer(r'[{}]|(?:\b\w+\.gpio_(?:mode|pins)\s*=|\bgpio_(?:init|pin_mux_config|default_para_init)\s*\()[^;{}]*;',clean):
        raw=match[0]
        if raw in ('{','}'):
            state.clear()
            continue
        code=' '.join(raw.split())
        where=name+':'+str(clean.count('\n',0,match.start())+1)
        evidence=where+'  '+code[:160]
        field=re.fullmatch(r'(\w+)\.gpio_(mode|pins)\s*=\s*(.+);',code)
        if field:
            state.setdefault(field[1],{})[field[2]]=(field[3],evidence)
            continue
        call=re.fullmatch(r'gpio_(\w+)\s*\((.*)\)\s*;',code)
        if not call:
            continue
        args=[s.strip() for s in call[2].split(',')]
        if call[1]=='pin_mux_config' and len(args)==3:
            record(args[0],args[1],'复用候选 · '+resolve(args[2]),where,[evidence])
        elif call[1]=='default_para_init':
            state.pop(args[0].lstrip('&').strip(),None)
        elif call[1]=='init' and len(args)==2:
            row=state.get(args[1].lstrip('&').strip(),{})
            if 'pins' in row and 'mode' in row:
                mode=resolve(row['mode'][0])
                if re.fullmatch(r'GPIO_MODE_\w+',mode):
                    for bit in row['pins'][0].split('|'):
                        record(args[0],bit,'初始化候选 · '+mode,where,[row['pins'][1],row['mode'][1],evidence])


def scan_source(root, role):
    port = re.compile(r'^\s*#\s*define\s+(\w+?)_(?:GPIO_)?PORT\s+\(?GPIO([A-H])\b')
    pin = re.compile(r'^\s*#\s*define\s+(\w+?)_(?:GPIO_)?PIN\s+\(?GPIO_PINS?_(\d+)\b')
    macro = re.compile(r'^\s*#\s*define\s+(\w+)\s+(0x[0-9a-fA-F]+|\d+)[ULul]*\s*(?://.*|/\*.*\*/)?$')
    refs, params, uses, direct = {}, [], {}, {}
    for name in sorted(project.walk(root)):
        if not re.match(role+r'/(?:user|app|bsp|drv|common|task|protocol)/.+\.[ch]$', name, re.I):
            continue
        file = project.checked(root, name)
        ports, pins = {}, {}
        text=project.read(file)
        if name.lower().endswith('.c'):
            gpio_evidence(name,text,refs)
        for n, line in enumerate(text.splitlines(), 1):
            where = f'{name}:{n}'
            m = port.match(line)
            if m:
                ports[m[1]] = (m[2], where)
            m = pin.match(line)
            if m:
                pins[m[1]] = (m[2], where)
            m = macro.match(line)
            if m and name.lower().endswith('.h') and not re.search('VERSION|SOFTWARE_CODE|FIRMWARE_', m[1]):
                params.append(dict(name=m[1], value=m[2], where=where, line=line.strip()[:180]))
            if name.lower().endswith('.c'):
                call = re.search(r'\b(gpio_\w+)\(\s*GPIO([A-H])\s*,\s*GPIO_PINS?_(\d+)\b', line.split('//')[0])
                if call:
                    direct.setdefault('P'+call[2]+call[3], []).append(where + '  ' + line.strip()[:120])
                for token in re.findall(r'\b(\w+?)_(?:GPIO_)?(?:PORT|PIN)\b', line):
                    uses.setdefault(token, []).append(where + '  ' + line.strip()[:120])
        for signal in sorted(ports.keys() & pins.keys()):
            k = 'P' + ports[signal][0] + pins[signal][0]
            refs.setdefault(k, []).append(dict(signal=signal, port=ports[signal][1], pin=pins[signal][1]))
    for rows in refs.values():
        for row in rows:
            row.setdefault('uses',list(dict.fromkeys(uses.get(row['signal'], [])))[:12])
    for pin, hits in direct.items():
        refs.setdefault(pin, []).append(dict(signal='直接调用', port=hits[0].split('  ')[0],
                                              pin=hits[0].split('  ')[0], uses=hits[:12]))
    return refs, params


def run(a):
    root = Path(a['root']).resolve(strict=True)
    p = project.inspect(dict(entry=a['entry']))
    if p['uid'] != a['uid'] or Path(p['root']) != root:
        raise ValueError('请重新打开工程。')
    active, = [t for t in p['targets'] if t['id'] == a['active']]
    role, = [b['role'] for b in p['product']['bindings'] if b['targetId'] == a['active']]
    chip = active['device']
    store = Path(a['store']) / 'hardware'
    store.mkdir(parents=True, exist_ok=True)
    config = store/'sheets.json'
    old = json.loads(config.read_text('utf8')) if config.is_file() else {}
    legacy = bool(old.pop('files', None))

    def analyze(files, revision):
        return _analyze(a, root, role, chip, store, old, files, revision)

    if 'files' in a:
        result = upload(root, a['files'], (a.get('revision') or '').strip(), analyze)
    else:
        try:
            archive = read_archive(root)
        except (ValueError, OSError, RuntimeError) as exc:
            raise ValueError('原理图归档异常，请重新上传整套 .SchDoc。') from exc
        result = (analyze(archive[1], archive[0]['revision']) if archive
                  else analyze([], p['product'].get('hardwareVersion')))
        if legacy and not archive:
            result['warnings'].append('旧版图纸关联已停用，请重新上传 .SchDoc。')
    if 'files' in a or a.get('confirm') or 'mode' in a:
        save(config, dict(known=old.get('known', {}), mode=result['mode']))
    return result


def _analyze(a, root, role, chip, store, old, files, revision):
    reports, links, warnings = [], {}, []
    script = Path(__file__).with_name('sheet.js')
    cli = Path(os.environ.get('AMBAI_KONIUM_CLI', Path.home()/'Desktop/Dev_tools/Konium-Designer/dist/download/konium-cli.mjs'))
    if files and not cli.is_file():
        raise ValueError('未安装 Konium CLI。可用 AMBAI_KONIUM_CLI 指向本机 konium-cli.mjs。')
    engine = key([digest(cli.read_bytes()), digest(script.read_bytes())]) if files else ''
    for name in files:
        f = Path(name)
        if f.suffix.lower() != '.schdoc' or not f.is_file() or f.is_symlink() or f.resolve() != f:
            raise ValueError(f.name + ' 失效，请重新上传整套原理图。')
        before = digest(f.read_bytes())
        cache = store/(key([before, engine]) + '.json')
        hit = cache.is_file()
        page = json.loads(cache.read_text('utf8')) if hit else parse(f, cli, script)
        if before != digest(f.read_bytes()):
            raise ValueError(f.name + ' 读取期间发生变化。')
        if not hit:
            save(cache, page)
        parts = page['parts']
        mcus = [ref for ref, values in parts.items() if any(chip and chip.upper() in
                [str(row[0]).upper(), str(row[2]).upper()] for row in values)]
        reports.append(dict(name=f.name, hash=before, cached=hit, components=sum(map(len,parts.values())),
                            nets=len(page['nets']), mcus=mcus))
        for net, pins in page['nets']:
            for ref, number, function in pins:
                if ref not in mcus:
                    continue
                m = re.search(r'\bP[A-H](?:1[0-5]|[0-9])\b', function or '')
                k = m[0] if m else f'{ref}.{number}'
                neighbors = [str(c)+'-'+str(idx) for c, idx, _ in pins if c != ref]
                links.setdefault(k, []).append(dict(page=f.name, net=net, part=ref, pad=number,
                    function=function, package=parts[ref][0][1], neighbors=neighbors))
    if files and not links:
        warnings.append('没有与目标型号一致的 MCU 端点。请核对芯片与页组。')
    mode = a.get('mode',old.get('mode',0))
    graph = compile_pages(files,mode,cli,links,store,reports,key,save)
    if files and not graph:
        if any(not page['components'] for page in reports):
            raise ValueError('存在无器件的图纸，需通过 Konium 项目编译确认层次入口。')
        warnings.append('未找到本机 Konium 源模块，仅显示单页结果，未执行跨页检查。')
    if any(digest(Path(f).read_bytes())!=item['hash'] for f,item in zip(files,reports)):
        raise ValueError('编译期间图纸发生变化，请重新检查。')
    refs, params = scan_source(root, role)
    rows = []
    known = old.setdefault('known', {})
    sheets = [(page['name'], page['hash']) for page in reports]
    for pin in sorted(links.keys() | refs.keys()):
        pads, source = links.get(pin, []), refs.get(pin, [])
        state = '仅源码' if not pads else '仅图纸' if not source else '同引脚，待核对'
        if len(pads) > 1 or len(source) > 1:
            state = '多处占用，核对复用'
        modes={s['signal'] for s in source if s['signal'].startswith('初始化候选')}
        if len(modes)>1:
            state='方向候选不同，请核实编译条件'
        if any(s.endswith('GPIO_MODE_OUTPUT') for s in modes) and any(
                p.get('direction')=='Input Pin' or any(e.endswith(' · Output Pin') for e in p.get('endpoints',[])) for p in pads):
            state='可能存在输出方向冲突'
            if graph:
                graph['issueCount']+=1
                graph['counts']['方向待核实']+=1
                graph['issues'].insert(0,dict(kind='方向待核实',level='warn',page=pin,
                    text='输出初始化候选与图纸方向可能冲突，请核实条件编译与实际引脚方向。'))
        row = dict(pin=pin, pads=pads, refs=source, state=state)
        signature = key([a['uid'], a['active'], role, chip, revision, sheets, mode, row])
        rows.append(dict(row, id=signature, confirmed=signature in known))
    if graph:
        graph['issues']=graph['issues'][:600]
    if a.get('confirm'):
        chosen, = [row for row in rows if row['id'] == a['confirm']]
        if not chosen['refs'] or not chosen['pads']:
            raise ValueError('缺少双侧证据。')
        known[chosen['id']] = True
        chosen['confirmed'] = True
    return dict(pages=reports,role=role,revision=revision,chip=chip,rows=rows,params=params,
                warnings=warnings,mode=mode,network=graph)
