"""工程内原理图归档。只有 current.json 指向的整套图纸可参与检查。"""
from hashlib import sha256
import json
import os
from pathlib import Path, PureWindowsPath
import re
from tempfile import TemporaryDirectory
from uuid import uuid4


def checked(path):
    if path.is_symlink() or os.path.isjunction(path) or path.resolve() != path:
        raise ValueError('原理图归档不支持链接或重定向目录。')
    return path


def directory(root, create=False):
    folder = root
    for part in ('.ambai', 'hardware', 'schematics'):
        folder = checked(folder / part)
        if create:
            folder.mkdir(exist_ok=True)
    return folder


def valid_name(name):
    return (isinstance(name, str) and PureWindowsPath(name).name == name
            and ':' not in name and Path(name).suffix.lower() == '.schdoc')


def read_archive(root):
    base = directory(root)
    manifest = checked(base / 'current.json')
    if not manifest.exists():
        return None
    data = json.loads(manifest.read_text('utf8'))
    if (not isinstance(data, dict) or data.get('schema') != 1
            or not isinstance(data.get('revision'), str) or not data['revision'].strip()
            or not isinstance(data.get('batch'), str) or not re.fullmatch('[a-f0-9]{32}', data['batch'])
            or not isinstance(data.get('pages'), list) or not 1 <= len(data['pages']) <= 16):
        raise ValueError('原理图归档清单损坏。')
    folder = checked(base / data['batch'])
    files = []
    for page in data['pages']:
        if not isinstance(page, dict) or not valid_name(page.get('name')):
            raise ValueError('原理图归档文件名无效。')
        file = checked(folder / page['name'])
        if file in files or not file.is_file() or sha256(file.read_bytes()).hexdigest() != page.get('hash'):
            raise ValueError('原理图归档缺页、重复或内容已变。')
        files.append(file)
    return data, files


def summary(root):
    try:
        archive = read_archive(root)
        return dict(drawings=[f.relative_to(root).as_posix() for f in archive[1]] if archive else [])
    except (OSError, ValueError, RuntimeError):
        return dict(drawings=[], drawingError='归档异常，请重新上传 .SchDoc')


def upload(root, sources, revision, analyze):
    if not revision:
        raise ValueError('请填写同一套图纸的硬件版本。')
    if not 1 <= len(sources) <= 16:
        raise ValueError('请一次上传 1 至 16 页原理图。')
    files = [Path(name) for name in sources]
    if len({f.name.casefold() for f in files}) != len(files):
        raise ValueError('图纸文件重名，请核对层次引用后再上传。')
    for f in files:
        if not valid_name(f.name) or not checked(f).is_file():
            raise ValueError('请选择有效的 .SchDoc 原理图。')
    base = directory(root, True)
    current = checked(base / 'current.json')
    with TemporaryDirectory(dir=base) as temp:
        staged = Path(temp) / 'pages'
        staged.mkdir()
        copies, pages = [], []
        for f in files:
            dest = staged / f.name
            with dest.open('xb') as out:
                out.write(f.read_bytes())
            digest = sha256(dest.read_bytes()).hexdigest()
            if digest != sha256(f.read_bytes()).hexdigest():
                raise ValueError(f.name + ' 上传期间发生变化。')
            copies.append(dest)
            pages.append(dict(name=f.name, hash=digest))
        result = analyze(copies, revision)
        if pages != [dict(name=p['name'], hash=p['hash']) for p in result['pages']]:
            raise ValueError('上传内容与解析结果不一致。')
        try:
            old = read_archive(root)
        except (ValueError, OSError, RuntimeError):
            old = None  # 允许重新上传修复损坏的归档
        if old and old[0]['pages'] == pages and old[0]['revision'] == revision:
            return result
        batch = uuid4().hex
        index = Path(temp) / 'current.json'
        index.write_text(json.dumps(dict(schema=1, batch=batch, revision=revision, pages=pages),
                                    ensure_ascii=False, indent=2), 'utf8')
        staged.rename(base / batch)
        os.replace(index, current)
        return result
