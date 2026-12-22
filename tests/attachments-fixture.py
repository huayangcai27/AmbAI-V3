"""Private test data only. Generate all inputs locally, without external documents."""

import io
import struct
import zipfile
import zlib
from pathlib import Path


def archive(name, members):
    with zipfile.ZipFile(name, "w", zipfile.ZIP_DEFLATED) as package:
        for item, content in members.items():
            package.writestr(item, content)


archive("规约.docx", {
    "word/document.xml": """<w:document xmlns:w="urn:test"><w:body>
    <w:p><w:r><w:t>地址</w:t></w:r><w:r><w:t>表</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>寄存器</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:r><w:t>0x1000</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:t>尾注</w:t></w:r></w:p></w:body></w:document>""",
    "word/media/img.png": b"placeholder"
})
archive("电流.xlsx", {
    "xl/workbook.xml": """<workbook xmlns:r="urn:rel"><sheets>
    <sheet name="测量" r:id="rId2"/><sheet name="隐" r:id="rId3" state="hidden"/>
    <sheet name="参数" r:id="rId1"/></sheets></workbook>""",
    "xl/_rels/workbook.xml.rels": """<Relationships><Relationship Id="rId1" Target="/xl/worksheets/a.xml"/>
    <Relationship Id="rId2" Target="worksheets/b.xml"/></Relationships>""",
    "xl/sharedStrings.xml": """<sst><si><r><t>测量</t></r><r><t>值</t></r></si></sst>""",
    "xl/worksheets/a.xml": """<worksheet><sheetData>
    <row r="3"><c r="C3" t="inlineStr"><is><t>量程</t></is></c>
    <c r="D3"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>""",
    "xl/worksheets/b.xml": """<worksheet><cols><col min="2" max="2" hidden="1"/></cols><sheetData>
    <row r="9"><c r="A9" t="s"><v>0</v></c><c r="B9"><v>999</v></c><c r="C9"><v>12.3</v></c></row>
    <row r="10" hidden="1"><c r="A10"><v>777</v></c></row></sheetData></worksheet>"""
})
archive("dtd.docx", {"word/document.xml": """<!DOCTYPE x [<!ENTITY txt "unused">]><document/>"""})
archive("traversal.xlsx", {"../spoof": "unused"})
archive("size.docx", {"word/document.xml": "0" * (2 * 1024 * 1024)})
archive("长表.xlsx", {
    "xl/workbook.xml": '<workbook xmlns:r="urn:rel"><sheets><sheet name="协议" r:id="r"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r" Target="worksheets/p.xml"/></Relationships>',
    "xl/worksheets/p.xml": """<worksheet><sheetData>
    <row r="1"><c r="A1" t="str"><v>通信地址表</v></c></row>
    <row r="2"><c r="A2" t="str"><v>寄存器地址</v></c><c r="B2" t="str"><v>数据格式</v></c></row>
    <row r="3"><c r="B3" t="str"><v>倍率</v></c><c r="C3" t="str"><v>单位</v></c></row>""" +
    "".join(f'<row r="{i}"><c r="A{i}"><v>{i+30000}</v></c><c r="B{i}"><v>0.01</v></c>'
            '<c t="str"><v>mA&#10;交流</v></c></row>' for i in range(4, 111)) +
    """</sheetData><mergeCells><mergeCell ref="A1:C1"/><mergeCell ref="A2:A3"/>
    <mergeCell ref="B2:C2"/></mergeCells></worksheet>"""
})


def chunk(kind, value):
    return struct.pack(">I", len(value)) + kind + value + struct.pack(">I", zlib.crc32(kind + value))


Path("截图.png").write_bytes(
    b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    + chunk(b"IDAT", zlib.compress(b"\x00\xFF\x00\x00")) + chunk(b"IEND", b"")
)

pdf = io.BytesIO()
pdf.write(b"%PDF-1.4\n")
offsets = []
page = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 8 0 R >> >>"
streams = [
    b"BT /F1 12 Tf 20 80 Td (UART) Tj ET BT /F1 12 Tf 120 80 Td (baud) Tj ET "
    b"BT /F1 12 Tf 20 60 Td (COM1) Tj ET BT /F1 12 Tf 120 60 Td (9600) Tj ET",
    b"BT /F1 12 Tf 20 80 Td (CRC) Tj ET"
]
for obj in [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>",
    page + b" /Contents 6 0 R >>", page + b" >>", page + b" /Contents 7 0 R >>",
    *(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream" for stream in streams),
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
]:
    offsets.append(pdf.tell())
    pdf.write(b"%d 0 obj\n" % len(offsets) + obj + b"\nendobj\n")
xref = pdf.tell()
pdf.write(b"xref\n0 9\n0000000000 65535 f \n")
for offset in offsets:
    pdf.write(b"%010d 00000 n \n" % offset)
pdf.write(b"trailer\n<< /Root 1 0 R /Size 9 >>\nstartxref\n%d\n%%%%EOF\n" % xref)
Path("manual.pdf").write_bytes(pdf.getvalue())
