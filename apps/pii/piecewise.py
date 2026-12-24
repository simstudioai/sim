"""Cutting a long text into pieces to anonymize one at a time.

Presidio's anonymizer rebuilds its whole text once per span, so masking a multi-MB
text with tens of thousands of spans takes minutes; masked in pieces of about
PIECE_CHARS it takes under a second. This module imports no Presidio, so the tests
can check the cutting rule without the models.
"""

import re
from typing import Any

Span = dict[str, Any]

# The anonymizer merges two spans of one type when the text between them matches this,
# Presidio's own test. Python's `$` also matches before a final newline.
_MERGED_GAP = re.compile(r"^( )+$")

# Each piece but the last is at least this long. Cutting finer saves little: a piece's
# cost grows with its length times its spans.
PIECE_CHARS = 50_000


def split(text: str, spans: list[Span]) -> list[tuple[str, list[Span]]]:
    """`text` in pieces, each with its spans made relative to it, that anonymized one at
    a time and joined equal `text` anonymized whole. Spans that start at the same place
    keep the caller's order, so the anonymizer's stable sort by (start, end) orders each
    piece as it would the whole text.

    The anonymizer resolves spans that overlap, and merges spans of one type whose gap
    matches _MERGED_GAP. A cut falls only before a span that starts at or after the end
    of every earlier span, with a gap since then that does not match, so spans it
    resolves together always share a piece. Spans are never empty: the analyzer drops
    empty matches."""
    pieces: list[tuple[str, list[Span]]] = []
    start = reach = 0
    group: list[Span] = []
    for span in sorted(spans, key=lambda span: span["start"]):
        if (
            group
            and span["start"] - start >= PIECE_CHARS
            and span["start"] >= reach
            and not _MERGED_GAP.search(text[reach : span["start"]])
        ):
            pieces.append((text[start : span["start"]], group))
            start, group = span["start"], []
        group.append({**span, "start": span["start"] - start, "end": span["end"] - start})
        reach = max(reach, span["end"])
    return [*pieces, (text[start:], group)]
