"""The cutting rule of piecewise.split. Presidio's own behaviour on the pieces is not
run here (the tests load no Presidio); the rule keeps together every pair of spans
the anonymizer resolves or merges, which is what makes the pieces mask the same."""

import sys
import unittest
from pathlib import Path

sys.path[:0] = [str(Path(__file__).parent), str(Path(__file__).parents[1])]

import piecewise  # noqa: E402
from fake_engine import _span  # noqa: E402

SIZE = piecewise.PIECE_CHARS


def prose(length: int) -> str:
    return ("The quarterly report covers revenue and costs.\n" * (length // 40))[:length]


class SplitTest(unittest.TestCase):
    def test_spans_the_anonymizer_resolves_together_share_a_piece(self) -> None:
        text = prose(3 * SIZE)
        spans = [
            _span("PERSON", SIZE + 600, SIZE + 612),
            _span("PERSON", 10, 22),
            # Contains the two after it, so no cut falls before its end.
            _span("PERSON", SIZE, SIZE + 500),
            _span("PHONE_NUMBER", SIZE + 150, SIZE + 160),
            _span("EMAIL_ADDRESS", SIZE + 200, SIZE + 212),
            _span("PERSON", 2 * SIZE + 700, 2 * SIZE + 712),
        ]
        split = piecewise.split(text, spans)

        self.assertEqual("".join(piece for piece, _ in split), text)
        # The text before, between, and after the pieces with spans is a piece without.
        self.assertEqual([len(piece_spans) for _, piece_spans in split], [0, 4, 0, 1, 0, 1, 0])
        restored = []
        offset = 0
        for piece, piece_spans in split:
            if piece_spans:
                self.assertEqual(min(span["start"] for span in piece_spans), 0)
                self.assertEqual(max(span["end"] for span in piece_spans), len(piece))
            for span in piece_spans:
                restored.append(
                    {**span, "start": span["start"] + offset, "end": span["end"] + offset}
                )
            offset += len(piece)
        self.assertCountEqual(restored, spans)

    def test_spans_closer_than_a_piece_are_never_cut_apart(self) -> None:
        text = prose(SIZE + 100)
        spans = [_span("EMAIL_ADDRESS", 50, 60), _span("PERSON", SIZE + 40, SIZE + 50)]
        self.assertEqual(
            piecewise.split(text, spans),
            [
                (text[:50], []),
                (
                    text[50 : SIZE + 50],
                    [_span("EMAIL_ADDRESS", 0, 10), _span("PERSON", SIZE - 10, SIZE)],
                ),
                (text[SIZE + 50 :], []),
            ],
        )

    def test_a_piece_holds_at_most_piece_spans_spans_where_it_can_be_cut(self) -> None:
        count = piecewise.PIECE_SPANS + 1
        text = prose(20 * count)
        spans = [_span("PHONE_NUMBER", 20 * i, 20 * i + 5) for i in range(count)]
        split = piecewise.split(text, spans)
        self.assertEqual(
            [len(piece_spans) for _, piece_spans in split], [0, piecewise.PIECE_SPANS, 0, 1, 0]
        )


class SeparatesTest(unittest.TestCase):
    def test_only_gaps_the_anonymizer_cannot_merge_across_separate(self) -> None:
        # (text up to the end of the earlier spans, gap, separates)
        cases = [
            ("Ada", "", False),  # touching
            ("Ada", "   ", False),  # merged across spaces
            ("Ada", "  \n", False),  # and across spaces before a final newline
            ("Ada ", "\n", False),  # a match could start at the space before
            ("Ada", "\n", True),
            ("Ada", "\n\n", True),
            ("Ada", "\n ", True),
            ("Ada", " and ", True),
            ("Ada", "\t", True),
        ]
        for before, gap, separates in cases:
            text = before + gap + "Lovelace"
            with self.subTest(before=before, gap=gap):
                self.assertEqual(
                    piecewise._separates(text, len(before), len(before) + len(gap)), separates
                )

    def test_a_span_starting_before_the_earlier_spans_end_is_not_separated(self) -> None:
        self.assertFalse(piecewise._separates("Ada Lovelace", 8, 4))


if __name__ == "__main__":
    unittest.main()
