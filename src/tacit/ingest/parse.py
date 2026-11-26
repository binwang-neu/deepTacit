"""Bounded local material parser. Standard library only; never executes source instructions."""
import sys, os, json, re, hashlib, zipfile, posixpath, subprocess, tempfile, shutil, io, stat
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

MAX_EXPANDED = 150_000_000
MAX_MARKUP_BYTES = 8_000_000
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS = {"w": W, "r": R, "a": A}
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
secret = re.compile(r"(?i)(密码|口令|password|passwd|api[_ -]?key|access[_ -]?token|secret|账号|账户|用户名)\s*[:：=]")

def redact(text):
    # Remove entire sensitive region, not just a possibly multi-token credential.
    if secret.search(text) or re.search(r"(?i)\b(sk-[a-z0-9_-]{12,}|bearer\s+\S+)", text):
        return "[敏感信息已遮蔽]"
    return re.sub(r"(https?://)[^/\s:@]+:[^/\s@]+@", r"\1[redacted]@", text)

def read_zip(path):
    z = zipfile.ZipFile(path)
    if len(z.infolist()) > 10000 or sum(i.file_size for i in z.infolist()) > MAX_EXPANDED:
        z.close(); raise ValueError("archive_limit")
    for i in z.infolist():
        if i.file_size > 50_000_000 or ".." in Path(i.filename).parts:
            z.close(); raise ValueError("archive_limit")
    return z

def xml(z, name):
    data = z.read(name)
    if b"<!DOCTYPE" in data or b"<!ENTITY" in data: raise ValueError("xml_entity")
    return ET.fromstring(data)

def relationships(z, name, base):
    if name not in z.namelist(): return {}
    return {e.attrib["Id"]: {**e.attrib, "resolved": posixpath.normpath(posixpath.join(base, e.attrib.get("Target", "")))}
            for e in xml(z, name)}

def docx(path, blobs):
    result = dict(regions=[], links=[], images=[], attachments=[], assets=[], coverage="complete", warnings=[])
    with read_zip(path) as z:
        rels = relationships(z, "word/_rels/document.xml.rels", "word")
        tree = xml(z, "word/document.xml")
        speaker, when = None, None
        used_links, used_images = set(), set()
        assets = {}
        for rid, rel in rels.items():
            if rel.get("Type", "").endswith("/image") and rel.get("TargetMode") != "External":
                name = rel["resolved"]
                if name not in z.namelist():
                    result["warnings"].append("missing embedded image: " + rid); continue
                data = z.read(name); sha = hashlib.sha256(data).hexdigest()
                suffix = Path(name).suffix.lower()
                if suffix not in [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".webp", ".emf", ".wmf"]: suffix = ".bin"
                target = Path(blobs) / (sha + suffix)
                if not target.exists():
                    target.write_bytes(data); target.chmod(0o600)
                assets[rid] = {"hash": sha, "blob": str(target), "kind": suffix[1:], "title": Path(name).name}
        for index, p in enumerate(tree.findall(".//w:body//w:p", NS), 1):
            locator = "P%04d" % index
            texts = []
            for element in p.iter():
                if element.tag == "{%s}t" % W: texts.append(element.text or "")
                elif element.tag == "{%s}tab" % W: texts.append("\t")
                elif element.tag == "{%s}br" % W: texts.append("\n")
            text = "".join(texts).strip()
            match = re.match(r"^(.{1,60}?)\s+(\d{4}年\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2})(.*)", text, re.S)
            if match: speaker, when = match[1], match[2]
            safe = redact(text)
            if safe:
                region = {"id": locator, "locator": locator, "text": safe}
                if speaker: region["speaker"] = speaker
                if when: region["businessTime"] = when
                if speaker and when:
                    region["messageKey"] = hashlib.sha256((speaker + "\0" + when + "\0" + safe).encode()).hexdigest()
                if re.search(r"回复|转发|引用", safe): region["replyHint"] = "textual_hint_only"
                result["regions"].append(region)
                for attachment in re.finditer(r"\[\[文件\]\]\s*(.+)", safe):
                    result["attachments"].append({"name": attachment[1].strip(), "locator": locator})
            for h in p.findall(".//w:hyperlink", NS):
                rid = h.attrib.get("{%s}id" % R); rel = rels.get(rid, {})
                if rel.get("TargetMode") == "External":
                    result["links"].append({"url": rel["Target"], "locator": locator, "relationshipId": rid})
                    used_links.add(rid)
            for element in p.iter():
                rid = element.attrib.get("{%s}embed" % R) or element.attrib.get("{%s}id" % R)
                if rid in assets:
                    result["images"].append({"hash": assets[rid]["hash"], "locator": locator, "relationshipId": rid})
                    used_images.add(rid)
        for rid, rel in rels.items():
            if rel.get("Type", "").endswith("/hyperlink") and rel.get("TargetMode") == "External" and rid not in used_links:
                result["links"].append({"url": rel["Target"], "locator": "relationship/" + rid, "relationshipId": rid})
            if rid in assets and rid not in used_images:
                result["images"].append({"hash": assets[rid]["hash"], "locator": "relationship/" + rid, "relationshipId": rid})
        result["assets"] = list({a["hash"]: a for a in assets.values()}.values())
    result["warnings"].append("正文结构解析完成；图片语义另行识读，文件名不代表附件已取得；业务时间仅取消息正文。")
    return result

def xlsx(path, blobs):
    result = dict(regions=[], links=[], images=[], attachments=[], assets=[], coverage="complete", warnings=[])
    with read_zip(path) as z:
        strings = []
        if "xl/sharedStrings.xml" in z.namelist():
            strings = ["".join(e.itertext()) for e in xml(z, "xl/sharedStrings.xml")]
        rels = relationships(z, "xl/_rels/workbook.xml.rels", "xl")
        book = xml(z, "xl/workbook.xml")
        for sheet in book.findall(".//" + S + "sheet"):
            name = sheet.attrib["name"]; rel = rels[sheet.attrib["{%s}id" % R]]
            sheet_path = rel["resolved"].lstrip("/")
            root = xml(z, sheet_path)
            for c in root.findall(".//" + S + "sheetData/" + S + "row/" + S + "c"):
                value = c.find(S + "v"); inline = c.find(S + "is"); formula = c.find(S + "f")
                text = value.text or "" if value is not None else ""
                if c.attrib.get("t") == "s": text = strings[int(text)]
                if inline is not None: text = "".join(inline.itertext())
                if formula is not None:
                    result["warnings"].append("公式仅读取缓存值：" + name + "!" + c.attrib["r"])
                    if not text: result["coverage"] = "partial"
                if text.strip():
                    locator = name + "!" + c.attrib["r"]
                    result["regions"].append({"id": locator, "locator": locator, "text": redact(text)})
            sheet_rels = relationships(z, posixpath.dirname(sheet_path) + "/_rels/" + posixpath.basename(sheet_path) + ".rels", posixpath.dirname(sheet_path))
            for drawing in root.findall(".//" + S + "drawing"):
                result["coverage"] = "partial"
                relation = sheet_rels.get(drawing.attrib.get("{%s}id" % R), {})
                drawing_path = relation.get("resolved", "").lstrip("/")
                if relation.get("TargetMode") == "External" or drawing_path not in z.namelist():
                    result["warnings"].append(name + "：绘图原件缺失或为外部资源，未自动访问")
                    continue
                drawing_root = xml(z, drawing_path)
                drawing_rels = relationships(z, posixpath.dirname(drawing_path) + "/_rels/" + posixpath.basename(drawing_path) + ".rels", posixpath.dirname(drawing_path))
                xdr = "{http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing}"
                for index, shape in enumerate(drawing_root.iter(), 1):
                    if shape.tag not in [xdr + "sp", xdr + "cxnSp", xdr + "pic"]: continue
                    properties = shape.find(".//" + xdr + "cNvPr")
                    shape_id = properties.attrib.get("id", str(index)) if properties is not None else str(index)
                    locator = name + "!drawing:" + posixpath.basename(drawing_path) + "/shape:" + shape_id
                    texts = [node.text for node in shape.findall(".//a:t", NS) if node.text]
                    links = [{"endpoint": endpoint, **node.attrib} for endpoint in ["stCxn", "endCxn"] for node in shape.findall(".//a:" + endpoint, NS)]
                    if texts or links:
                        text = "\n".join(texts)
                        if links: text += "\nDrawingML connector endpoints (not inferred business causality): " + json.dumps(links, ensure_ascii=False)
                        result["regions"].append({"id": locator, "locator": locator, "text": redact(text)})
                    for blip in shape.findall(".//a:blip", NS):
                        rid = blip.attrib.get("{%s}embed" % R); resource = drawing_rels.get(rid, {})
                        target_name = resource.get("resolved", "").lstrip("/")
                        if resource.get("TargetMode") == "External" or target_name not in z.namelist():
                            result["warnings"].append(locator + "：嵌入图片缺失或外部引用")
                            continue
                        data = z.read(target_name); sha = hashlib.sha256(data).hexdigest(); suffix = Path(target_name).suffix.lower()
                        if suffix not in [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".webp", ".emf", ".wmf"]: suffix = ".bin"
                        target = Path(blobs) / (sha + suffix)
                        if not target.exists(): target.write_bytes(data); target.chmod(0o600)
                        if hashlib.sha256(target.read_bytes()).hexdigest() != sha: raise ValueError("snapshot_digest_mismatch")
                        result["assets"].append({"hash": sha, "blob": str(target), "kind": suffix[1:], "title": Path(target_name).name})
                        result["images"].append({"hash": sha, "locator": locator, "relationshipId": rid})
                result["warnings"].append(name + "：已提取绘图文字和显式连接端点；布局、视觉语义及业务关系仍需核验")
    return result

def pdf(path, blobs):
    completed = subprocess.run(["pdftotext", "-layout", str(path), "-"], capture_output=True, timeout=60, check=True)
    result = dict(regions=[], links=[], images=[], attachments=[], assets=[], coverage="partial", warnings=["PDF仅提取文字层；扫描页、图片、标注和隐藏链接可能未覆盖。"])
    for page, text in enumerate(completed.stdout.decode("utf8").split("\f"), 1):
        for line, value in enumerate(text.splitlines(), 1):
            if value.strip():
                locator = "page:%d/line:%d" % (page, line)
                result["regions"].append({"id": locator, "locator": locator, "text": redact(value.strip())})
    if not result["regions"]: result["coverage"] = "unreadable"; result["warnings"].append("无文字层，需要OCR或人工核读。")
    # Render bounded page images for the same OCR adapter used by chat screenshots.
    # Images and their page parents remain independent source versions, including on scanned PDFs.
    try:
        with tempfile.TemporaryDirectory(prefix="tacit-pdf-") as temporary:
            subprocess.run(["pdftoppm", "-f", "1", "-l", "20", "-scale-to", "2600", "-png",
                            str(path), str(Path(temporary) / "page")], capture_output=True, timeout=90, check=True)
            total_bytes = 0
            for page_image in sorted(Path(temporary).glob("page-*.png")):
                data = page_image.read_bytes()
                total_bytes += len(data)
                if total_bytes > 80_000_000: raise ValueError("render_limit")
                sha = hashlib.sha256(data).hexdigest()
                target = Path(blobs) / (sha + ".png")
                if not target.exists(): target.write_bytes(data); target.chmod(0o600)
                page_number = int(page_image.stem.split("-")[-1])
                locator = "page:%d/render" % page_number
                result["assets"].append({"hash": sha, "blob": str(target), "kind": "png", "title": "PDF页图-%d.png" % page_number})
                result["images"].append({"hash": sha, "locator": locator})
            if result["assets"]:
                result["coverage"] = "partial"
                result["warnings"].append("已生成至多前20页页图供OCR识读；超过页数、图形关系及批注语义仍待核。")
    except Exception:
        result["warnings"].append("PDF页图渲染未完成；pdftoppm可能缺失、超时或超出资源限制。")
    return result

def legacy_spreadsheet(path, blobs):
    # Some exports retain .xls despite containing OOXML. Preserve the original
    # identity and parse its actual format without renaming or overwriting it.
    if zipfile.is_zipfile(path):
        result = xlsx(path, blobs)
    else:
        converter = shutil.which("soffice")
        if not converter:
            return dict(regions=[], links=[], images=[], attachments=[], assets=[], coverage="unsupported",
                        warnings=["旧版Excel原件已保留；本机缺少可用的只读转换器。"])
        with tempfile.TemporaryDirectory(prefix="tacit-xls-") as directory:
            temporary = Path(directory)
            profile = temporary / "profile"
            user = profile / "user"
            user.mkdir(parents=True)
            # Isolated profile, highest macro security, no trusted locations.
            (user / "registrymodifications.xcu").write_text('''<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>''', encoding="utf-8")
            subprocess.run([converter, "-env:UserInstallation=" + profile.as_uri(), "--headless", "--norestore",
                            "--convert-to", "xlsx", "--outdir", directory, str(path.resolve())],
                           capture_output=True, timeout=60, check=True)
            converted = temporary / (path.stem + ".xlsx")
            if not converted.is_file():
                raise ValueError("legacy_spreadsheet_conversion_failed")
            result = xlsx(converted, blobs)
    result["coverage"] = "partial"
    result["warnings"].append("旧版Excel转换提取；原始字节仍为引用依据，布局、公式重算差异和外部链接未获业务核验。")
    return result

def markup_result(regions, warning):
    return dict(regions=regions, links=[], images=[], attachments=[], assets=[],
                coverage="partial" if regions else "unreadable", warnings=[warning])

def markup_region(regions, kind, text):
    if text:
        locator = "%s:%05d" % (kind, len(regions) + 1)
        regions.append(dict(id=locator, locator=locator, text=redact(text)))

class StaticHTML(HTMLParser):
    blocks = set("title address article aside blockquote caption dd desc div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table text ul".split())
    ignored = set("script style template iframe object noscript defs foreignobject".split())
    CDATA_CONTENT_ELEMENTS = (*HTMLParser.CDATA_CONTENT_ELEMENTS, "iframe")

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.regions = []
        self.parts = []
        self.skipped = []
        self.row = None
        self.in_cell = False

    def take_text(self):
        text = " ".join("".join(self.parts).split())
        self.parts.clear()
        return text

    def boundary(self):
        if self.in_cell:
            self.parts.append(" ")
        else:
            markup_region(self.regions, "html:block", self.take_text())

    def finish_cell(self):
        if self.in_cell:
            self.row.append(self.take_text())
            self.in_cell = False

    def finish_row(self):
        self.finish_cell()
        if self.row is not None and any(self.row):
            markup_region(self.regions, "html:row", " | ".join(self.row))
        self.row = None

    def handle_starttag(self, tag, attrs):
        if tag in self.ignored:
            self.skipped.append(tag)
        if self.skipped:
            return
        if tag == "tr":
            self.finish_row()
            self.boundary()
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.finish_cell()
            self.in_cell = True
        elif tag == "br":
            self.parts.append(" ")
        elif tag in self.blocks:
            self.boundary()

    def handle_endtag(self, tag):
        if self.skipped:
            if tag == self.skipped[-1]:
                self.skipped.pop()
            return
        if tag in ("tr", "table"):
            self.finish_row()
            self.boundary()
        elif tag in ("td", "th"):
            self.finish_cell()
        elif tag in self.blocks:
            self.boundary()

    def handle_data(self, data):
        if not self.skipped and (self.row is None or self.in_cell):
            self.parts.append(data)

    def close(self):
        super().close()
        self.finish_row()
        self.boundary()

def html(path):
    if path.stat().st_size > MAX_MARKUP_BYTES:
        return markup_result([], "HTML 超出静态正文提取大小限制。")
    raw = path.read_bytes()
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    parser = StaticHTML()
    try:
        parser.feed(raw.decode(encoding))
        parser.close()
    except UnicodeDecodeError:
        return markup_result([], "HTML 无法按 UTF-8 或带 BOM 的 UTF-16 解码。")
    return markup_result(parser.regions, "已提取 HTML 静态正文与表格行。脚本、样式及外部资源未加载，排版和嵌入图形关系未核验。"
                         if parser.regions else "HTML 未找到可提取的静态正文。")

class SVGTree(ET.TreeBuilder):
    def doctype(self, name, pubid, system):
        raise ValueError("svg_doctype")

def svg_text(node, namespace):
    parts, pending = [], [node]
    while pending:
        item = pending.pop()
        if isinstance(item, str):
            parts.append(item)
            continue
        if item.text:
            parts.append(item.text)
        for child in reversed(item):
            if child.tail:
                pending.append(child.tail)
            if child.tag.removeprefix(namespace) in ("tspan", "textPath", "a"):
                pending.append(child)
    return " ".join("".join(parts).split())

def svg(path):
    if path.stat().st_size > MAX_MARKUP_BYTES:
        return markup_result([], "SVG 超出静态文字提取大小限制。")
    try:
        root = ET.fromstring(path.read_bytes(), parser=ET.XMLParser(target=SVGTree()))
    except ET.ParseError:
        return markup_result([], "SVG XML 格式无效。")
    except ValueError:
        return markup_result([], "SVG 含不支持的文档类型声明，未展开实体。")
    namespace = "{http://www.w3.org/2000/svg}"
    if root.tag not in ("svg", namespace + "svg"):
        return markup_result([], "文件缺少 SVG 根元素。")
    regions, pending = [], [root]
    while pending:
        node = pending.pop()
        tag = node.tag.removeprefix(namespace)
        if tag in ("script", "style", "defs", "foreignObject", "metadata"):
            continue
        if tag in ("title", "desc", "text"):
            markup_region(regions, "svg:" + tag, svg_text(node, namespace))
        else:
            pending.extend(reversed(node))
    return markup_result(regions, "已提取 SVG 标题、说明和文本标签。箭头、连线与路径形状须对照原图核验。"
                         if regions else "SVG 未找到可提取的文字；转曲文字、图形和连线需核对原图。")

def archive(path, blobs):
    result = dict(regions=[], links=[], images=[], attachments=[], assets=[], coverage="unreadable", warnings=[])
    kinds = {"docx", "xlsx", "xls", "pdf", "txt", "md", "csv", "tsv", "json", "jsonl", "html", "htm", "svg",
             "png", "jpg", "jpeg", "tiff", "tif", "bmp", "webp", "gif"}
    expanded, entries = 0, 0
    blobs.mkdir(parents=True, exist_ok=True, mode=0o700)

    def walk(package, prefix="", depth=0):
        nonlocal expanded, entries
        names = set()
        with zipfile.ZipFile(package) as z:
            if len(z.infolist()) + entries > 200:
                result["warnings"].append("ZIP 条目总数超过 200 项，未展开：" + (prefix or "根目录"))
                return
            entries += len(z.infolist())
            for entry in z.infolist():
                name = entry.filename
                parts = name.replace("\\", "/").split("/")
                mode = stat.S_IFMT(entry.external_attr >> 16)
                if (len(name) > 400 or name.startswith("/") or "\\" in name or ":" in name or ".." in parts
                    or any(ord(ch) < 32 for ch in name) or mode not in (0, stat.S_IFREG, stat.S_IFDIR)):
                    result["warnings"].append("跳过 ZIP 中的异常路径或非普通文件。")
                    continue
                if entry.is_dir() or mode == stat.S_IFDIR:
                    continue
                name = posixpath.normpath(name)
                if name.startswith("__MACOSX/") or posixpath.basename(name) == ".DS_Store":
                    continue
                name_key = name.casefold()
                member = prefix + name
                if name_key in names:
                    result["warnings"].append("跳过重复的包内路径：" + member)
                    continue
                names.add(name_key)
                kind = Path(name).suffix.lower().lstrip(".")
                location = "zip:" + member
                item = {"name": member, "locator": location}
                result["attachments"].append(item)
                if entry.flag_bits & 1:
                    reason = "条目已加密"
                elif kind == "zip" and depth >= 1:
                    reason = "超过两层 ZIP 展开范围"
                elif kind != "zip" and kind not in kinds:
                    reason = "暂不支持该文件格式"
                elif entry.file_size > 40_000_000 or expanded + entry.file_size > 100_000_000:
                    reason = "超出单文件或解压总量限制"
                elif entry.file_size > 1_000_000 and entry.file_size > max(1, entry.compress_size) * 500:
                    reason = "压缩比超出安全限制"
                else:
                    expanded += entry.file_size
                    try:
                        with z.open(entry) as stream:
                            data = stream.read(entry.file_size + 1)
                        if len(data) != entry.file_size:
                            raise ValueError("archive_member_length")
                        if kind == "zip":
                            walk(io.BytesIO(data), member + "!/", depth + 1)
                            continue
                        digest = hashlib.sha256(data).hexdigest()
                        blob = blobs / (digest + "." + kind)
                        if not blob.exists():
                            with tempfile.NamedTemporaryFile(dir=blobs, prefix=".zip-member-") as file:
                                file.write(data)
                                file.flush()
                                try:
                                    os.link(file.name, blob)
                                except FileExistsError:
                                    pass
                        if blob.is_symlink() or hashlib.sha256(blob.read_bytes()).hexdigest() != digest:
                            raise ValueError("archive_member_digest")
                        item["materialId"] = "material-" + digest + "-" + kind
                        result["assets"].append({"hash": digest, "kind": kind, "blob": str(blob), "title": member, "locator": location})
                        continue
                    except (ValueError, OSError, NotImplementedError, RuntimeError, zipfile.BadZipFile):
                        reason = "条目损坏或压缩方式不受支持"
                result["warnings"].append(reason + "：" + member)

    try:
        walk(path)
    except (zipfile.BadZipFile, OSError):
        result["warnings"].append("ZIP 原件损坏或无法打开。")
    if result["assets"]:
        result["coverage"] = "partial"
    elif not result["warnings"]:
        result["warnings"].append("ZIP 中没有可解析的文件。")
    return result

def main():
    path, blobs = Path(sys.argv[1]), Path(sys.argv[2])
    suffix = path.suffix.lower()
    if suffix == ".docx": result = docx(path, blobs)
    elif suffix == ".xlsx": result = xlsx(path, blobs)
    elif suffix == ".xls": result = legacy_spreadsheet(path, blobs)
    elif suffix == ".pdf": result = pdf(path, blobs)
    elif suffix == ".zip": result = archive(path, blobs)
    elif suffix in (".html", ".htm"): result = html(path)
    elif suffix == ".svg": result = svg(path)
    elif suffix in [".txt", ".md", ".csv", ".tsv", ".json", ".jsonl"]:
        text = path.read_text(encoding="utf-8-sig")
        result = dict(regions=[{"id": "L%06d" % n, "locator": "L%06d" % n, "text": redact(t)} for n, t in enumerate(text.splitlines(), 1) if t.strip()],
                      links=[], images=[], attachments=[], assets=[], coverage="complete", warnings=[])
    else: result = dict(regions=[], links=[], images=[], attachments=[], assets=[], coverage="unsupported", warnings=["未支持的文件类型：" + suffix])
    if len(result["regions"]) > 100000: raise ValueError("region_limit")
    print(json.dumps(result, ensure_ascii=False))

if __name__ == "__main__":
    try: main()
    except Exception:
        # Source contents, full local paths and provider errors never become diagnostic messages.
        print(json.dumps(dict(regions=[], links=[], images=[], attachments=[], assets=[], coverage="unreadable", warnings=["解析失败：文件损坏、依赖缺失、资源上限或格式不支持。"])))
