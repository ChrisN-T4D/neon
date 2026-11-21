import base64
from pathlib import Path

import pytest

from grader_engine.extract import extract_text

FIXTURES = Path(__file__).parent / "fixtures"


def test_extract_prefers_non_empty_paper_text():
    text = extract_text(
        paper_text="Essay body here.",
        paper_base64=base64.b64encode(b"ignored").decode(),
        filename="paper.pdf",
    )
    assert text == "Essay body here."


def test_extract_plain_text_passthrough():
    text = extract_text(
        paper_text="Plain text essay.",
        paper_base64=None,
        filename="essay.txt",
    )
    assert text == "Plain text essay."


def test_extract_txt_from_base64():
    payload = base64.b64encode(b"Hello from txt file.").decode()
    text = extract_text(
        paper_text=None,
        paper_base64=payload,
        filename="submission.txt",
    )
    assert text == "Hello from txt file."


def test_extract_docx_from_base64_fixture():
    docx_bytes = (FIXTURES / "sample.docx").read_bytes()
    payload = base64.b64encode(docx_bytes).decode()
    text = extract_text(
        paper_text=None,
        paper_base64=payload,
        filename="essay.docx",
    )
    assert "Sample essay paragraph." in text


def test_extract_raises_when_no_text_source():
    with pytest.raises(ValueError, match="No text source"):
        extract_text(paper_text=None, paper_base64=None, filename="essay.txt")


def test_extract_raises_when_paper_text_empty_and_no_base64():
    with pytest.raises(ValueError, match="No text source"):
        extract_text(paper_text="   ", paper_base64=None, filename="essay.txt")


def test_extract_raises_for_unsupported_extension():
    payload = base64.b64encode(b"data").decode()
    with pytest.raises(ValueError, match="Unsupported file type"):
        extract_text(paper_text=None, paper_base64=payload, filename="essay.doc")
