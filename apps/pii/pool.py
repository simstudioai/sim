"""Runs units of work on a fixed set of worker processes, taking turns between requests.

The web process accepts every request and queues its units here. A worker process
runs one unit at a time and takes the next one as soon as it is free, so no unit
waits behind a busy worker while another is idle, and the units of one request
(the windows of a long text) run in parallel on whichever workers are free.

The next unit comes from the highest priority with work queued, except that
background work gets every BACKGROUND_TURN-th unit while both priorities wait, so
it is never starved. Within a priority, requests take turns one unit at a time, so
a request with many units cannot hold back the others. This is the pre-fork worker
model (as in gunicorn): the pool starts its workers, supervises them and replaces
them. A worker that dies fails only the unit it was running. A worker that has run
its share of units, a randomized count, is replaced after a unit, one worker at a
time, so the workers do not all reload their models at once.
"""

import asyncio
import importlib
import logging
import math
import multiprocessing
import random
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from enum import IntEnum
from multiprocessing.connection import Connection
from typing import Any

# Own handler at INFO, in the web process and in every worker. uvicorn configures
# only its own loggers, not the root, so a bare getLogger propagates to a handler-less
# root at the default WARNING level and every info() (the per-request timing lines)
# is silently dropped. Attach a stream handler directly and stop propagation so
# timing lands in the container log stream regardless of uvicorn's config.
logger = logging.getLogger("sim.pii")
logger.setLevel(logging.INFO)
if not logger.handlers:
    _log_handler = logging.StreamHandler()
    _log_handler.setFormatter(logging.Formatter("%(levelname)s: %(name)s: %(message)s"))
    logger.addHandler(_log_handler)
    logger.propagate = False

# Seconds to wait before trying again when a replacement worker fails to start.
RESPAWN_RETRY_SECONDS = 5
# Replacements failing to start this many times in a row means the pool cannot
# recover by itself (the image or its memory limit is broken), so it gives up.
MAX_FAILED_STARTS = 3
# Seconds a worker told to stop gets to exit before it is killed.
STOP_TIMEOUT_SECONDS = 10
# While both priorities have work queued, every this-many-th unit is background work.
BACKGROUND_TURN = 4


class Priority(IntEnum):
    """Lower values run first."""

    INTERACTIVE = 0
    BACKGROUND = 1


class WorkerCrashed(Exception):
    """The worker process running a unit exited before answering."""


class UnitRejected(Exception):
    """A unit refused its input; the same input fails the same way on every attempt."""


class Job:
    """One request's queued units, scheduled as one turn-taker."""

    def __init__(self, priority: Priority) -> None:
        self.priority = priority
        self.pending: deque[_Unit] = deque()
        self.cancelled = False


class _Unit:
    __slots__ = ("job", "fn", "args", "future")

    def __init__(self, job: Job, fn: str, args: tuple[Any, ...], future: asyncio.Future) -> None:
        self.job = job
        self.fn = fn
        self.args = args
        self.future = future


class _NotSent(Exception):
    """The worker was gone before the unit could be sent, so the unit never ran."""


def _serve(conn: Connection, module_name: str) -> None:
    """A worker process: load the module's engines with its `init`, report what it
    returns, then run units until told to stop. A UnitRejected is reported as is. Any
    other error reaches the caller as a RuntimeError with its type and message, after
    the worker logs it with its traceback, so the web process never has to import the
    worker's libraries to unpickle it."""
    module = importlib.import_module(module_name)
    conn.send(module.init())
    while (message := conn.recv()) is not None:
        fn, args = message
        try:
            reply = (True, getattr(module, fn)(*args))
        except UnitRejected as error:
            reply = (False, error)
        except Exception as error:
            logger.exception("pii unit failed fn=%s", fn)
            reply = (False, RuntimeError(f"{type(error).__name__}: {error}"))
        try:
            conn.send(reply)
        except Exception as error:
            # The result or exception could not be pickled; nothing was written yet.
            conn.send((False, RuntimeError(f"{type(error).__name__}: {error}")))


class _Worker:
    def __init__(self, context: Any, module_name: str, units: float) -> None:
        self.conn, child = context.Pipe()
        self.process = context.Process(target=_serve, args=(child, module_name), daemon=True)
        self.process.start()
        child.close()
        self.units_left = units

    def ready(self) -> Any:
        return self.conn.recv()

    def run(self, fn: str, args: tuple[Any, ...]) -> tuple[bool, Any]:
        try:
            self.conn.send((fn, args))
        except OSError as error:
            raise _NotSent from error
        return self.conn.recv()

    def stop(self) -> None:
        try:
            self.conn.send(None)
        except OSError:
            pass
        self.process.join(STOP_TIMEOUT_SECONDS)
        if self.process.is_alive():
            self.process.kill()
            self.process.join()
        self.conn.close()

    def kill(self) -> None:
        self.process.kill()
        self.process.join()
        self.conn.close()


class WorkerPool:
    """`size` worker processes, each running `module_name`'s functions one at a time.

    Each worker is replaced after at least a random count of units between half and
    one and a half times `units_per_worker`: a worker that falls due while another is
    being replaced keeps serving until that replacement has loaded. A pool of one
    worker never replaces it: while its replacement loaded the models, nothing could
    run. A worker that takes longer than `start_timeout` to start or `unit_timeout` to
    run one unit is stuck, and is killed and replaced. When replacements keep failing
    to start, the pool calls `unrecoverable`, which should end the process so it is
    restarted whole."""

    def __init__(
        self,
        module_name: str,
        size: int,
        units_per_worker: int,
        unrecoverable: Callable[[], None],
        *,
        unit_timeout: float,
        start_timeout: float,
    ) -> None:
        self._context = multiprocessing.get_context("spawn")
        self._module_name = module_name
        self._size = size
        self._units_per_worker = units_per_worker
        self._unrecoverable = unrecoverable
        self._unit_timeout = unit_timeout
        self._start_timeout = start_timeout
        self._failed_starts = 0
        # Each blocking pipe exchange holds a thread: at most one per worker running a
        # unit, plus one per worker starting or stopping.
        self._threads = ThreadPoolExecutor(max_workers=2 * size, thread_name_prefix="pii-pool")
        self._idle: list[_Worker] = []
        self._workers: set[_Worker] = set()
        # Loaded and not being replaced: running a unit or idle.
        self._in_service: set[_Worker] = set()
        self._replacing = 0
        self._interactive_streak = 0
        self._queues: dict[Priority, dict[Job, None]] = {priority: {} for priority in Priority}
        self._tasks: set[asyncio.Task] = set()
        self._closed = False
        self.info: Any = None

    async def start(self) -> None:
        """Start every worker and wait until each has loaded its engines."""
        self._idle = list(await asyncio.gather(*(self._spawn() for _ in range(self._size))))

    async def close(self) -> None:
        self._closed = True
        for queue in self._queues.values():
            for job in list(queue):
                self.cancel(job)
        idle, self._idle = self._idle, []
        await asyncio.gather(*(self._blocking(worker.stop) for worker in idle))
        for task in self._tasks:
            task.cancel()
        for worker in self._workers:
            worker.kill()
        self._threads.shutdown(wait=False, cancel_futures=True)

    def submit(self, job: Job, fn: str, *args: Any) -> asyncio.Future:
        """Queue `fn(*args)` to run in a worker for `job`; returns its result's future."""
        future = asyncio.get_running_loop().create_future()
        job.pending.append(_Unit(job, fn, args, future))
        self._queues[job.priority].setdefault(job, None)
        self._dispatch()
        return future

    def cancel(self, job: Job) -> None:
        """Drop the job's units that have not started. Units already running finish,
        and their results are discarded."""
        job.cancelled = True
        while job.pending:
            job.pending.popleft().future.cancel()
        self._queues[job.priority].pop(job, None)

    def _next_unit(self) -> _Unit | None:
        interactive, background = self._queues.values()
        order = [interactive, background]
        if self._interactive_streak >= BACKGROUND_TURN - 1:
            order.reverse()
        for queue in order:
            unit = self._take(queue)
            if unit is not None:
                streak = self._interactive_streak
                self._interactive_streak = streak + 1 if queue is interactive else 0
                return unit
        return None

    @staticmethod
    def _take(queue: dict[Job, None]) -> _Unit | None:
        """The next unit of the job at the front of `queue`, which then goes to the
        back if it has more."""
        while queue:
            job = next(iter(queue))
            del queue[job]
            unit = None
            while job.pending and unit is None:
                candidate = job.pending.popleft()
                if not candidate.future.done():
                    unit = candidate
            if job.pending:
                queue[job] = None
            if unit is not None:
                return unit
        return None

    def _dispatch(self) -> None:
        while self._idle and (unit := self._next_unit()) is not None:
            self._track(self._execute(self._idle.pop(), unit))

    async def _execute(self, worker: _Worker, unit: _Unit) -> None:
        try:
            ok, value = await asyncio.wait_for(
                self._blocking(worker.run, unit.fn, unit.args), self._unit_timeout
            )
        except TimeoutError:
            logger.error("pii worker stuck on a unit; killing it fn=%s", unit.fn)
            worker.process.kill()
            if not unit.future.done():
                unit.future.set_exception(WorkerCrashed("A PII worker stopped responding"))
            self._replace(worker)
            return
        except _NotSent:
            logger.error("pii worker exited while idle; requeueing fn=%s", unit.fn)
            if not unit.future.done() and not unit.job.cancelled:
                unit.job.pending.appendleft(unit)
                self._queues[unit.job.priority].setdefault(unit.job, None)
            self._replace(worker)
            self._dispatch()
            return
        except (EOFError, OSError) as error:
            logger.error("pii worker exited mid-unit fn=%s error=%r", unit.fn, error)
            if not unit.future.done():
                unit.future.set_exception(WorkerCrashed("A PII worker exited while masking"))
            self._replace(worker)
            return
        except Exception as error:
            # The unit could not be pickled, so nothing reached the worker.
            ok, value = False, error
        if not unit.future.done():
            if ok:
                unit.future.set_result(value)
            else:
                unit.future.set_exception(value)
        worker.units_left -= 1
        # Recycle one worker at a time: one due while another is being replaced keeps
        # serving, and is recycled after a later unit.
        if worker.units_left > 0 or self._replacing:
            self._idle.append(worker)
            self._dispatch()
        else:
            self._replace(worker)

    @property
    def serving(self) -> bool:
        """Whether a worker can run units, or will once a replacement in progress has
        loaded. False when every worker has exited unnoticed, while idle, so nothing is
        recovering; a replacement that keeps failing ends the process instead."""
        return bool(self._replacing) or any(
            worker.process.is_alive() for worker in self._in_service
        )

    def _replace(self, worker: _Worker) -> None:
        """Take the worker out of service and start its replacement. Counted at once, so
        a worker that falls due in the same instant sees a replacement in progress."""
        self._in_service.discard(worker)
        self._replacing += 1
        self._track(self._respawn(worker))

    async def _respawn(self, worker: _Worker) -> None:
        try:
            await self._blocking(worker.stop)
            self._workers.discard(worker)
            while not self._closed:
                try:
                    replacement = await self._spawn()
                except Exception:
                    self._failed_starts += 1
                    logger.exception(
                        "pii worker failed to start (%d in a row)", self._failed_starts
                    )
                    if self._failed_starts >= MAX_FAILED_STARTS:
                        self._unrecoverable()
                        return
                    await asyncio.sleep(RESPAWN_RETRY_SECONDS)
                    continue
                self._failed_starts = 0
                if self._closed:
                    await self._blocking(replacement.stop)
                    return
                self._idle.append(replacement)
                self._dispatch()
                return
        finally:
            self._replacing -= 1

    async def _spawn(self) -> _Worker:
        units = (
            math.inf
            if self._size == 1
            else random.randint(self._units_per_worker // 2, self._units_per_worker * 3 // 2)
        )
        worker = _Worker(self._context, self._module_name, max(units, 1))
        self._workers.add(worker)
        try:
            self.info = await asyncio.wait_for(
                self._blocking(worker.ready), self._start_timeout
            )
        except BaseException:
            worker.kill()
            self._workers.discard(worker)
            raise
        self._in_service.add(worker)
        return worker

    def _track(self, coroutine: Any) -> None:
        task = asyncio.create_task(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _blocking(self, fn: Callable[..., Any], *args: Any) -> Any:
        return await asyncio.get_running_loop().run_in_executor(self._threads, fn, *args)
