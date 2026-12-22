"""只读本机已解压 DFP。继承 family/subFamily/device/variant 中的处理器与内存声明。"""
import hashlib
import os
import re
from pathlib import Path
import xml.etree.ElementTree as ET


def paths(extra=None):
    installed = Path(os.environ.get('CMSIS_PACK_ROOT',Path.home()/'AppData/Local/Arm/Packs'))
    roots = [installed]
    if extra:
        roots.insert(0,Path(extra))
    for base in roots:
        if base.is_file():
            yield base
            continue
        if not base.is_dir():
            continue
        for pattern in ('*.pdsc','*/*/*/*.pdsc'):
            for f in sorted(base.glob(pattern)):
                if not f.relative_to(base).parts[0].startswith('.') and not f.is_symlink():
                    yield f


def describe(file):
    if file.suffix.lower()!='.pdsc' or file.stat().st_size>12*1024*1024:
        return
    data=file.read_bytes()
    if b'<!ENTITY' in data:
        return
    doc=ET.fromstring(data)
    for element in doc.iter():
        element.tag=element.tag.split('}')[-1]
    release=doc.find('releases/release')
    if release is None or doc.find('devices') is None:
        return
    vendor=doc.findtext('vendor','').strip()
    pack='.'.join([vendor,doc.findtext('name','').strip(),release.get('version','')])
    if not re.fullmatch(r'[A-Za-z0-9_.-]+',pack):
        return
    stamp=hashlib.sha256(data).hexdigest()
    examples=[n.get('name','') for n in doc.findall('examples/example')][:10]
    startup=list(dict.fromkeys(n.get('name') for n in doc.iter('file')
                if re.search(r'(^|[/\\])startup[^/\\]*\.(s|c)$',n.get('name',''),re.I)))
    def visit(node,cpu,mem,chip,maker):
        cpu,mem=dict(cpu),dict(mem)
        maker=node.get('Dvendor',maker).split(':')[0]
        for processor in node.findall('processor'):
            cpu.update(processor.attrib)
        for m in node.findall('memory'):
            mem[m.get('id') or m.get('name','')]=m.attrib
        chip=node.get('Dvariant') or node.get('Dname',chip)
        for child in node:
            if child.tag in ('family','subFamily','device','variant'):
                yield from visit(child,cpu,mem,chip,maker)
        if node.tag not in ('device','variant') or node.find('variant') is not None:
            return
        if not re.fullmatch(r'-?[A-Za-z0-9_][A-Za-z0-9_-]{1,48}',chip):
            return
        core=cpu.get('Dcore','')
        try:
            rom,ram=mem['IROM1'],mem['IRAM1']
            start,span=int(rom['start'],0),int(rom['size'],0)
            base,length=int(ram['start'],0),int(ram['size'],0)
        except (ValueError,KeyError):
            start=span=base=length=0
        # 仅放行与现有 Thumb-2 启动和链接脚本一致的裸机布局。
        supported=(core in ('Cortex-M3','Cortex-M4') and start==0x08000000 and base==0x20000000
                   and bool(re.fullmatch(r'-?[a-zA-Z_][a-zA-Z0-9_]*',chip))
                   and span>=8192 and 4096<=length<=0x1000000 and span<=0x1000000
                   and not cpu.get('Dendian','').lower().startswith('big'))
        yield dict(chip=chip.lstrip('-'),device=chip,core=core,pack=pack,vendor=maker,
                   fp=core=='Cortex-M4' and cpu.get('Dfpu') in ('1','SP_FPU','FPU'),
                   flash=span,ram=length,stamp=stamp,supported=supported,examples=examples,startup=startup[:8])
    yield from visit(doc.find('devices'),{}, {},'',vendor)


def catalog(extra=None):
    records={}
    broken=[]
    for f in paths(extra):
        try:
            for profile in describe(f):
                records.setdefault((profile['chip'],profile['pack'],profile['stamp']),profile)
        except (ET.ParseError,ValueError,OSError):
            broken.append(f.name)
    return dict(devices=list(records.values()),unreadable=broken)


def resolve(a):
    for f in paths(a.get('extraPack')):
        if f.stat().st_size>12*1024*1024 or hashlib.sha256(f.read_bytes()).hexdigest()!=a.get('stamp'):
            continue
        for row in describe(f):
            if row['chip']==a['chip'] and row['supported'] and row['stamp']==a['stamp']:
                return row
    raise ValueError('器件描述已变化或不符合该启动框架的内核和存储要求，请重新扫描。')
