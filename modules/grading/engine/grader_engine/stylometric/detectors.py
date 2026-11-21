from __future__ import annotations

import re
from dataclasses import dataclass

# Phrase lists extracted from ai-writing-detector/lib/*.ts (MIT, JohnCrickett)

AI_VOCABULARY = [
    "additionally",
    "align with",
    "crucial",
    "delve",
    "emphasiz",
    "enduring",
    "enhance",
    "foster",
    "garner",
    "highlight",
    "interplay",
    "intricat",
    "key",
    "landscape",
    "pivotal",
    "showcase",
    "tapestry",
    "testament",
    "underscore",
    "valuable",
    "vibrant",
]
AI_VOCABULARY_FULL = frozenset(
    {
        "additionally",
        "align with",
        "crucial",
        "delve",
        "enduring",
        "enhance",
        "garner",
        "highlight",
        "interplay",
        "key",
        "landscape",
        "pivotal",
        "showcase",
        "tapestry",
        "testament",
        "underscore",
        "valuable",
        "vibrant",
    }
)

UNDUE_EMPHASIS = [
    "stands as",
    "serves as",
    "is a testament to",
    "is a reminder of",
    "plays a vital role",
    "plays a significant role",
    "plays a crucial role",
    "plays a pivotal role",
    "underscores",
    "highlights",
    "impactful",
    "important to social cohesion",
    "reflects broader",
    "symboliz",
    "key turning point",
    "promotes collaboration",
    "indelible mark",
    "deeply rooted",
    "profound",
    "revolutionary",
    "reinforces",
    "healthy relationship",
    "steadfast dedication",
    "independent coverage",
    "local media",
    "regional media",
    "national media",
    "media outlets",
    "music outlets",
    "business outlets",
    "tech outlets",
    "leading expert",
    "active social media presence",
]

PROMOTIONAL = [
    "nestled",
    "in the heart of",
    "continues to captivate",
    "groundbreaking",
    "stunning",
    "natural beauty",
    "enduring",
    "lasting",
    "legacy",
    "breathtaking",
    "scenic",
    "boasts",
    "vibrant",
    "rich cultural heritage",
    "diverse tapestry",
    "fascinating",
    "worth visiting",
    "gateway",
    "seamlessly",
    "dependable",
    "value-driven",
    "commitment",
    "tangible",
    "align",
    "foster",
    "dual commitment",
    "responsible corporate",
    "communicates",
    "signature",
    "bold",
    "enhanced",
    "enhances",
    "sleek",
    "refined",
    "timeless",
    "heritage",
    "carefully",
    "thoughtfully",
    "artisan",
    "dedication",
    "exceptional",
    "remarkable",
    "extraordinary",
    "unparalleled",
    "premier",
]

VAGUE_ATTRIBUTIONS = [
    "industry reports",
    "observers have cited",
    "critics argue",
    "experts argue",
    "it is said",
    "scholars believe",
    "many believe",
    "some sources say",
    "analysts suggest",
    "research indicates",
    "studies show",
    "reports claim",
    "described",
    "is considered",
    "is believed",
    "it is believed",
    "has been shown",
    "has been cited",
    "academic consensus",
    "consensus",
    "widespread agreement",
    "most scholars",
    "most experts",
    "the general view",
    "commonly argued",
    "widely accepted",
    "commonly accepted",
    "universally acknowledged",
]

SUPERFICIAL = [
    "ensuring",
    "ensures",
    "reflecting",
    "reflects",
    "conducive to",
    "tantamount to",
    "contributing to",
    "contributing",
    "cultivating",
    "cultivate",
    "encompassing",
    "encompasses",
    "essentially",
    "fundamentally",
    "valuable insights",
    "many believe",
    "some argue",
    "observers note",
    "experts suggest",
    "it is often said",
    "sources say",
    "critics argue",
    "analysts believe",
    "commentators point out",
    "observers say",
    "many observe",
    "observers observe",
    "according to",
    "building",
]

PARTIAL_PHRASE_STARTS = frozenset(
    {
        "symboliz",
        "reinforces",
        "highlights",
        "underscores",
        "emphasiz",
        "foster",
        "intricat",
        "contribut",
        "cultivat",
        "encompass",
        "reflect",
        "ensur",
    }
)

NEGATIVE_PARALLELISM_PATTERNS = [
    re.compile(r"not\s+only\s+[^;]*?(?:,?\s+but|;)", re.I),
    re.compile(r"not\s+just\s+[^.]*?it\s+(?:is|'s)", re.I),
    re.compile(r"[.,;]\s+however|^\s*however", re.I | re.M),
    re.compile(r"not\s+\w+[^.;]*?\s+but\s+", re.I),
    re.compile(r"not\s+\w+[^.;]*?(?:\.\s+)?rather", re.I),
    re.compile(
        r"(?:not\s+\w+[^,.;—–]*?(?:,|;|—|–)\s*(?:not|no)\s+\w+[^,.;—–]*?(?:,|;|—|–)[^.;]*?just\s+)",
        re.I,
    ),
    re.compile(r"not\s+(?:who|what|which|where|when|why)\s+[^.;]*?it\s+(?:is|'s)", re.I),
]

RULE_OF_THREE_PATTERNS = [
    re.compile(
        r"\b(?:innovative|strategic|comprehensive|transformative|bold|ambitious|cutting-edge|"
        r"integrated|groundbreaking|revolutionary|dynamic|agile|scalable|robust|sophisticated|"
        r"elegant|efficient|effective|powerful|remarkable|significant|substantial|notable|"
        r"compelling|striking|impressive|outstanding|exceptional|excellent|superior|prominent|"
        r"distinct|unique|distinctive|exclusive|advanced|modern|contemporary|proven|established|"
        r"credible|reliable|trustworthy|dependable|solid|strong|meaningful|pivotal|critical|"
        r"essential|fundamental|integral|vital|crucial|key|important|influential|impactful)"
        r"(?:\s*,\s*)(?:innovative|strategic|comprehensive|transformative|bold|ambitious|"
        r"cutting-edge|integrated|groundbreaking|revolutionary|dynamic|agile|scalable|robust|"
        r"sophisticated|elegant|efficient|effective|powerful|remarkable|significant|substantial|"
        r"notable|compelling|striking|impressive|outstanding|exceptional|excellent|superior|"
        r"prominent|distinct|unique|distinctive|exclusive|advanced|modern|contemporary|proven|"
        r"established|credible|reliable|trustworthy|dependable|solid|strong|meaningful|pivotal|"
        r"critical|essential|fundamental|integral|vital|crucial|key|important|influential|impactful)"
        r"(?:\s+and\s+|\s*,\s*and\s+)(?:innovative|strategic|comprehensive|transformative|bold|"
        r"ambitious|cutting-edge|integrated|groundbreaking|revolutionary|dynamic|agile|scalable|"
        r"robust|sophisticated|elegant|efficient|effective|powerful|remarkable|significant|"
        r"substantial|notable|compelling|striking|impressive|outstanding|exceptional|excellent|"
        r"superior|prominent|distinct|unique|distinctive|exclusive|advanced|modern|contemporary|"
        r"proven|established|credible|reliable|trustworthy|dependable|solid|strong|meaningful|"
        r"pivotal|critical|essential|fundamental|integral|vital|crucial|key|important|"
        r"influential|impactful)\b",
        re.I,
    ),
    re.compile(
        r"\b(?:analyze|interpret|synthesize|innovate|implement|develop|create|design|build|"
        r"enhance|improve|optimize|achieve|deliver|provide|offer|ensure|establish|demonstrate|"
        r"illustrate|explore|examine|assess|evaluate|investigate|research|study|understand|"
        r"comprehend|address|solve|resolve|handle|manage|organize|coordinate|facilitate|"
        r"streamline|simplify|accelerate|advance|strengthen|reinforce|integrate|connect|align|"
        r"evolve|adapt)(?:\s*,\s*)(?:analyze|interpret|synthesize|innovate|implement|develop|"
        r"create|design|build|enhance|improve|optimize|achieve|deliver|provide|offer|ensure|"
        r"establish|demonstrate|illustrate|explore|examine|assess|evaluate|investigate|research|"
        r"study|understand|comprehend|address|solve|resolve|handle|manage|organize|coordinate|"
        r"facilitate|streamline|simplify|accelerate|advance|strengthen|reinforce|integrate|"
        r"connect|align|evolve|adapt)(?:\s*,\s*and\s+)(?:analyze|interpret|synthesize|innovate|"
        r"implement|develop|create|design|build|enhance|improve|optimize|achieve|deliver|"
        r"provide|offer|ensure|establish|demonstrate|illustrate|explore|examine|assess|evaluate|"
        r"investigate|research|study|understand|comprehend|address|solve|resolve|handle|manage|"
        r"organize|coordinate|facilitate|streamline|simplify|accelerate|advance|strengthen|"
        r"reinforce|integrate|connect|align|evolve|adapt)\b",
        re.I,
    ),
    re.compile(r"\b(?:\w+ing)(?:\s*,\s*)(?:\w+ing)(?:\s*,\s*and\s+)(?:\w+ing)\b", re.I),
]

OUTLINE_DESPITE = ("despite its", "despite the", "despite their", "despite")
OUTLINE_CHALLENGES = (
    "faces challenges",
    "faces several challenges",
    "face challenges",
    "presents challenges",
    "encounters challenges",
    "limitations",
    "challenges",
)
OUTLINE_POSITIVE = (
    "continues to",
    "continues to thrive",
    "remains",
    "well-positioned",
    "could enhance",
    "maintains",
    "demonstrates",
)


@dataclass(frozen=True)
class PhraseHit:
    phrase: str
    count: int


def phrase_regex(phrase: str) -> re.Pattern[str]:
    partial = phrase in PARTIAL_PHRASE_STARTS
    multi = " " in phrase
    if partial:
        body = rf"\b{re.escape(phrase)}"
    elif multi:
        body = rf"\b{re.escape(phrase)}\b"
    else:
        body = rf"\b{re.escape(phrase)}\b"
    return re.compile(body, re.I)


def count_phrase(text_lower: str, phrase: str) -> int:
    return len(phrase_regex(phrase).findall(text_lower))


def distinct_phrase_hits(text: str, phrases: list[str]) -> list[PhraseHit]:
    lower = text.lower()
    hits: list[PhraseHit] = []
    for phrase in phrases:
        count = count_phrase(lower, phrase)
        if count:
            hits.append(PhraseHit(phrase=phrase, count=count))
    return hits


def detect_negative_parallelism(text: str) -> int:
    total = 0
    for pattern in NEGATIVE_PARALLELISM_PATTERNS:
        total += len(pattern.findall(text))
    return total


def detect_rule_of_three(text: str) -> int:
    total = 0
    for pattern in RULE_OF_THREE_PATTERNS:
        total += len(pattern.findall(text))
    return total


def detect_outline_conclusions(text: str) -> int:
    lower = text.lower()
    count = 0
    for despite in OUTLINE_DESPITE:
        for match in re.finditer(re.escape(despite), lower):
            window = lower[match.start() : match.start() + 300]
            if any(c in window for c in OUTLINE_CHALLENGES) and any(
                p in window for p in OUTLINE_POSITIVE
            ):
                count += 1
    return count


_FROM_TO = re.compile(
    r"(?:from|ranging\s+from)\s+([^,\.;:\n]+)\s+to\s+([^,\.;:\n]+)(?=[,\.;:\n]|$)",
    re.I,
)


def detect_false_ranges(text: str) -> int:
    """Simplified false-range detector (rhetorical from...to without coherent scale)."""
    matches = 0
    for m in _FROM_TO.finditer(text):
        start_p, end_p = m.group(1).strip().lower(), m.group(2).strip().lower()
        if _is_likely_false_range(start_p, end_p):
            matches += 1
    return matches


def _is_likely_false_range(start: str, end: str) -> bool:
    if re.match(r"^\d+", start) and re.match(r"^\d+", end):
        return False
    qualitative = (
        ("mild", "severe"),
        ("low", "high"),
        ("small", "large"),
        ("beginner", "expert"),
    )
    if any(a in start and b in end for a, b in qualitative):
        return False
    rhetorical = (
        "cutting-edge",
        "innovative",
        "transformative",
        "comprehensive",
        "strategic",
        "groundbreaking",
        "revolutionary",
        "ecosystem",
        "synergy",
    )
    if any(w in start for w in rhetorical) or any(w in end for w in rhetorical):
        return True
    if (" and " in start or " and " in end) and not (
        start.startswith("head") and "toe" in end
    ):
        return True
    abstract = ("universe", "cosmos", "galaxy", "paradigm", "landscape", "tapestry")
    if any(a in start for a in abstract) and any(a in end for a in abstract):
        return True
    return len(start.split()) >= 2 and len(end.split()) >= 2 and start != end


def calculate_syllables(word: str) -> int:
    clean = re.sub(r"[^a-z]", "", word.lower())
    if not clean:
        return 1
    count = 0
    vowel_group = False
    for char in clean:
        is_vowel = char in "aeiouy"
        if is_vowel and not vowel_group:
            count += 1
            vowel_group = True
        elif not is_vowel:
            vowel_group = False
    if clean.endswith("e"):
        count -= 1
    if clean.endswith("le") and len(clean) > 2 and clean[-3] not in "aeiou":
        count += 1
    return max(1, count)


@dataclass
class FleschKincaidResult:
    grade_level: float
    is_ai_potential: bool
    score: float


def flesch_kincaid(text: str) -> FleschKincaidResult:
    if not (text or "").strip():
        return FleschKincaidResult(0.0, False, 0.0)
    sentence_count = len(re.findall(r"[.!?]+", text)) or 1
    words = re.findall(r"\b\w+\b", text)
    if not words:
        return FleschKincaidResult(0.0, False, 0.0)
    syllables = sum(calculate_syllables(w) for w in words)
    avg_w = len(words) / sentence_count
    avg_syl = syllables / len(words)
    grade = 0.39 * avg_w + 11.8 * avg_syl - 15.59
    grade = max(0.0, min(grade, 18.0))
    is_ai = grade > 14
    score = min((grade - 14) * 5, 25) if is_ai else 0.0
    return FleschKincaidResult(grade, is_ai, score)


@dataclass
class LexicalDiversityResult:
    type_token_ratio: float
    word_count: int
    is_ai_potential: bool
    score: float


def lexical_diversity(text: str) -> LexicalDiversityResult:
    words = re.findall(r"\b\w+\b", (text or "").lower())
    if not words:
        return LexicalDiversityResult(0.0, 0, False, 0.0)
    unique = len(set(words))
    ttr = unique / len(words)
    if len(words) < 500:
        return LexicalDiversityResult(ttr, len(words), False, 0.0)
    score = 0.0
    is_ai = False
    if ttr > 0.65:
        is_ai = True
        score = min((ttr - 0.65) * 25, 25)
    elif ttr < 0.35:
        is_ai = True
        score = min((0.35 - ttr) * 25, 25)
    return LexicalDiversityResult(ttr, len(words), is_ai, score)
