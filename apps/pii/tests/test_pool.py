"""WorkerPool against real worker processes running tests/fake_engine.py.

Run from apps/pii: python3 -m unittest discover -s tests
"""

import asyncio
import os
import pickle
import signal
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path[:0] = [str(Path(__file__).parent), str(Path(__file__).parents[1])]

import pool as pool_module  # noqa: E402
from pool import Job, Priority, UnitRejected, WorkerCrashed, WorkerPool  # noqa: E402


class PoolTest(unittest.IsolatedAsyncioTestCase):
    size = 2
    units_per_worker = 1000
    unit_timeout = 30.0
    start_timeout = 30.0

    async def asyncSetUp(self) -> None:
        self.log = tempfile.NamedTemporaryFile(delete=False)
        os.environ["FAKE_UNIT_LOG"] = self.log.name
        self.gave_up = 0
        self.pool = WorkerPool(
            "fake_engine",
            self.size,
            self.units_per_worker,
            self.give_up,
            unit_timeout=self.unit_timeout,
            start_timeout=self.start_timeout,
        )
        await self.pool.start()

    async def asyncTearDown(self) -> None:
        await self.pool.close()
        del os.environ["FAKE_UNIT_LOG"]
        os.unlink(self.log.name)

    def give_up(self) -> None:
        self.gave_up += 1

    def ran(self) -> list[str]:
        return Path(self.log.name).read_text().split()

    def job(self, priority: Priority = Priority.INTERACTIVE) -> Job:
        return Job(priority)

    async def workers_ready(self) -> None:
        """Wait until every worker, replacements included, is idle and loaded."""
        for _ in range(200):
            if len(self.pool._idle) == self.size:
                return
            await asyncio.sleep(0.05)
        self.fail("the pool did not get back to full size")


class FreeWorkersTest(PoolTest):
    async def test_a_free_worker_takes_the_next_unit_while_another_is_busy(self) -> None:
        busy = self.pool.submit(self.job(), "sleep", 3)
        started = time.perf_counter()
        await asyncio.gather(*(self.pool.submit(self.job(), "sleep", 0.05) for _ in range(3)))
        self.assertLess(time.perf_counter() - started, 1.5)
        busy.cancel()

    async def test_a_crashed_worker_fails_only_its_unit_and_is_replaced(self) -> None:
        crashed = self.pool.submit(self.job(), "crash")
        survivor = self.pool.submit(self.job(), "sleep", 0.5, "kept")
        with self.assertRaises(WorkerCrashed):
            await crashed
        self.assertEqual(await survivor, "kept")
        await self.workers_ready()
        started = time.perf_counter()
        await asyncio.gather(*(self.pool.submit(self.job(), "sleep", 2) for _ in range(2)))
        self.assertLess(time.perf_counter() - started, 3.5)

    async def test_the_pool_gives_up_when_replacements_keep_failing_to_start(self) -> None:
        flag = Path(self.log.name + ".fail")
        os.environ["FAKE_INIT_FAIL"] = str(flag)
        self.addCleanup(os.environ.pop, "FAKE_INIT_FAIL")
        self.addCleanup(flag.unlink, missing_ok=True)
        retry, pool_module.RESPAWN_RETRY_SECONDS = pool_module.RESPAWN_RETRY_SECONDS, 0.05
        self.addCleanup(setattr, pool_module, "RESPAWN_RETRY_SECONDS", retry)
        flag.touch()
        with self.assertRaises(WorkerCrashed):
            await self.pool.submit(self.job(), "crash")
        for _ in range(200):
            if self.gave_up:
                break
            await asyncio.sleep(0.05)
        self.assertEqual(self.gave_up, 1)

    async def test_errors_reach_the_caller_and_the_worker_keeps_serving(self) -> None:
        with self.assertRaisesRegex(UnitRejected, "too long"):
            await self.pool.submit(self.job(), "reject", "too long")
        with self.assertRaisesRegex(RuntimeError, "KeyError"):
            await self.pool.submit(self.job(), "fail")
        with self.assertRaises(RuntimeError):
            await self.pool.submit(self.job(), "unpicklable")
        # Python 3.12 raises AttributeError for a local function, later versions PicklingError.
        with self.assertRaises((pickle.PicklingError, AttributeError)):
            await self.pool.submit(self.job(), "sleep", 0, lambda: None)
        still = await self.pool.submit(self.job(), "sleep", 0, "still serving")
        self.assertEqual(still, "still serving")


class OneWorkerTest(PoolTest):
    size = 1
    units_per_worker = 2

    async def test_requests_take_turns(self) -> None:
        many = self.job()
        first = [self.pool.submit(many, "sleep", 0.2, "many") for _ in range(8)]
        await asyncio.sleep(0.05)
        await self.pool.submit(self.job(), "sleep", 0, "one")
        self.assertLessEqual(self.ran().index("sleep:one"), 2)
        await asyncio.gather(*first)

    async def test_interactive_units_run_before_background_ones(self) -> None:
        background = self.job(Priority.BACKGROUND)
        queued = [self.pool.submit(background, "sleep", 0.2, "background") for _ in range(5)]
        await asyncio.sleep(0.05)
        await self.pool.submit(self.job(Priority.INTERACTIVE), "sleep", 0, "interactive")
        self.assertEqual(self.ran().index("sleep:interactive"), 1)
        await asyncio.gather(*queued)

    async def test_background_work_gets_a_turn_while_interactive_work_waits(self) -> None:
        interactive = self.job(Priority.INTERACTIVE)
        busy = [self.pool.submit(interactive, "sleep", 0.1, "interactive") for _ in range(8)]
        await self.pool.submit(self.job(Priority.BACKGROUND), "sleep", 0, "background")
        self.assertLessEqual(self.ran().index("sleep:background"), 4)
        await asyncio.gather(*busy)

    async def test_a_unit_sent_to_a_worker_that_died_while_idle_still_runs(self) -> None:
        os.kill(await self.pool.submit(self.job(), "pid"), signal.SIGKILL)
        await asyncio.sleep(0.5)
        self.assertEqual(await self.pool.submit(self.job(), "sleep", 0, "ran"), "ran")
        self.assertEqual(self.gave_up, 0)

    async def test_a_cancelled_requests_unit_is_not_requeued(self) -> None:
        os.kill(await self.pool.submit(self.job(), "pid"), signal.SIGKILL)
        await asyncio.sleep(0.5)
        job = self.job()
        self.pool.submit(job, "sleep", 0, "cancelled")
        self.pool.cancel(job)
        await self.workers_ready()
        await self.pool.submit(self.job(), "sleep", 0, "after")
        self.assertNotIn("sleep:cancelled", self.ran())

    async def test_the_pool_keeps_serving_while_its_only_worker_is_replaced(self) -> None:
        os.environ["FAKE_INIT_SECONDS"] = "1"
        self.addCleanup(os.environ.pop, "FAKE_INIT_SECONDS")
        with self.assertRaises(WorkerCrashed):
            await self.pool.submit(self.job(), "crash")
        await asyncio.sleep(0.2)
        self.assertTrue(self.pool.serving)
        self.assertEqual(await self.pool.submit(self.job(), "sleep", 0, "waited"), "waited")

    async def test_a_worker_that_exits_while_idle_stops_serving_at_once(self) -> None:
        os.kill(await self.pool.submit(self.job(), "pid"), signal.SIGKILL)
        await asyncio.sleep(0.3)
        self.assertFalse(self.pool.serving)

    async def test_a_lone_worker_is_never_replaced(self) -> None:
        pids = {await self.pool.submit(self.job(), "pid") for _ in range(10)}
        self.assertEqual(len(pids), 1)

    async def test_cancel_drops_units_that_have_not_started(self) -> None:
        job = self.job()
        units = [self.pool.submit(job, "sleep", 0.3, "cancelled") for _ in range(5)]
        await asyncio.sleep(0.1)
        self.pool.cancel(job)
        await asyncio.sleep(1)
        self.assertEqual(self.ran().count("sleep:cancelled"), 1)
        self.assertTrue(all(unit.cancelled() for unit in units[1:]))


class StuckWorkerTest(PoolTest):
    unit_timeout = 1.0
    start_timeout = 1.0

    async def test_a_worker_stuck_on_a_unit_is_killed_and_replaced(self) -> None:
        started = time.perf_counter()
        with self.assertRaises(WorkerCrashed):
            await self.pool.submit(self.job(), "sleep", 30)
        self.assertLess(time.perf_counter() - started, 5)
        await self.workers_ready()
        self.assertEqual(await self.pool.submit(self.job(), "sleep", 0, "ok"), "ok")

    async def test_replacements_that_never_finish_starting_count_as_failed(self) -> None:
        flag = Path(self.log.name + ".hang")
        os.environ["FAKE_INIT_HANG"] = str(flag)
        self.addCleanup(os.environ.pop, "FAKE_INIT_HANG")
        self.addCleanup(flag.unlink, missing_ok=True)
        retry, pool_module.RESPAWN_RETRY_SECONDS = pool_module.RESPAWN_RETRY_SECONDS, 0.05
        self.addCleanup(setattr, pool_module, "RESPAWN_RETRY_SECONDS", retry)
        flag.touch()
        with self.assertRaises(WorkerCrashed):
            await self.pool.submit(self.job(), "crash")
        for _ in range(200):
            if self.gave_up:
                break
            await asyncio.sleep(0.05)
        self.assertEqual(self.gave_up, 1)


class RecyclingTest(PoolTest):
    units_per_worker = 2

    async def test_workers_recycle_one_at_a_time(self) -> None:
        os.environ["FAKE_INIT_SECONDS"] = "1"
        self.addCleanup(os.environ.pop, "FAKE_INIT_SECONDS")
        most_replacing = 0

        async def watch() -> None:
            nonlocal most_replacing
            while True:
                most_replacing = max(most_replacing, self.pool._replacing)
                await asyncio.sleep(0.02)

        watcher = asyncio.create_task(watch())
        pids = []
        for _ in range(8):
            pids += await asyncio.gather(*(self.pool.submit(self.job(), "pid") for _ in range(3)))
            await asyncio.sleep(0.5)
        await self.workers_ready()
        watcher.cancel()
        self.assertGreater(len(set(pids)), self.size)
        self.assertEqual(most_replacing, 1)

    async def test_a_worker_is_replaced_after_its_share_of_units(self) -> None:
        pids = []
        for _ in range(10):
            pids.append(await self.pool.submit(self.job(), "pid"))
            await self.workers_ready()
        # Each worker runs between 1 and 3 units, so 10 units need at least 4 workers.
        self.assertGreaterEqual(len(set(pids)), 4)


if __name__ == "__main__":
    unittest.main()
