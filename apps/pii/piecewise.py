"""Cutting a long text into pieces to anonymize one at a time.

Presidio's anonymizer rebuilds its whole text once per span, so masking a multi-MB
text with tens of thousands of spans takes minutes; masked in pieces of about
PIECE_CHARS it takes under a second. This module imports no Presidio, so the tests
can check the cutting rule without the models.
"""

from typing import Any

Span = dict[str, Any]

# Each piece but the last is at least this long. Cutting finer saves little: a piece's
# cost grows with its length times its spans.
PIECE_CHARS = 50_000


def split(text: str, spans: list[Span]) -> list[tuple[str, list[Span]]]:
    """`text` in pieces, each with its spans made relative to it, that anonymized one at
    a time and joined equal `text` anonymized whole. Spans keep the caller's order where
    they start at the same place, as they do in the anonymizer's own sort.

    The anonymizer resolves spans that overlap or touch, and merges spans of one type
    with only spaces between them (its test, `^( )+$`, also passes spaces before a final
    newline). A cut falls only before a span with something other than spaces and
    newlines between it and every earlier span, so spans it resolves together always
    share a piece. Spans are never empty: the analyzer drops empty matches."""
    pieces: list[tuple[str, list[Span]]] = []
    start = reach = 0
    group: list[Span] = []
    for span in sorted(spans, key=lambda span: span["start"]):
        if (
            group
            and span["start"] - start >= PIECE_CHARS
            and text[reach : span["start"]].strip(" \n")
        ):
            pieces.append((text[start : span["start"]], group))
            start, group = span["start"], []
        group.append({**span, "start": span["start"] - start, "end": span["end"] - start})
        reach = max(reach, span["end"])
    return [*pieces, (text[start:], group)]
