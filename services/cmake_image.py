"""受限解析 FIRMWARE_ROLE 选中的 CMake 子工程。无法唯一确认时不推断产物和脚本。"""

import json
import re


def _commands(text):
    """只接受不嵌套的 CMake 命令。未知语法或控制流交由人工核对。"""
    if re.search(r"#\[=*\[", text):
        raise ValueError
    text = re.sub(r"(?m)^[ \t]*#.*$", "", text).strip()
    commands = []
    command = re.compile(r"\s*(\w+)\s*\(([^()#\\\[\]]*)\)")
    pos = 0
    while pos < len(text):
        match = command.match(text, pos)
        if not match or match[2].count('"') % 2:
            raise ValueError
        name, args = match[1].lower(), match[2].strip()
        if name != "target_link_options" and re.search(r"(?<!\w)-T|--script|\bLINK_(FLAGS|OPTIONS)\b", args):
            raise ValueError
        commands.append((name, args))
        pos = match.end()
    return commands


def nested_image(load, target, role):
    try:
        return _image(load, target, role) or (None, None)
    except (KeyError, TypeError, ValueError, OSError, RuntimeError):
        return None, None


def _image(load, target, role):
    # 只沿真实的预设、分支、子工程和 -T 参数查找。不按角色拼出一个 .ld 文件名。
    if target["project"] != "CMakePresets.json" or not role:
        return None
    configs = json.loads(load(target["project"]))["configurePresets"]
    cfg, = [c for c in configs if c["name"] == target["configure"]]
    if cfg.get("inherits") or cfg["cacheVariables"]["FIRMWARE_ROLE"] != role:
        return None

    skip = {"cmake_minimum_required", "project", "set_target_properties", "target_compile_options",
            "set_property", "target_link_libraries", "add_custom_command", "message"}
    root = _commands(load("CMakeLists.txt"))
    commands = [(k, v) for k, v in root if k not in skip]
    if [k for k, _ in commands[:3]] != ["function", "target_link_options", "endfunction"]:
        return None
    wrapper, image, linker = commands[0][1].split()
    options = commands[1][1].split()
    if (not options or options[0] != "${" + image + "}" or '"-T${' + linker + '}"' not in options
            or commands[1][1].count("-T") != 1 or "--script" in commands[1][1]):
        return None

    branches = commands[3:]
    directories = {}
    while len(branches) >= 2 and branches[0][0] == ("elseif" if directories else "if"):
        condition = re.fullmatch(r'FIRMWARE_ROLE\s+STREQUAL\s+"(app|iap)"', branches[0][1])
        folder = re.fullmatch(r'"([^"$;]+)"(?:\s+\w+)?', branches[1][1])
        if not condition or condition[1] in directories or branches[1][0] != "add_subdirectory" or not folder:
            return None
        directories[condition[1]] = folder[1]
        branches = branches[2:]
    if not directories or [k for k, _ in branches] not in (["endif"], ["else", "endif"]):
        return None

    child = load(directories[role] + "/CMakeLists.txt")
    skip = {"source_group", "target_include_directories", "target_compile_definitions", "target_compile_options"}
    declarations = [(k, v) for k, v in _commands(child) if k not in skip]
    if [k for k, _ in declarations] != ["add_executable", wrapper.lower()]:
        return None
    owner = target["cmakeTarget"]
    if declarations[0][1].split(maxsplit=1)[:1] != [owner]:
        return None
    script = re.fullmatch(re.escape(owner) + r'\s+"\$\{CMAKE_SOURCE_DIR\}/([^"$;]+\.ld)"', declarations[1][1])
    if not script:
        return None
    # 只认同一函数内对该目标显式设置的静态输出名；不扫描目录猜测哪个 ELF 是本次固件。
    begin = root.index(commands[0])
    end = root.index(commands[2])
    properties = [(i, v) for i, (k, v) in enumerate(root) if k == "set_target_properties"]
    output = None
    if len(properties) == 1 and begin < properties[0][0] < end and not any(
        k == "set_property" and re.search(r"\b(OUTPUT_NAME|SUFFIX|RUNTIME_OUTPUT_DIRECTORY)\b", v)
        for k, v in root
    ):
        match = re.fullmatch(
            re.escape("${" + image + "}") + r'\s+PROPERTIES\s+OUTPUT_NAME\s+("[^"]+"|\S+)\s+'
            r'SUFFIX\s+"\.elf"\s+RUNTIME_OUTPUT_DIRECTORY\s+"\$\{CMAKE_BINARY_DIR\}"',
            properties[0][1],
        )
        if match:
            stem = match[1].strip('"')
            if re.fullmatch(r"[\w-][\w.-]*", stem) and not stem.endswith("."):
                output = stem
    return script[1], output
