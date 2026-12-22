"""The web process's planning (short batches, long-text windows, the analysis budget)
against real worker processes running tests/fake_engine.py.

Run from apps/pii: python3 -m unittest discover -s tests
"""

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import PropertyMock, patch

sys.path[:0] = [str(Path(__file__).parent), str(Path(__file__).parents[1])]

from fastapi.testclient import TestClient  # noqa: E402

import server  # noqa: E402
from pool import WorkerPool  # noqa: E402

FILLER = "The quarterly report covers revenue, costs, and the hiring plan.\n"


def prose(length: int) -> str:
    return (FILLER * (length // len(FILLER) + 1))[:length]


class ServerTest(unittest.TestCase):
    workers = 4
    unit_seconds = 0.0
    budget_seconds = 240.0

    def setUp(self) -> None:
        self.log = tempfile.NamedTemporaryFile(delete=False)
        os.environ["FAKE_UNIT_LOG"] = self.log.name
        os.environ["FAKE_UNIT_SECONDS"] = str(self.unit_seconds)
        self.saved = server.pool, server.ANALYSIS_BUDGET_SECONDS
        server.pool = WorkerPool(
            "fake_engine", self.workers, 1000, self.fail, unit_timeout=30, start_timeout=30
        )
        server.ANALYSIS_BUDGET_SECONDS = self.budget_seconds
        self.client = TestClient(server.app)
        self.client.__enter__()

    def tearDown(self) -> None:
        self.client.__exit__(None, None, None)
        server.pool, server.ANALYSIS_BUDGET_SECONDS = self.saved
        for name in ("FAKE_UNIT_LOG", "FAKE_UNIT_SECONDS"):
            del os.environ[name]
        os.unlink(self.log.name)

    def ran(self) -> list[str]:
        return Path(self.log.name).read_text().split()


class WindowsTest(ServerTest):
    def test_names_at_window_edges_are_found_once_and_masked(self) -> None:
        name = "Ada Lovelace"
        step = server.NER_WINDOW_CHARS - server.NER_WINDOW_OVERLAP
        # One name across the first window's end, one inside the overlap two windows
        # share, one near the end, and an email for the whole-text pattern pass.
        text = list(prose(3 * server.NER_WINDOW_CHARS))
        for at in (server.NER_WINDOW_CHARS - 5, step + 10, len(text) - 40):
            text[at : at + len(name)] = name
        text[100:121] = "mail ada@example.com "
        text = "".join(text)

        spans = self.client.post("/analyze", json={"text": text}).json()
        self.assertEqual(
            sorted(span["entity_type"] for span in spans), ["EMAIL_ADDRESS", *["PERSON"] * 3]
        )

        masked = self.client.post(
            "/redact_batch", json={"texts": [text, f"short {name}"], "priority": "background"}
        ).json()["texts"]
        self.assertNotIn(name, masked[0])
        self.assertEqual(masked[0].count("<PERSON>"), 3)
        self.assertIn("mail <EMAIL_ADDRESS> ", masked[0])
        self.assertEqual(masked[1], "short <PERSON>")

    def test_a_regex_only_request_is_not_windowed(self) -> None:
        text = prose(2 * server.NER_WINDOW_CHARS) + " ada@example.com"
        masked = self.client.post(
            "/redact_batch", json={"texts": [text], "entities": ["EMAIL_ADDRESS"]}
        ).json()["texts"]
        self.assertTrue(masked[0].endswith(" <EMAIL_ADDRESS>"))
        self.assertEqual(self.ran(), ["analyze_texts"])


class ValidationTest(ServerTest):
    def test_a_body_with_an_unpaired_surrogate_is_rejected_and_an_emoji_is_not(self) -> None:
        unpaired = '{"texts": ["call Ada \\ud800 now"]}'
        response = self.client.post(
            "/redact_batch", content=unpaired, headers={"content-type": "application/json"}
        )
        self.assertEqual(response.status_code, 422)
        self.assertNotIn("Ada", response.text)
        emoji = self.client.post("/redact_batch", json={"texts": ["fine \U0001F600"]})
        self.assertEqual(emoji.json(), {"texts": ["fine \U0001F600"]})


class HealthTest(ServerTest):
    def test_health_fails_while_no_worker_is_in_service(self) -> None:
        self.assertEqual(self.client.get("/health").status_code, 200)
        with patch.object(WorkerPool, "serving", new_callable=PropertyMock, return_value=False):
            self.assertEqual(self.client.get("/health").status_code, 503)


class PatternBudgetTest(ServerTest):
    def test_a_requests_pattern_units_share_one_custom_pattern_budget(self) -> None:
        texts = [prose(30_000) for _ in range(3)] + [prose(2 * server.NER_WINDOW_CHARS)]
        patterns = [{"regex": r"EMP-\d{6}", "replacement": "EMPLOYEE_ID"}]
        response = self.client.post("/redact_batch", json={"texts": texts, "patterns": patterns})
        self.assertEqual(response.status_code, 200)
        shares = [unit for unit in self.ran() if unit.startswith("pattern_seconds:")]
        self.assertEqual(shares, ["pattern_seconds:15"] * 4)


class ParallelWindowsTest(ServerTest):
    unit_seconds = 1.0

    def test_a_long_texts_windows_run_in_parallel(self) -> None:
        text = prose(4 * server.NER_WINDOW_CHARS - 4 * server.NER_WINDOW_OVERLAP)
        started = time.perf_counter()
        response = self.client.post("/redact", json={"text": text})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(sum(unit.startswith("analyze_window") for unit in self.ran()), 4)
        # One after another they would take 4 s.
        self.assertLess(time.perf_counter() - started, 2.5)


class BudgetTest(ServerTest):
    workers = 1
    unit_seconds = 0.6
    budget_seconds = 1.0

    def test_a_request_past_its_budget_fails_and_its_queued_units_are_dropped(self) -> None:
        text = prose(6 * server.NER_WINDOW_CHARS)
        response = self.client.post("/redact", json={"text": text})
        self.assertEqual(response.status_code, 400)
        self.assertIn("1s analysis budget", response.json()["detail"])
        time.sleep(1.5)
        windows = sum(unit.startswith("analyze_window") for unit in self.ran())
        self.assertLess(windows, 4)
        self.assertEqual(self.client.post("/redact", json={"text": "fine"}).status_code, 200)

    def test_a_failed_unit_drops_the_rest_of_its_request(self) -> None:
        text = "REJECT " + prose(6 * server.NER_WINDOW_CHARS)
        response = self.client.post("/redact", json={"text": text})
        self.assertEqual(response.status_code, 400)
        self.assertIn("rejected by its pattern pass", response.json()["detail"])
        time.sleep(1)
        self.assertLess(sum(unit.startswith("analyze_window") for unit in self.ran()), 2)


if __name__ == "__main__":
    unittest.main()
