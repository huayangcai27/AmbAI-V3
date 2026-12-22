"""项目网络采用 Konium 输出的物理端点和作用域，不以网络名作全局键。"""
from pathlib import Path
import os
import re
import json
import subprocess
from collections import Counter, defaultdict


def rail(name):
    if name.upper() in ('GND','AGND','DGND','VSS','0V'):
        return 0
    m = re.fullmatch(r'\+?(\d{1,2})(?:V(\d{1,2})|(?:\.(\d{1,2}))V?|V)', name.upper())
    if m:
        return float(m[1]+'.'+(m[2] or m[3] or '0'))


def check(graph, links):
    issues = []
    index = defaultdict(list)
    crossings = []
    for net in graph['nets']:
        pins, names = net['pins'], net['via']
        outputs = [p for p in pins if p['type']=='Output Pin']
        supplies = {i['name'] for i in names if i['kind']=='power'}
        volts = {v for v in map(rail,supplies) if v is not None}
        def label(p):
            return (p.get('instance') or p['sheet'])+' · '+p['ref']+'-'+p['pad']
        def warn(kind, text):
            issues.append(dict(level='error',kind=kind,page=' / '.join(net['sheets']),text=net['name']+' · '+text))
        if len(outputs)>1:
            warn('多输出端','、'.join(map(label,outputs)))
        if len(volts)>1:
            warn('电源标称值冲突','、'.join(sorted(supplies)))
        if len(net['sheets'])>1:
            crossings.append(dict(name=net['name'],pages=net['sheets'],
                via=sorted(set(i['sheet']+' · '+i['kind']+' '+i['name'] for i in names)),
                endpoints=[label(p)+' '+p['name'] for p in pins]))
        for p in pins:
            index[p['sheet'],p['ref'],p['pad']].append((net,p))
    for pin, rows in links.items():
        for row in rows:
            found = index.get((row['page'],row['part'],row['pad']),[])
            if len(found)!=1:
                row['direction']='多实例或未解析'
                continue
            net,own = found[0]
            row.update(direction=own['type'],projectNet=net['name'],pages=net['sheets'],
                       endpoints=[label(p)+' '+p['name']+' · '+p['type'] for p in net['pins'] if p!=own])
    kinds=Counter(m['kind'] for m in graph['messages']+issues)
    # 网格对齐只汇总，保留电气错误、端口错配及重复位号的具体来源。
    issues.extend(m for m in graph['messages'] if m['kind']!='OffGridObject')
    issues.sort(key=lambda i: (i['level']!='error',i['kind']))
    return dict(mode=graph['scope'],netCount=len(graph['nets']),crossings=crossings,counts=kinds,
                issues=issues[:600],issueCount=len(issues))


def compile_pages(files, mode, cli, links, store, reports, key, save):
    if not files:
        return None
    if mode not in (0,1,2,3):
        raise ValueError('请选择已支持的网络作用域。')
    home=Path(os.environ.get('AMBAI_KONIUM_HOME',cli.parents[2] if len(cli.parents)>2 else cli.parent))
    if not (home/'src/model/compile.ts').is_file():
        return None
    if len({Path(f).name.casefold() for f in files})!=len(files):
        raise ValueError('不同目录存在重名图纸，无法唯一解析层次引用。')
    bridge=Path(__file__).with_name('konium.cjs')
    # 缓存只保存解析数据，改页、引擎变更或切换作用域时重新编译完整连通图。
    engine=[(p.relative_to(home).as_posix(),p.stat().st_size,p.stat().st_mtime_ns)
            for p in sorted((home/'src').rglob('*.ts'))]
    cache=store/(key([engine,bridge.read_text('utf8'),mode,[(p['name'],p['hash']) for p in reports]])+'.network')
    if cache.exists():
        graph=json.loads(cache.read_text('utf8'))
    else:
        proc=subprocess.run(['node',str(bridge),str(home),str(mode),*files],cwd=bridge.parent,
                            timeout=50,capture_output=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        if proc.returncode:
            raise ValueError('Konium 项目编译失败，请核对本机源码、Node、esbuild 及所选图纸。单页缓存不能代表跨页结果。')
        graph=json.loads(proc.stdout)
        save(cache,graph)
    for page in reports:
        if not page['components'] and page['name'] not in graph['hierarchy']:
            raise ValueError(page['name']+' 未解析到器件或层次端口，请核对图纸。')
    return check(graph,links)
