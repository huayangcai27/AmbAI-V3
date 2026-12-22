"""标准版、两类旧固件和不可静态确定的输入。全部在临时目录运行。"""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services"))
from firmware_check import inspect_firmware
from project import inspect, parse_keil, walk


COMPILER = r"5060960::V5.06 update 7 (build 960)::.\ARMCC"


class FirmwareCheck(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / "3_device"
        self.root.mkdir()
        self.project = {"targets": [], "product": {"bindings": []}}

    def write(self, path, text, encoding="utf8"):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(text.encode(encoding))
        return file

    def target(self, role, start, length, files=(), stem="Device", ocr=None, slot="OCR_RVCT4"):
        path = self.write(
            f"{role.title()}/project/Board.uvprojx",
            f"""<Project><Targets><Target><TargetName>Board</TargetName><pCCUsed>{COMPILER}</pCCUsed>
            <TargetOption><TargetCommonOption><Cpu>IROM({start:#x},{length:#x})</Cpu>
            <OutputName>{stem}</OutputName></TargetCommonOption><TargetArmAds>
            <ArmAdsMisc><Ir1Chk>1</Ir1Chk><OnChipMemories><{slot}>
            <StartAddress>{start:#x}</StartAddress><Size>{ocr if ocr is not None else length:#x}</Size>
            </{slot}></OnChipMemories></ArmAdsMisc><LDads><umfTarg>1</umfTarg></LDads>
            </TargetArmAds></TargetOption></Target></Targets></Project>""",
        )
        target = next(parse_keil(self.root, path))
        target["groups"] = [{"name": "Source", "files": list(files)}]
        self.bind(target, role)
        return target

    def bind(self, target, role):
        self.project["targets"].append(target)
        self.project["product"]["bindings"].append({"role": role, "targetId": target["id"]})

    def report(self):
        self.project["files"] = walk(self.root)
        return inspect_firmware(self.root, self.project)

    def test_only_app_has_version_adjacent_partitions_read_only(self):
        self.target("app", 0x08008000, 0x38000)
        self.target("iap", 0x08000000, 0x8000)
        for role, version in (("App", "0x8065"), ("Iap", "0x0064")):
            self.write(
                f"{role}/user/Version.h",
                f"""#ifndef VERSION_H
                #define VERSION_H
                /* 中文示例 #define SOFTWARE_CODE 9 */
                #define SOFTWARE_CODE 4660U // 原值
                #define SOFTWARE_VERSION ({version}UL)
                #endif""",
                "utf-8-sig" if role == "Iap" else "cp936",
            )
        before = {f: (self.root / f).read_bytes() for f in walk(self.root)}
        report = self.report()
        self.assertFalse(report["findings"])
        self.assertEqual([(x["code"], x.get("version")) for x in report["firmware"]], [(4660, 0x8065), (4660, None)])
        self.assertEqual(before, {f: (self.root / f).read_bytes() for f in walk(self.root)})

    def test_only_app_requires_version_with_matching_codes(self):
        self.target("app", 0x08008000, 0x38000)
        self.target("iap", 0x08000000, 0x8000)
        for role in ("App", "Iap"):
            self.write(f"{role}/user/Version.h", "#define SOFTWARE_CODE 4660\n")
        report = self.report()
        self.assertEqual([f["role"] for f in report["findings"] if f["category"] == "version"], ["app"])
        self.assertEqual(report["firmware"][1]["code"], 4660)

    def test_gcc_only_nested_entry_locates_role_root(self):
        entry = self.write("App/project/gcc/CMakePresets.json", """{
            "configurePresets": [{"name":"prod", "binaryDir":"build"}],
            "buildPresets": [{"name":"app", "configurePreset":"prod", "targets":["unit"]}]
        }""")
        self.write("App/user/Version.h", "#define SOFTWARE_CODE 4660\n#define SOFTWARE_VERSION 0x0064")
        self.write("App/project/gcc/user/Version.h", "#define SOFTWARE_CODE 99\n#define SOFTWARE_VERSION 0x0099")
        self.write("Iap/user/Version.h", "#define SOFTWARE_CODE 11\n#define SOFTWARE_VERSION 0x0011")
        p = inspect({"entry": self.root})
        self.assertEqual(p["targets"][0]["project"], entry.relative_to(self.root).as_posix())
        self.assertEqual(inspect_firmware(self.root, p)["firmware"], [
            dict(role="app", code=4660, version=100, source="App/user/Version.h")
        ])

    def test_excluded_header_is_not_rediscovered_and_basename_does_not_alias(self):
        target = self.target("app", 0x08004000, 0x3C000)
        self.write("App/user/Version.h", "#define SOFTWARE_CODE 110\n#define SOFTWARE_VERSION 0x0011")
        self.write("App/user/Main.c", "int main(void);")
        self.write("App/old/Values.c", "SoftData.Softcode=111;\nSoftData.Softversion=0x1010;")
        self.write("App/app/Values.c", "SoftData.Softcode=4545;\nSoftData.Softversion=0x8065;")
        target["groups"][0].update(
            files=["App/user/Version.h", "App/user/Main.c", "App/old/Values.c", "App/app/Values.c"],
            excludedFiles=[r"APP\user\version.h", "App/old/Values.c"],
        )
        app = self.report()["firmware"][0]
        self.assertEqual((app.get("code"), app.get("source")), (4545, "App/app/Values.c"))
        target["groups"].append({"name": "Enabled", "files": ["App/user/Version.h"]})
        self.assertEqual(self.report()["firmware"][0].get("code"), 110)

    def test_iap_does_not_inherit_app_declaration_or_assignment(self):
        self.target("app", 0x08004000, 0x3C000, ["App/app/legacy.c"])
        iap = self.target("iap", 0x08000000, 0x4000, ["App/app/legacy.c"])
        self.write("App/app/legacy.c", "SoftData.Softcode=4545;\nSoftData.Softversion=0x8065;")
        app_row, iap_row = self.report()["firmware"]
        self.assertEqual(app_row["code"], 4545)
        self.assertEqual(iap_row, {"role": "iap"})
        self.write("App/user/Version.h", "#define SOFTWARE_CODE 4545\n#define SOFTWARE_VERSION 0x8065")
        iap["groups"][0]["files"].append("App/user/Version.h")
        self.assertEqual(self.report()["firmware"][1], {"role": "iap"})

    def test_cpu_fallback_is_not_independent_keil_evidence(self):
        app = self.target("app", 0x08004000, 0x3C000, slot="IROM")
        iap = self.target("iap", 0x08000000, 0x4000, slot="Unused")
        self.assertEqual(app["options"]["regions"]["IROM1"]["source"], "IROM")
        self.assertEqual(iap["options"]["regions"]["IROM1"]["source"], "Cpu")
        pending = [f["role"] for f in self.report()["findings"] if "OCR_RVCT4" in f["message"]]
        self.assertEqual(sorted(pending), ["app", "iap"])

    def test_legacy_protocol_id_is_distinct_from_build_prefix(self):
        self.target("app", 0x08008000, 0x38000, stem="4660_AMB500_AT32F423RCT7_234S", ocr=0x40000)
        self.write("App/user/version.h", """#ifndef __VERSION_H
            #define __VERSION_H
            #define FIRMWARE_SOFTWARE_CODE 4786U
            #define FW_RELEASE_NUMBER 101
            #define FW_VERSION_IS_TEST 1U
            #define FW_DEVELOPMENT_NUMBER 1000
            #if FW_VERSION_IS_TEST
            #define FW_BUILD_TAG "B"
            #endif
            #endif""")
        report = self.report()
        self.assertEqual(report["firmware"], [dict(role="app", code=4786, buildCode=4660, legacy=True,
                                                version=0x8065, source="App/user/version.h", development=1000)])
        messages = "\n".join(x["message"] for x in report["findings"])
        self.assertIn("4786", messages)
        self.assertIn("4660", messages)
        self.assertIn("研发", messages)
        self.assertIn("OCR_RVCT4", messages)
        self.assertIn("0x38000", messages)
        self.assertIn("0x40000", messages)

    def test_unreferenced_sources_are_ignored_and_iap_name_is_not_code(self):
        self.target("app", 0x08004000, 0x3C000, ["App/app/src/App_SysdatSave.c"])
        self.target("iap", 0x08000000, 0x3000, stem="4306_AMB100_TX_AT32F423CCT7_IAP_V100")
        self.write("Backup/user/Version.h", "#define SOFTWARE_CODE 112\n#define SOFTWARE_VERSION 0x1024")
        self.write("App/app/src/archived.c", "SoftData.Softcode = 7777;")
        self.write("App/app/src/App_SysdatSave.c", r'''void init(void)
        {
            // SoftData.Softcode = 1;
            printf("SoftData.Softversion = 0x1111;");
            SoftData.Softversion = 0x8065;
            SoftData.Softcode = 4545;
        }''')
        report = self.report()
        app, iap = report["firmware"]
        self.assertEqual((app["code"], app["version"], app["legacy"]), (4545, 0x8065, True))
        self.assertEqual(iap, {"role": "iap", "buildCode": 4306})
        self.assertFalse(any(f.get("role") == "iap" and f["category"] == "version" for f in report["findings"]))
        self.assertFalse(any(f["category"] == "partition" for f in report["findings"]))

    def test_unknown_expressions_are_not_guessed(self):
        self.target("app", 0x08000000, 0x40000)
        for definition in (
            "#if OTHER\n#define SOFTWARE_CODE 1\n#else\n#define SOFTWARE_CODE 2\n#endif",
            "#define SOFTWARE_CODE (1 + 2)", "#define SOFTWARE_CODE 010", "#define SOFTWARE_CODE 65536",
            "#define SOFTWARE_CODE 1\n#undef SOFTWARE_CODE", "#define SOFTWARE_CODE 1\n#define SOFTWARE_CODE 2",
        ):
            with self.subTest(definition=definition):
                self.write("App/user/Version.h", definition + "\n#define SOFTWARE_VERSION 0x10000")
                report = self.report()
                self.assertNotIn("code", report["firmware"][0])
                self.assertNotIn("version", report["firmware"][0])
                self.assertTrue(any(f["category"] == "version" for f in report["findings"]))

    def test_conditional_assignment_and_untrusted_paths(self):
        self.write("../outside/Version.h", "#define SOFTWARE_CODE 1234\n#define SOFTWARE_VERSION 0x1010")
        self.target("app", 0x08000000, 0x40000, ["App/src/init.c", "../outside/Version.h"])
        self.write("App/src/init.c", """void init(void) {
            if (special) {
                SoftData.Softcode = 1234;
            }
            #if FLAG
            SoftData.Softversion = 0x1010;
            #endif
        }""")
        self.project["files"] = walk(self.root) + ["../outside/Version.h"]
        report = inspect_firmware(self.root, self.project)
        self.assertNotIn("code", report["firmware"][0])
        self.assertNotIn("version", report["firmware"][0])
        self.assertNotIn("outside", report["firmware"][0].get("source", ""))

    def test_nested_cmake_build_uses_firmware_output_not_role_or_stale_files(self):
        self.write("CMakePresets.json", """{
            "configurePresets":[{"name":"prod", "binaryDir":"build", "cacheVariables":{"FIRMWARE_ROLE":"app"}}],
            "buildPresets":[{"name":"app", "configurePreset":"prod", "targets":["main"]}]
        }""")
        root = """function(write_image target linker)
              set_target_properties(${target} PROPERTIES OUTPUT_NAME firmware SUFFIX ".elf"
                RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}")
              target_link_options(${target} PRIVATE "-T${linker}")
            endfunction()
            if(FIRMWARE_ROLE STREQUAL "app")
              add_subdirectory("Product" app)
            endif()"""
        self.write("Product/CMakeLists.txt", """add_executable(main main.c)
            write_image(main "${CMAKE_SOURCE_DIR}/cmake/layout.ld")""")
        self.write("cmake/layout.ld", "MEMORY { FLASH (rx) : ORIGIN = 0x08004000, LENGTH = 240K }")
        self.write("build/old.elf", "unrelated")
        for contents, stem in (
            (root, "firmware"),
            (root.replace("NAME firmware", 'NAME "image-A"'), "image-A"),
            (root.replace("NAME firmware", 'NAME "${other}"'), "main"),
            (root.replace("NAME firmware", "NAME ../escape"), "main"),
            (root + "\nset_property(TARGET main PROPERTY OUTPUT_NAME override)", "main"),
            (root.replace("CMAKE_BINARY_DIR", "OTHER_DIRECTORY"), "main"),
        ):
            with self.subTest(stem=stem, contents=contents):
                self.write("CMakeLists.txt", contents)
                target, = inspect({"entry": self.root})["targets"]
                self.assertEqual(target["stem"], stem)
                self.assertEqual(target["options"]["script"], "cmake/layout.ld")

    def test_nested_cmake_uses_only_explicit_ld_and_literal_flash(self):
        self.bind(dict(id="gcc", backend="GCC", project="CMakePresets.json", flashOrigin=0x08004000,
                       flashLength=0x3C000, configure="prod", cmakeTarget="unit", groups=[]), "app")
        self.write("CMakePresets.json", """{"configurePresets": [
            {"name": "prod", "cacheVariables": {"FIRMWARE_ROLE": "app"}}
        ]}""")
        root = """function(firmware_image target linker)
            target_link_options(${target} PRIVATE "-T${linker}")
            endfunction()
            if(FIRMWARE_ROLE STREQUAL "app")
              add_subdirectory("Product" app)
            elseif(FIRMWARE_ROLE STREQUAL "iap")
              add_subdirectory("Boot" iap)
            endif()"""
        child = """add_executable(unit main.c)
            firmware_image(unit "${CMAKE_SOURCE_DIR}/cmake/layout.ld")"""
        script = "MEMORY { FLASH (rx) : ORIGIN = 0x08004000, LENGTH = 240K\n RAM : ORIGIN=0, LENGTH=1K }"
        self.write("cmake/app.ld", "MEMORY { FLASH : ORIGIN = 0, LENGTH = 1K }")
        for root_text, child_text, body, status in (
            (root, child, script, "match"),
            (root, child, script.replace("240K", "232K"), "different"),
            (root, child, script.replace("240K", "240K + 1"), "unknown"),
            (root, child, script.replace("240K", "240K\n+ 1"), "unknown"),
            (root + '\nset_property(TARGET unit PROPERTY LINK_FLAGS "-Tother.ld")', child, script, "unknown"),
            (root, child, script + "\n" + script, "unknown"),
            (root, child + '\nfirmware_image(unit "${CMAKE_SOURCE_DIR}/cmake/app.ld")', script, "unknown"),
            (root, child.replace("layout.ld", "${dynamic}.ld"), script, "unknown"),
            (root, child.replace("layout.ld", "missing.ld"), script, "unknown"),
            (root.replace("${linker}", "${override}"), child, script, "unknown"),
            (root.replace("FIRMWARE_ROLE", "OTHER"), child, script, "unknown"),
        ):
            with self.subTest(status=status, child=child_text, body=body):
                self.write("CMakeLists.txt", root_text)
                self.write("Product/CMakeLists.txt", child_text)
                self.write("cmake/layout.ld", body)
                issues = [f for f in self.report()["findings"] if f["category"] == "partition"]
                if status == "match":
                    self.assertEqual(issues, [])
                elif status == "different":
                    self.assertEqual(issues[0]["level"], "error")
                    self.assertEqual(issues[0]["path"], "cmake/layout.ld")
                else:
                    self.assertIn("尚未", issues[0]["message"])

    def test_compiler_overlap_cross_backend_and_different_codes(self):
        app = self.target("app", 0x08004000, 0x3C000)
        app["toolVersion"] = COMPILER.replace("960", "961")
        iap = self.target("iap", 0x08000000, 0x8000)
        iap["backend"] = "AC6"
        self.write("App/user/Version.h", "#define SOFTWARE_CODE 100\n#define SOFTWARE_VERSION 0x0064")
        self.write("Iap/user/Version.h", "#define SOFTWARE_CODE 200\n#define SOFTWARE_VERSION 0x0064")
        self.bind(dict(id="gcc", backend="GCC", project="CMakePresets.json", flashOrigin=0x08008000,
                       flashLength=0x38000, groups=[]), "app")
        report = self.report()
        self.assertEqual(len(report["firmware"]), 2)
        self.assertEqual(sum(f["category"] == "compiler" for f in report["findings"]), 2)
        errors = " ".join(f["message"] for f in report["findings"] if f["level"] == "error")
        self.assertIn("分区重叠", errors)
        self.assertIn("分区不一致", errors)
        self.assertIn("IAP 编号 200", errors)


if __name__ == "__main__":
    unittest.main()
