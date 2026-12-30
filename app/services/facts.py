"""Extract explicit personal facts. Store only user-declared facts, never model guesses."""
import re

LANGUAGES = r"python|javascript|java|typescript|go|rust|c\+\+|c#"
FOODS = r"chocolate cake|ice cream|cakes?|pizza|sushi|pasta|chocolate|tacos?|burgers?"


def _compile(pattern: str) -> re.Pattern:
    return re.compile(pattern, re.IGNORECASE)


# Later patterns override earlier ones for the same key.
PATTERNS = (
    ("name", _compile(
        r"\bmy name is\s+(?!not\b)"
        r"([^\W\d_]+(?:['’ -][^\W\d_]+){0,2}?)"
        r"(?=\s+(?:and|but|what|can|where|i|my)\b|\s*[.,!?;]|\s*$)")),
    ("favorite_programming_language", _compile(
        rf"\bmy favou?rite programming language is\s+({LANGUAGES})(?![\w+#])")),
    ("favorite_programming_language", _compile(
        rf"\b(?:i prefer using|i now prefer|i prefer)\s+({LANGUAGES})(?![\w+#])")),
    ("notification_preference", _compile(
        r"\bi (?:now )?prefer\s+(email|sms|text|phone)\s+notifications?\b")),
    ("favorite_food", _compile(
        rf"\b(?:i (?:really )?(?:love|like)|my favorite food is)\s+({FOODS})\b")),
)

ORDER_ID = _compile(r"\bORD[- ]?(\d{4})\b")

MEMORY_QUESTION = _compile(
    r"\b(?:what(?:'s| is| was) my (?:name|favou?rite|order (?:number|id))"
    r"|do you (?:know|remember) my"
    r"|what (?:programming )?language do i prefer"
    r"|what (?:do i|i) (?:love|like|prefer)"
    r"|what (?:food|foods) do i (?:love|like|prefer)"
    r"|what did (?:i tell you|we discuss)"
    r"|(?:remember|know) about me"
    r"|summari[sz]e our conversation)\b")


def extract_facts(text: str) -> dict[str, str]:
    found = {}
    for key, pattern in PATTERNS:
        match = pattern.search(text)
        if match:
            found[key] = match.group(1).strip()

    order_ids = ORDER_ID.findall(text)
    if order_ids:
        found["order_id"] = f"ORD-{order_ids[-1]}"  # the last one mentioned
    return found


def memory_question(question: str) -> bool:
    return bool(MEMORY_QUESTION.search(question.replace("’", "'")))
