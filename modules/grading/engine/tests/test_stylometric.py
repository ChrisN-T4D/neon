from grader_engine.stylometric.analyze import analyze_text


def test_analyze_text_flags_ai_like_prose():
    text = (
        "Additionally, this crucial landscape showcases the intricate tapestry of marriage. "
        "Experts argue that studies show a pivotal role. Despite challenges, the enduring "
        "partnership serves as a testament to profound collaboration."
    )
    result = analyze_text(text)
    assert result["_stylometric_available"] is True
    assert result["score"] >= 40
    assert result["distinct_category_count"] >= 2
    assert "AI Vocabulary" in result["pattern_categories"]


def test_analyze_text_empty():
    assert analyze_text("")["_stylometric_available"] is False
