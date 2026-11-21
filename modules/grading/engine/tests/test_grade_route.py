def test_grade_requires_assignment(client):
    r = client.post(
        "/v1/grade",
        json={
            "rubric": "x",
            "max_points": 10,
            "filename": "a.txt",
            "paper_text": "hi",
        },
    )
    assert r.status_code == 422  # missing assignment
