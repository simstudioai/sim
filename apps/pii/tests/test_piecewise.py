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
        text = text[: SIZE - 10] + " " * 14 + "\n" + text[SIZE + 5 :]
        text = text[: 2 * SIZE + 500] + "\n" + text[2 * SIZE + 501 :]
        spans = [
            _span("PERSON", SIZE + 100, SIZE + 112),
            _span("PERSON", 10, 22),
            _span("PERSON", SIZE - 20, SIZE - 10),
            # Only spaces and a final newline since the name before: merged with it.
            _span("PERSON", SIZE + 5, SIZE + 15),
            # Overlaps the name before. The email after it only touches it, so may start a piece.
            _span("PHONE_NUMBER", SIZE + 10, SIZE + 20),
            _span("EMAIL_ADDRESS", SIZE + 20, SIZE + 40),
            # Contains the two after it, so no cut falls before its end.
            _span("PERSON", 2 * SIZE, 2 * SIZE + 500),
            _span("PHONE_NUMBER", 2 * SIZE + 150, 2 * SIZE + 160),
            _span("EMAIL_ADDRESS", 2 * SIZE + 200, 2 * SIZE + 212),
            # Only a newline after the long name, which the anonymizer does not merge across.
            _span("PERSON", 2 * SIZE + 501, 2 * SIZE + 513),
        ]
        split = piecewise.split(text, spans)

        self.assertEqual("".join(piece for piece, _ in split), text)
        self.assertEqual([len(piece_spans) for _, piece_spans in split], [4, 5, 1])
        restored = []
        offset = 0
        for piece, piece_spans in split:
            for span in piece_spans:
                self.assertTrue(0 <= span["start"] <= span["end"] <= len(piece))
                restored.append(
                    {**span, "start": span["start"] + offset, "end": span["end"] + offset}
                )
            offset += len(piece)
        self.assertCountEqual(restored, spans)

    def test_a_text_shorter_than_a_piece_is_one_piece(self) -> None:
        text = prose(SIZE)
        spans = [_span("EMAIL_ADDRESS", 0, 10), _span("PERSON", SIZE - 10, SIZE)]
        self.assertEqual(piecewise.split(text, spans), [(text, spans)])


if __name__ == "__main__":
    unittest.main()
