import pytest
from app.services.facts import extract_facts, memory_question


@pytest.mark.parametrize("text, expected", [
    ("I prefer C#", {"favorite_programming_language": "C#"}),
    ("check ord1002", {"order_id": "ORD-1002"}),
    ("My name is O'Brien.", {"name": "O'Brien"}),
    ("My name is Alex what is my order", {"name": "Alex"}),
    ("My name is not John", {}),
])
def test_extract_facts(text, expected):
    assert extract_facts(text) == expected


def test_memory_question():
    assert memory_question("Do you remember my order?")
    assert not memory_question("Where is my order?")