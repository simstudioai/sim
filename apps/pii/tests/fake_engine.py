"""A stand-in for engine.py that loads no models, for the pool and server tests.

It finds "Ada Lovelace" as a PERSON (NER, so only in windows of a long text) and
emails as EMAIL_ADDRESS (a pattern, so in the whole-text pass); a long text that
starts with REJECT is rejected by its pattern pass. A worker fails to start while
the file at FAKE_INIT_FAIL exists, and hangs while the file at FAKE_INIT_HANG
exists, and takes FAKE_INIT_SECONDS to start. FAKE_UNIT_SECONDS
makes every NER unit take that long. Units append their name to FAKE_UNIT_LOG, when
set, so a test can see which units ran and in what order.
"""

import os
import re
import time
from typing import Any

from pool import UnitRejected

NAME = "Ada Lovelace"
EMAIL = re.compile(r"\S+@example\.com")


def init() -> dict[str, Any]:
    if os.path.exists(os.environ.get("FAKE_INIT_FAIL", "")):
        raise RuntimeError("cannot load")
    if os.path.exists(os.environ.get("FAKE_INIT_HANG", "")):
        time.sleep(60)
    time.sleep(float(os.environ.get("FAKE_INIT_SECONDS", "0")))
    return {
        "ner_entities": frozenset({"PERSON"}),
        "supported_entities": {"en": ["EMAIL_ADDRESS", "PERSON"]},
    }


def _ran(name: str) -> None:
    log = os.environ.get("FAKE_UNIT_LOG")
    if log:
        with open(log, "a") as file:
            file.write(name + "\n")


def _ner_seconds() -> None:
    time.sleep(float(os.environ.get("FAKE_UNIT_SECONDS", "0")))


def _span(entity: str, start: int, end: int) -> dict[str, Any]:
    return {"entity_type": entity, "start": start, "end": end, "score": 0.85}


def _names(text: str, offset: int = 0) -> list[dict[str, Any]]:
    return [
        _span("PERSON", m.start() + offset, m.end() + offset)
        for m in re.finditer(re.escape(NAME), text)
    ]


def _emails(text: str) -> list[dict[str, Any]]:
    return [_span("EMAIL_ADDRESS", m.start(), m.end()) for m in EMAIL.finditer(text)]


def _mask(text: str, spans: list[dict[str, Any]]) -> str:
    for span in sorted(spans, key=lambda s: s["start"], reverse=True):
        text = text[: span["start"]] + f"<{span['entity_type']}>" + text[span["end"] :]
    return text


def sleep(seconds: float, value: Any = None) -> Any:
    _ran(f"sleep:{value}")
    time.sleep(seconds)
    return value


def pid() -> int:
    return os.getpid()


def crash() -> None:
    os._exit(1)


def reject(message: str) -> None:
    raise UnitRejected(message)


def fail() -> None:
    raise KeyError("boom")


def unpicklable() -> Any:
    return lambda: None


def analyze_texts(
    texts, language, entities, score_threshold, regex_only, patterns, seconds, rdp=False
):
    _ran("analyze_texts")
    if patterns:
        _ran(f"pattern_seconds:{seconds:g}")
    if not regex_only:
        _ner_seconds()
    return [_emails(text) + ([] if regex_only else _names(text)) for text in texts]


def mask_texts(
    texts, language, entities, score_threshold, regex_only, patterns, seconds, operators
):
    spans = analyze_texts(texts, language, entities, score_threshold, regex_only, patterns, seconds)
    return [_mask(t, s) for t, s in zip(texts, spans)], sum(map(len, spans))


def analyze_patterns(text, language, entities, score_threshold, patterns, seconds, rdp=False):
    _ran("analyze_patterns")
    if patterns:
        _ran(f"pattern_seconds:{seconds:g}")
    if text.startswith("REJECT"):
        raise UnitRejected("rejected by its pattern pass")
    return _emails(text)


def analyze_window(window, offset, language, entities, score_threshold, rdp=False):
    _ran(f"analyze_window:{offset}")
    _ner_seconds()
    return _names(window, offset)


def anonymize_texts(items, operators):
    _ran("anonymize_texts")
    return [_mask(text, spans) for text, spans in items]


def anonymize_with_items(text, spans, operators):
    return {"text": _mask(text, spans), "items": []}
