from grader_engine.rubric import _prompt_scoring


def test_prompt_scoring_includes_student_paper():
    system, user = _prompt_scoring(
        assignment="Write about systems theory.",
        rubric="- Theory (2 pts)",
        max_pts=2.0,
        paper="When I look at the Nguyen family through systems theory, I notice circular patterns.",
        section_summaries=[{"id": "s1", "wc": 12}],
        integrity=None,
    )
    assert "STUDENT SUBMISSION" in user
    assert "Nguyen family" in user
    assert "ASSIGNMENT:" in user
    assert system
