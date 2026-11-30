"""File validation, text extraction and chunking. Pure functions, no database."""

import io
import re
import zipfile
from dataclasses import dataclass
from pathlib import PurePath

from pypdf import PdfReader

PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TEXT = "text/plain"
MARKDOWN = "text/markdown"
EXTENSIONS = {".pdf": PDF, ".docx": DOCX, ".txt": TEXT, ".md": MARKDOWN, ".markdown": MARKDOWN}

CHUNK_CHARS = 1000
OVERLAP_CHARS = 150


class InvalidFile(ValueError):
    pass


@dataclass
class Section:
    text: str
    page: int | None = None
    heading: str | None = None


@dataclass
class ChunkDraft:
    text: str
    page: int | None
    heading: str | None


def detect_mime(filename: str, content: bytes) -> str:
    """Trust file contents, not the extension or client-sent content type."""
    ext = PurePath(filename).suffix.lower()
    if ext not in EXTENSIONS:
        raise InvalidFile("Unsupported file type. Upload PDF, DOCX, TXT or Markdown.")
    if not content:
        raise InvalidFile("File is empty.")
    mime = EXTENSIONS[ext]
    if mime == PDF and not content.startswith(b"%PDF-"):
        raise InvalidFile("File is not a valid PDF.")
    if mime == DOCX:
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as z:
                if "word/document.xml" not in z.namelist():
                    raise InvalidFile("File is not a valid Word document.")
        except zipfile.BadZipFile as e:
            raise InvalidFile("File is not a valid Word document.") from e
    if mime in (TEXT, MARKDOWN):
        if b"\x00" in content:
            raise InvalidFile("Text file contains binary data.")
        try:
            content.decode("utf-8")
        except UnicodeDecodeError as e:
            raise InvalidFile("Text files must be UTF-8 encoded.") from e
    return mime


def title_from_filename(filename: str) -> str:
    stem = PurePath(filename).stem
    return re.sub(r"[_\-]+", " ", stem).strip()[:300] or "Untitled"


def extract(content: bytes, mime: str) -> tuple[list[Section], int | None]:
    """Return text sections (with page or heading) and page count when the format has pages."""
    if mime == PDF:
        try:
            reader = PdfReader(io.BytesIO(content))
            pages = [Section(_clean(p.extract_text() or ""), page=i + 1) for i, p in enumerate(reader.pages)]
        except Exception as e:  # pypdf raises many exception types on malformed input
            raise InvalidFile(f"Could not read PDF: {e}") from e
        return [p for p in pages if p.text], len(reader.pages)
    if mime == DOCX:
        return _docx_sections(content), None
    return _markdown_sections(content.decode("utf-8")), None


def _clean(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("­", "")
    text = re.sub(r"[ \t]+", " ", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _docx_sections(content: bytes) -> list[Section]:
    from docx import Document as Docx

    sections: list[Section] = []
    heading: str | None = None
    buf: list[str] = []

    def flush() -> None:
        if buf:
            sections.append(Section(_clean("\n\n".join(buf)), heading=heading))
            buf.clear()

    for para in Docx(io.BytesIO(content)).paragraphs:
        text = para.text.strip()
        if not text:
            continue
        if (para.style.name or "").lower().startswith(("heading", "title")):
            flush()
            heading = text[:300]
        else:
            buf.append(text)
    flush()
    return sections


_MD_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")


def _markdown_sections(text: str) -> list[Section]:
    sections: list[Section] = []
    heading: str | None = None
    buf: list[str] = []
    for line in text.splitlines():
        m = _MD_HEADING.match(line)
        if m:
            if "".join(buf).strip():
                sections.append(Section(_clean("\n".join(buf)), heading=heading))
            buf = []
            heading = m.group(2)[:300]
        else:
            buf.append(line)
    if "".join(buf).strip():
        sections.append(Section(_clean("\n".join(buf)), heading=heading))
    return sections


_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def chunk_sections(sections: list[Section], size: int = CHUNK_CHARS, overlap: int = OVERLAP_CHARS) -> list[ChunkDraft]:
    """Pack paragraphs into ~size-char chunks.

    Chunks never cross a page or heading boundary, so every citation points at
    one page or section. Consecutive chunks share a sentence-aligned overlap so
    a fact split across a boundary still lands whole in one chunk.
    """
    out: list[ChunkDraft] = []
    for sec in sections:
        units: list[str] = []
        for para in re.split(r"\n\s*\n", sec.text):
            para = para.strip()
            if not para:
                continue
            if len(para) <= size:
                units.append(para)
            else:
                units.extend(_split_long(para, size))

        current = ""
        for unit in units:
            if current and len(current) + len(unit) + 2 > size:
                out.append(ChunkDraft(current, sec.page, sec.heading))
                tail = _tail(current, overlap)
                current = f"{tail}\n\n{unit}" if tail else unit
            else:
                current = f"{current}\n\n{unit}" if current else unit
        if current.strip():
            out.append(ChunkDraft(current, sec.page, sec.heading))
    return out


def _split_long(para: str, size: int) -> list[str]:
    parts, cur = [], ""
    for sent in _SENTENCE.split(para):
        while len(sent) > size:  # a "sentence" with no punctuation (tables, lists): hard split
            parts.append(sent[:size])
            sent = sent[size:]
        if cur and len(cur) + len(sent) + 1 > size:
            parts.append(cur)
            cur = sent
        else:
            cur = f"{cur} {sent}".strip()
    if cur:
        parts.append(cur)
    return parts


def _tail(text: str, overlap: int) -> str:
    if overlap <= 0:
        return ""
    sents = _SENTENCE.split(text)
    tail = ""
    for s in reversed(sents):
        if len(tail) + len(s) > overlap:
            break
        tail = f"{s} {tail}".strip()
    return tail
