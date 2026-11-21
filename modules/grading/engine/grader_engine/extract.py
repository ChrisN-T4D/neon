"""Extract plain text from pasted content or uploaded file bytes."""

from __future__ import annotations

import base64
import re
from io import BytesIO

from docx import Document
from pypdf import PdfReader


def extract_text(
    *,
    paper_text: str | None,
    paper_base64: str | None,
    filename: str,
) -> str:
    """Return essay text, preferring non-empty ``paper_text`` over decoded file bytes."""
    if paper_text and paper_text.strip():
        return paper_text

    if not paper_base64 or not paper_base64.strip():
        raise ValueError(
            "No text source: provide paper_text or paper_base64 with a supported "
            "filename (.txt, .docx, .pdf)"
        )

    normalized = re.sub(r"\s+", "", paper_base64)
    if "," in normalized:
        normalized = normalized.split(",")[-1]
    raw = base64.b64decode(normalized)
    return _text_from_bytes(filename, raw)


def _text_from_bytes(filename: str, data: bytes) -> str:
    fn = (filename or "").lower()
    if fn.endswith(".txt"):
        return data.decode("utf-8")
    if fn.endswith(".docx"):
        return _text_from_docx(data)
    if fn.endswith(".pdf"):
        return _text_from_pdf(data)
    raise ValueError(
        f"Unsupported file type for extraction: {filename or 'unknown'} "
        "(use .txt, .docx, or .pdf)"
    )


def _text_from_docx(data: bytes) -> str:
    doc = Document(BytesIO(data))
    lines: list[str] = []
    for paragraph in doc.paragraphs:
        line = paragraph.text or ""
        if line.strip():
            lines.append(line)
    return "\n".join(lines)


def _text_from_pdf(data: bytes) -> str:
    reader = PdfReader(BytesIO(data))
    parts: list[str] = []
    for page in reader.pages:
        text = page.extract_text() or ""
        if text.strip():
            parts.append(text)
    return "\n\n".join(parts)
