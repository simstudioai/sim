"""Cutting a long text into pieces to anonymize one at a time.

Presidio's anonymizer rebuilds its whole text once per span, so masking a multi-MB
text with tens of thousands of spans takes minutes; masked in pieces it takes about a
second. This module imports no Presidio, so the tests can check the cutting rule
without the models.
"""

from typing import Any

Span = dict[str, Any]

# A piece costs its length times its spans, so a cut can fall once a piece is this long
# or holds this many spans. Cutting finer saves little and adds a call per piece.
PIECE_CHARS = 50_000
PIECE_SPANS = 1_000


def split(text: str, spans: list[Span]) -> list[tuple[str, list[Span]]]:
    """`text` in pieces, each with its spans made relative to it, that anonymized one at
    a time and joined equal `text` anonymized whole. A piece with spans runs from its
    first span to the end of its last; the text around and between such pieces is a
    piece of its own with none, which the anonymizer need not see. Spans that start at
    the same place keep the caller's order, so the anonymizer's stable sort by
    (start, end) orders each piece as it would the whole text.

    A cut falls only before a span that starts past the end of every earlier span, after
    a gap the anonymizer cannot merge across (see `_separates`), so spans it resolves
    together always share a piece. Spans are never empty: the analyzer drops empty
    matches."""
    pieces: list[tuple[str, list[Span]]] = []
    start = reach = 0
    group: list[Span] = []
    for span in sorted(spans, key=lambda span: span["start"]):
        if not group or (
            (span["start"] - start >= PIECE_CHARS or len(group) >= PIECE_SPANS)
            and _separates(text, reach, span["start"])
        ):
            if group:
                pieces.append((text[start:reach], group))
            pieces.append((text[reach : span["start"]], []))
            start, group = span["start"], []
        group.append({**span, "start": span["start"] - start, "end": span["end"] - start})
        reach = max(reach, span["end"])
    if group:
        pieces.append((text[start:reach], group))
    pieces.append((text[reach:], []))
    return pieces


def _separates(text: str, end: int, start: int) -> bool:
    """Whether no span ending by `end` can merge with one starting from `start`.

    The anonymizer merges two spans of one type when the text between them matches
    `^( )+$`: spaces, and with Python's `$` a final newline. Merging overlapping spans
    reorders them, so the two need not be neighbours, and either may sit anywhere on its
    side of the gap. No such text can span a gap holding a character other than a space
    or newline, or a newline before its last character. A lone newline is safe too when
    the text before it ends on something other than a space: a match would have to
    include that character, or be the newline alone."""
    gap = text[end:start]
    if gap.strip(" \n") or "\n" in gap[:-1]:
        return True
    return gap == "\n" and text[end - 1] != " "
