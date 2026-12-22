"""产品入口只读校验。工程清单负责绑定，固件版本依旧由源码定义。"""

import json
import os
import re
import uuid
from pathlib import PurePosixPath, PureWindowsPath


def supported_compiler(target):
    return target["backend"] == "GCC" or (
        target["backend"] == "AC5"
        and target.get("toolVersion", "").startswith("5060960::V5.06 update 7 (build 960)::")
    )


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"字段 {key} 重复")
        result[key] = value
    return result


def read_document(path, read):
    if path.is_symlink() or os.path.isjunction(path) or not path.is_file():
        raise ValueError("需要工程内的普通文件")
    data = json.loads(read(path), object_pairs_hook=_object)
    if not isinstance(data, dict):
        raise ValueError("需要 JSON 对象")
    return data


def _text(data, key):
    value = data.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{key} 应为非空字符串")
    return value


def _identity(data):
    try:
        return str(uuid.UUID(_text(data, "project_id")))
    except ValueError as exc:
        raise ValueError("project_id 不是有效的 UUID") from exc


def _row(record):
    if not isinstance(record, dict) or record.get("role") not in ("app", "iap"):
        raise ValueError("role 应为 app 或 iap")
    name = _text(record, "project").replace("\\", "/")
    path = PurePosixPath(name)
    if PureWindowsPath(name).anchor or ".." in path.parts or ":" in name or "\0" in name:
        raise ValueError(f"project 应为工程内相对路径 · {name}")
    preset = path.name == "CMakePresets.json"
    if not preset and path.suffix.lower() not in (".uvproj", ".uvprojx"):
        raise ValueError(f"不支持的原生工程 · {name}")
    _text(record, "target")
    if "preset" in record:
        if not preset:
            raise ValueError("只有 GCC 目标可以指定 preset")
        _text(record, "preset")
    for key in ("primary", "release"):
        if key in record and not isinstance(record[key], bool):
            raise ValueError(f"{key} 应为布尔值")
    return dict(record, project=path.as_posix(), family="GCC" if preset else "Keil")


def path_role(project):
    # 只认固件根目录中的独立标记，避免把 backup/App 和 application 当作有效角色。
    folder, sep, _ = project.partition("/")
    match = re.search(r"(?:^|[-_])(app|iap)(?:工程)?$", folder, re.I) if sep else None
    return match[1].lower() if match else None


class Product:
    def __init__(self, root, read):
        self.uid = str(uuid.uuid5(uuid.NAMESPACE_URL, os.path.normcase(str(root))))
        self.info = dict(
            schema=0, manifest="", identity="path", name=root.name, model="", chip="",
            description="", hardwareVersion="", bindings=[], selectionBlocked=False, issues=[],
        )
        self.rows = []
        paths = sorted(root.glob("*.ambaiproj"))
        if len(paths) > 1:
            self._block(
                "工程根目录有多个 .ambaiproj，请只保留一个入口 · " + "、".join(p.name for p in paths),
                identity=True,
            )
        elif paths:
            path = paths[0]
            self.info["manifest"] = path.name
            try:
                data = read_document(path, read)
                self._manifest_identity(data)
            except (ValueError, OSError, RecursionError) as exc:
                self._block(f"{path.name} · {exc}", identity=True)
            else:
                try:
                    self._load(data)
                except ValueError as exc:
                    self._block(f"{path.name} · {exc}")

        identity = root / ".ambai/project-identity.json"
        try:
            if identity.parent.is_symlink() or os.path.isjunction(identity.parent):
                raise ValueError(".ambai 不能指向链接目录")
            if identity.exists() or identity.is_symlink():
                data = read_document(identity, read)
                version = data.get("schema_version", 1)
                if type(version) is not int or version != 1:
                    raise ValueError("不支持的旧身份格式")
                legacy = _identity(data)
                if self.info["identity"] == "manifest":
                    if self.uid != legacy:
                        raise ValueError("project_id 与产品清单冲突，请核对工程身份")
                else:
                    self.uid = legacy
                    self.info["identity"] = "legacy"
        except (ValueError, OSError, RecursionError) as exc:
            self._block(f".ambai/project-identity.json · {exc}", identity=True)

    def _block(self, message, *, identity=False):
        self.info["selectionBlocked"] = True
        if identity:
            self.info["identityBlocked"] = True
        self.info["issues"].append(message)

    def _manifest_identity(self, data):
        schema = data.get("schema_version")
        if type(schema) is not int or schema not in (1, 2):
            raise ValueError("缺少或不支持的 schema_version")
        self.info["schema"] = schema
        if schema == 2 or "project_id" in data:
            self.uid = _identity(data)
            self.info["identity"] = "manifest"

    def _load(self, data):
        # 身份单独校验，不能因目标或显示配置缺失而丢失已有 SVN 归属。
        self.info["name"] = _text(data, "name")
        if self.info["schema"] == 2:
            product = data.get("product")
            if not isinstance(product, dict):
                raise ValueError("缺少 product 对象")
            self.info.update(
                model=_text(product, "model"), chip=_text(product, "chip"),
                description=_text(product, "description"),
                hardwareVersion=_text(product, "hardware_version") if "hardware_version" in product else "",
            )

        records = data.get("firmware_targets")
        if not isinstance(records, list) or not records:
            raise ValueError("firmware_targets 应至少声明一个固件目标")
        for index, record in enumerate(records):
            try:
                row = _row(record)
                for previous in self.rows:
                    if row["role"] != previous["role"]:
                        continue
                    if row["family"] == previous["family"]:
                        raise ValueError(f"{row['role'].upper()} 重复声明 {row['family']} 目标")
                    for key in ("primary", "release"):
                        if row.get(key) and previous.get(key):
                            raise ValueError(f"{row['role'].upper()} 重复指定 {key}")
                self.rows.append(row)
            except ValueError as exc:
                raise ValueError(f"firmware_targets[{index}] · {exc}") from exc

    def _implicit(self, file):
        # v1 通常只登记 Keil，兼容同根独立预设。明确登记过 GCC 后不能再自动补目标。
        return not self.info["schema"] or (
            self.info["schema"] == 1
            and file == "CMakePresets.json"
            and not any(row["family"] == "GCC" for row in self.rows)
        )

    def includes(self, file):
        if self.info["selectionBlocked"]:
            return False
        if self._implicit(file):
            return True
        return any(os.path.normcase(row["project"]) == os.path.normcase(file) for row in self.rows)

    def _match(self, targets, roles):
        declared = {}
        for index, row in enumerate(self.rows):
            key = f"{self.info['manifest']} · firmware_targets[{index}] · {row['project']} / {row['target']}"
            matches = [
                target for target in targets
                if os.path.normcase(target["project"]) == os.path.normcase(row["project"])
                and target.get("cmakeTarget", target["name"]) == row["target"]
                and ("preset" not in row or row["preset"] == target.get("preset"))
            ]
            if not matches and self.info["schema"] == 1:
                self.info["issues"].append(f"{key} · 未找到已声明的旧目标，已取消自动选择")
                continue
            if len(matches) != 1:
                self._block(key + (" · 未找到目标或预设" if not matches else " · 匹配多个目标，请指定预设"))
                continue
            target_id = matches[0]["id"]
            if target_id in declared:
                self._block(f"{key} · 同一个原生目标不能重复绑定")
            elif target_id in roles and roles[target_id] != row["role"]:
                self._block(f"{key} · 角色与 CMake 预设冲突")
            else:
                declared[target_id] = row
        return declared

    def bind(self, targets, roles, direct):
        if self.info["selectionBlocked"]:
            return []
        declared = self._match(targets, roles)
        result, inferred = [], {}
        for target in targets:
            tid, file = target["id"], target["project"]
            if tid in declared:
                row = declared[tid]
                flags = {key: row[key] for key in ("primary", "release") if key in row}
                self.info["bindings"].append(dict(targetId=tid, role=row["role"], source="manifest", **flags))
            elif self._implicit(file):
                role = roles.get(tid, path_role(file))
                if role in ("app", "iap"):
                    family = "GCC" if target["backend"] == "GCC" else "Keil"
                    binding = dict(targetId=tid, role=role, source="preset" if tid in roles else "path")
                    inferred.setdefault((role, family), []).append(binding)
                elif tid in roles:
                    self.info["issues"].append(f"{file} · {target['preset']} 未识别的固件角色")
            else:
                continue
            if self.info["schema"] == 2 and not supported_compiler(target):
                self._block(f"{file} · {target['name']} 未指定 Arm Compiler V5.06 update 7 (build 960)")
            result.append(target)
        if self.info["selectionBlocked"]:
            self.info["bindings"] = []
            return []

        # v1 可保留已验证的部分目标，但不能在 APP 丢失后自动选中仅剩的 IAP。
        if len(declared) != len(self.rows):
            self.info["selectionBlocked"] = True
        for (role, family), rows in inferred.items():
            if len(rows) == 1:
                self.info["bindings"].extend(rows)
            else:
                self.info["issues"].append(f"{role.upper()} 有多个 {family} 目标，请通过清单确认绑定")
        devices = {t["device"] for t in result if isinstance(t["device"], str) and t["device"]}
        if not self.info["chip"] and len(devices) == 1:
            self.info["chip"] = next(iter(devices))
        if direct and not any(os.path.normcase(t["project"]) == os.path.normcase(direct) for t in result):
            self._block(f"{direct} · 该原生工程未登记或无可用目标，已取消自动选择")
        return result
