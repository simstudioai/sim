"""Combined Presidio REST service: analyzer + anonymizer on one port.

This process serves HTTP. It splits each request into bounded units of work (a
batch of short texts, one window of a long text, a long text's pattern pass, or
anonymization) and queues them on a pool of worker processes (pool.py), each of
which runs units on its own copy of the engines (engine.py: 5 large spaCy models
for NER plus regex/checksum pattern recognizers, and the anonymizer). Each request
is one job in the pool, which takes turns between jobs and runs interactive
requests ahead of background ones.
"""

import asyncio
import os
import signal
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal

import regex as regex_module
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, model_validator

from pool import Job, Priority, UnitRejected, WorkerCrashed, WorkerPool, logger

Span = dict[str, Any]

# Worker processes per task, each with its own copy of the models (about 3.3 GB).
PII_WORKERS = int(os.environ.get("PII_WORKERS", "1"))
# Units a worker runs, on average, before it is replaced with a fresh process: a
# worker's memory grows with uptime.
PII_WORKER_MAX_UNITS = int(os.environ.get("PII_WORKER_MAX_UNITS", "8000"))

# A text longer than this runs NER in windows of this many characters, following
# spaCy's guidance to segment long documents, and short texts share NER passes of at
# most this many characters. One NER pass costs memory that grows with its length
# (about 3GB for 900,000 characters), enough to get a worker OOM-killed, and stays
# under spaCy's `max_length`, which it refuses with error E088. It is also the unit
# the pool schedules, so it caps how long a request waits for a free worker.
# Smaller windows shorten that wait at about the same total cost, but cut through
# more words, and NER can tag the piece of a word left at a window's edge.
NER_WINDOW_CHARS = 50_000
# How much of the previous window each window repeats. Far longer than any entity
# spaCy tags, so an entity cut by one window's edge lies whole inside the next.
NER_WINDOW_OVERLAP = 1_000

# Seconds one request may take, counted from before it is queued, so time spent
# waiting for a free worker counts too. Past it the request fails with a 400 and its
# units not yet started are dropped, so a text too long to finish in time costs at
# most this much work, and none of it is still queued after its caller has given up.
# Keep it below the timeout of any proxy in front of the service.
ANALYSIS_BUDGET_SECONDS = float(os.environ.get("PII_ANALYSIS_BUDGET_SECONDS", "240"))

# Seconds one request may spend matching its custom patterns, summed over every
# pattern and text. REGEX_TIMEOUT_SECONDS bounds only one pattern on one text, so
# without this a batch could cost texts x patterns x that timeout. The units that
# run a request's patterns each get an equal share, so however many run at once,
# together they spend no more than this.
CUSTOM_PATTERN_BUDGET_SECONDS = 60

def _restart() -> None:
    """End this process (gracefully, as a deploy would) so the orchestrator starts a
    fresh one, rather than keep accepting requests no worker can run."""
    logger.critical("pii workers cannot be replaced; shutting down")
    os.kill(os.getpid(), signal.SIGTERM)


pool = WorkerPool(
    "engine",
    PII_WORKERS,
    PII_WORKER_MAX_UNITS,
    _restart,
    # No unit may take longer than a whole request is allowed to.
    unit_timeout=ANALYSIS_BUDGET_SECONDS,
    # Loading the models takes about three minutes.
    start_timeout=600,
)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    logger.info("starting %d pii workers", PII_WORKERS)
    await pool.start()
    yield
    await pool.close()


app = FastAPI(title="Sim Presidio", docs_url=None, redoc_url=None, lifespan=lifespan)


@app.exception_handler(UnitRejected)
async def unit_rejected(_request: Request, exc: UnitRejected) -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": str(exc)})


@app.exception_handler(WorkerCrashed)
async def worker_crashed(_request: Request, exc: WorkerCrashed) -> JSONResponse:
    """503 like a restarting service: the same request on a fresh worker can succeed."""
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.exception_handler(RequestValidationError)
async def request_validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
    """422 without FastAPI's echo of each offending input value, which would copy
    request text (possibly PII) into the error."""
    return JSONResponse(
        status_code=422,
        content={
            "detail": [
                {
                    "loc": list(error.get("loc", ())),
                    "msg": error.get("msg", ""),
                    "type": error.get("type", ""),
                }
                for error in exc.errors()
            ]
        },
    )


_SURROGATE = regex_module.compile(r"[\ud800-\udfff]")


def _has_surrogate(value: Any) -> bool:
    if isinstance(value, str):
        return _SURROGATE.search(value) is not None
    if isinstance(value, dict):
        return any(_has_surrogate(k) or _has_surrogate(v) for k, v in value.items())
    if isinstance(value, list):
        return any(_has_surrogate(item) for item in value)
    return False


class RequestModel(BaseModel):
    """Base for every request body. JSON can carry an escaped unpaired UTF-16
    surrogate that decodes into a str with no UTF-8 encoding; echoing it in the
    response would fail as an opaque 500, so reject it up front as a 422. Every
    request is parsed on the one event loop, so the check scans strings in place
    rather than copying the body."""

    @model_validator(mode="before")
    @classmethod
    def _require_utf8_encodable(cls, data: Any) -> Any:
        if _has_surrogate(data):
            raise ValueError("body contains an unpaired surrogate")
        return data


# Internal entity id assigned to the i-th user-supplied custom pattern. Never
# surfaced: the anonymizer maps it back to the pattern's chosen `replacement`, and
# callers relabel any leftover CUSTOM_<i> span to the pattern's display name.
CUSTOM_ENTITY_PREFIX = "CUSTOM_"


class CustomPattern(BaseModel):
    """A user-supplied regex pattern. Matches are replaced with `replacement`,
    wrapped in angle brackets (see `_wrap_token`)."""

    regex: str
    replacement: str = ""
    name: str = ""


def _wrap_token(replacement: str) -> str:
    """Wrap the redaction token in angle brackets so custom matches read like the
    built-in Presidio tokens (`<PERSON>`, `<EMAIL_ADDRESS>`). A value the user
    already bracketed is left as-is so it never double-wraps to `<<X>>`."""
    if len(replacement) >= 2 and replacement.startswith("<") and replacement.endswith(">"):
        return replacement
    return f"<{replacement}>"


def custom_operators(patterns: list[CustomPattern] | None) -> dict[str, dict[str, Any]]:
    """Raw replace-operator per custom pattern, keyed by its internal entity id."""
    return {
        f"{CUSTOM_ENTITY_PREFIX}{i}": {"type": "replace", "new_value": _wrap_token(p.replacement)}
        for i, p in enumerate(patterns or [])
    }


class RequestContext:
    """One request's job in the pool, and when it arrived, which starts its budget."""

    def __init__(self, priority: Priority, arrived: float) -> None:
        self.started = arrived
        self.job = Job(priority)

    def elapsed_ms(self) -> float:
        return (time.perf_counter() - self.started) * 1000

    def submit(self, fn: str, *args: Any) -> "asyncio.Future[Any]":
        return pool.submit(self.job, fn, *args)

    async def run(self, units: list["asyncio.Future[Any]"]) -> list[Any]:
        """Await this request's units within its budget. On any failure, including
        the budget running out, its units not yet started are dropped."""
        try:
            return await asyncio.wait_for(
                asyncio.gather(*units),
                ANALYSIS_BUDGET_SECONDS - (time.perf_counter() - self.started),
            )
        except BaseException as error:
            pool.cancel(self.job)
            for unit in units:
                # Units still running may fail later; nothing awaits them now.
                unit.add_done_callback(_discard_result)
            if not isinstance(error, TimeoutError):
                raise
            logger.warning("analysis budget exceeded elapsed_ms=%.1f", self.elapsed_ms())
            raise HTTPException(
                status_code=400,
                detail=f"This request exceeded the {ANALYSIS_BUDGET_SECONDS:g}s analysis budget",
            ) from None


def _discard_result(unit: "asyncio.Future[Any]") -> None:
    if not unit.cancelled():
        unit.exception()


async def _arrival() -> float:
    """When the request arrived, before any of its work is queued: an async
    dependency runs on the event loop as soon as the body is read."""
    return time.perf_counter()


Arrival = Annotated[float, Depends(_arrival)]


def _batches(texts: list[str], indices: list[int]) -> list[list[int]]:
    """Group texts, in order, into units of at most NER_WINDOW_CHARS characters (a
    longer text is a unit on its own)."""
    batches: list[list[int]] = []
    batch_chars = 0
    for i in indices:
        if not batches or batch_chars + len(texts[i]) > NER_WINDOW_CHARS:
            batches.append([])
            batch_chars = 0
        batches[-1].append(i)
        batch_chars += len(texts[i])
    return batches


class Analysis:
    """One request's analysis parameters, resolved, and the units that carry it out."""

    def __init__(
        self,
        language: str,
        entities: list[str] | None,
        score_threshold: float | None,
        patterns: list[CustomPattern] | None,
    ) -> None:
        self.language = language
        self.score_threshold = score_threshold
        self.patterns = custom_patterns(patterns)
        self.entities = resolve_entities(entities, [p["entity"] for p in self.patterns])
        self.regex_only = self._regex_only()

    def _regex_only(self) -> bool:
        """True when the spaCy NLP pass can be skipped: the request names entities,
        none require spaCy NER, and no positive score_threshold is set. The
        blank-artifacts fast path drops context-based score boosting, which can only
        change what is returned when a threshold gates a match between its base and
        context-boosted score — so fall back to the full path whenever a threshold is
        in play."""
        return (
            bool(self.entities)
            and pool.info["ner_entities"].isdisjoint(self.entities)
            and (self.score_threshold is None or self.score_threshold <= 0)
        )

    def _window_entities(self) -> list[str]:
        """The requested built-in entities this language serves that windows must
        find, or all of them when `entities` is empty (detect-all). Without a
        score_threshold that is only what spaCy NER produces; with one it also
        includes the pattern entities, whose context-boosted score can decide
        whether a match clears the threshold and needs the real NLP artifacts only a
        window has."""
        served = set(pool.info["supported_entities"].get(self.language, []))
        if self.score_threshold is None or self.score_threshold <= 0:
            served &= pool.info["ner_entities"]
        return sorted(served if not self.entities else served.intersection(self.entities))

    def is_long(self, text: str) -> bool:
        """Analyzed in windows: longer than one NER pass, unless spaCy is skipped."""
        return not self.regex_only and len(text) > NER_WINDOW_CHARS

    def submit_texts(
        self,
        request: RequestContext,
        texts: list[str],
        pattern_seconds: float,
        operators: dict[str, dict[str, Any]] | None = None,
        return_decision_process: bool = False,
    ) -> "asyncio.Future[Any]":
        """One unit for short texts: their spans, or with `operators` their masked
        text (see engine.analyze_texts and engine.mask_texts)."""
        args = (
            texts,
            self.language,
            self.entities,
            self.score_threshold,
            self.regex_only,
            self.patterns,
            pattern_seconds,
        )
        if operators is not None:
            return request.submit("mask_texts", *args, operators)
        return request.submit("analyze_texts", *args, return_decision_process)

    def submit_long(
        self,
        request: RequestContext,
        text: str,
        pattern_seconds: float,
        return_decision_process: bool = False,
    ) -> list["asyncio.Future[Any]"]:
        """Units analyzing a text longer than NER_WINDOW_CHARS; see `merge_long`.

        Pattern, checksum, and custom recognizers have no length limit, so one unit
        runs them over the whole text and no match can straddle a cut. Only NER runs
        in overlapping windows (see NER_WINDOW_CHARS), asked for just its own
        entities, plus the pattern entities when a score_threshold makes context
        scoring matter (see `_window_entities`). Each window is its own unit, so the
        windows run in parallel on whichever workers are free."""
        units = [
            request.submit(
                "analyze_patterns",
                text,
                self.language,
                self.entities,
                self.score_threshold,
                self.patterns,
                pattern_seconds,
                return_decision_process,
            )
        ]
        window_entities = self._window_entities()
        if not window_entities:
            return units
        step = NER_WINDOW_CHARS - NER_WINDOW_OVERLAP
        for start in range(0, len(text), step):
            units.append(
                request.submit(
                    "analyze_window",
                    text[start : start + NER_WINDOW_CHARS],
                    start,
                    self.language,
                    window_entities,
                    self.score_threshold,
                    return_decision_process,
                )
            )
            if start + NER_WINDOW_CHARS >= len(text):
                break
        return units

    @staticmethod
    def merge_long(results: list[Any]) -> list[Span]:
        """A long text's spans from its `submit_long` units' results. Every window's
        spans are kept: NER reads context, so a window can find a name its neighbour
        missed or cut short. A span found more than once keeps its highest score, and
        overlapping spans of one type are merged by the anonymizer."""
        pattern_spans, *windows = results
        unique: dict[tuple[str, int, int], Span] = {}
        for span in [*pattern_spans, *(span for window in windows for span in window)]:
            key = (span["entity_type"], span["start"], span["end"])
            if key not in unique or span["score"] > unique[key]["score"]:
                unique[key] = span
        return list(unique.values())

    def _submit(
        self,
        request: RequestContext,
        texts: list[str],
        operators: dict[str, dict[str, Any]] | None,
    ) -> tuple[list[tuple[list[int], "asyncio.Future[Any]"]], list[tuple[int, list[Any]]]]:
        """Queue units for every text: short texts share units, each long text gets
        its own. Returns each short batch with its unit, and each long text's index
        with its units."""
        short: list[int] = []
        long: list[int] = []
        for i, text in enumerate(texts):
            (long if self.is_long(text) else short).append(i)
        batches = _batches(texts, short)
        # Each batch and each long text's pattern pass runs the custom patterns once.
        seconds = CUSTOM_PATTERN_BUDGET_SECONDS / max(len(batches) + len(long), 1)
        return (
            [
                (batch, self.submit_texts(request, [texts[i] for i in batch], seconds, operators))
                for batch in batches
            ],
            [(i, self.submit_long(request, texts[i], seconds)) for i in long],
        )

    @staticmethod
    def _units(
        batches: list[tuple[list[int], "asyncio.Future[Any]"]],
        longs: list[tuple[int, list[Any]]],
    ) -> list["asyncio.Future[Any]"]:
        return [*(unit for _, unit in batches), *(unit for _, units in longs for unit in units)]

    async def analyze(self, request: RequestContext, texts: list[str]) -> list[list[Span]]:
        """Spans per text, in order, within the request's budget."""
        batches, longs = self._submit(request, texts, None)
        await request.run(self._units(batches, longs))
        spans: list[list[Span]] = [[] for _ in texts]
        for batch, unit in batches:
            for i, found in zip(batch, unit.result()):
                spans[i] = found
        for i, units in longs:
            spans[i] = self.merge_long([unit.result() for unit in units])
        return spans

    async def mask(
        self, request: RequestContext, texts: list[str], operators: dict[str, dict[str, Any]]
    ) -> tuple[list[str], int]:
        """Masked texts, in order, and how many spans were found, within the request's
        budget. A short batch is analyzed and masked in one unit; a long text is
        masked in a unit of its own once all its windows are analyzed."""
        batches, longs = self._submit(request, texts, operators)
        await request.run(self._units(batches, longs))
        masked = list(texts)
        span_count = 0
        for batch, unit in batches:
            batch_masked, batch_spans = unit.result()
            for i, text in zip(batch, batch_masked):
                masked[i] = text
            span_count += batch_spans
        long_spans = [(i, self.merge_long([unit.result() for unit in units])) for i, units in longs]
        to_mask = [(i, spans) for i, spans in long_spans if spans]
        anonymized = await request.run(
            [
                request.submit("anonymize_texts", [(texts[i], spans)], operators)
                for i, spans in to_mask
            ]
        )
        for (i, _), [text] in zip(to_mask, anonymized):
            masked[i] = text
        return masked, span_count + sum(len(spans) for _, spans in long_spans)


def resolve_entities(
    req_entities: list[str] | None, custom_entity_ids: list[str]
) -> list[str] | None:
    """Effective entity filter.

    `None` means detect-all built-ins (the guardrails "empty selection = detect
    everything" convention); the ad-hoc custom recognizers still fire under `None`,
    so adding a custom pattern augments detect-all rather than silently disabling
    the built-in detectors. An explicit list — including the empty list, which is
    the data-retention "only these custom patterns" shape — is used verbatim, with
    the custom ids appended."""
    if req_entities is None:
        return None
    return list(req_entities) + custom_entity_ids


class AnalyzeRequest(RequestModel):
    text: str
    language: str = "en"
    entities: list[str] | None = None
    score_threshold: float | None = None
    return_decision_process: bool = False
    patterns: list[CustomPattern] | None = None


class AnalyzeBatchRequest(RequestModel):
    texts: list[str]
    language: str = "en"
    entities: list[str] | None = None
    score_threshold: float | None = None
    patterns: list[CustomPattern] | None = None


class AnonymizeRequest(RequestModel):
    text: str
    analyzer_results: list[dict[str, Any]] = []
    anonymizers: dict[str, dict[str, Any]] | None = None
    operators: dict[str, dict[str, Any]] | None = None
    patterns: list[CustomPattern] | None = None


class AnonymizeBatchItem(BaseModel):
    text: str
    analyzer_results: list[dict[str, Any]] = []


class AnonymizeBatchRequest(RequestModel):
    items: list[AnonymizeBatchItem] = []
    anonymizers: dict[str, dict[str, Any]] | None = None
    operators: dict[str, dict[str, Any]] | None = None
    patterns: list[CustomPattern] | None = None


class RedactRequest(RequestModel):
    text: str
    language: str = "en"
    entities: list[str] | None = None
    score_threshold: float | None = None
    anonymizers: dict[str, dict[str, Any]] | None = None
    operators: dict[str, dict[str, Any]] | None = None
    patterns: list[CustomPattern] | None = None


class RedactBatchRequest(RequestModel):
    texts: list[str]
    language: str = "en"
    entities: list[str] | None = None
    score_threshold: float | None = None
    anonymizers: dict[str, dict[str, Any]] | None = None
    operators: dict[str, dict[str, Any]] | None = None
    patterns: list[CustomPattern] | None = None
    # "background" work (log masking) yields to "interactive" work (a run waiting on it).
    priority: Literal["interactive", "background"] = "interactive"


def custom_patterns(patterns: list[CustomPattern] | None) -> list[dict[str, str]]:
    """Custom patterns as the engine takes them, each with its internal entity id.

    Each regex is compiled here so a malformed pattern fails fast as a 400 rather
    than surfacing later as an opaque analyze-time 500."""
    resolved: list[dict[str, str]] = []
    for i, p in enumerate(patterns or []):
        try:
            regex_module.compile(p.regex)
        except regex_module.error as exc:
            raise HTTPException(
                status_code=400, detail=f"Invalid custom pattern regex: {exc}"
            ) from exc
        entity = f"{CUSTOM_ENTITY_PREFIX}{i}"
        resolved.append({"entity": entity, "name": p.name or entity, "regex": p.regex})
    return resolved


def resolve_operators(
    anonymizers: dict[str, dict[str, Any]] | None,
    operators: dict[str, dict[str, Any]] | None,
    patterns: list[CustomPattern] | None,
) -> dict[str, dict[str, Any]]:
    """Merge the caller's operators with the per-custom-pattern replace operators."""
    raw = dict(anonymizers or operators or {})
    raw.update(custom_operators(patterns))
    return raw


# Async so it answers on the event loop, however much work is queued. It fails while no
# worker is in service (all of them crashed or being replaced), so a load balancer sends
# requests elsewhere and an orchestrator can restart a container that does not recover.
@app.get("/health")
async def health() -> JSONResponse:
    if not pool.serving:
        return JSONResponse(status_code=503, content={"status": "no worker in service"})
    return JSONResponse(content={"status": "ok"})


@app.get("/supportedentities")
async def supported_entities(language: str = "en") -> list[str]:
    return pool.info["supported_entities"].get(language, [])


@app.post("/analyze")
async def analyze(req: AnalyzeRequest, arrived: Arrival) -> list[Span]:
    request = RequestContext(Priority.INTERACTIVE, arrived)
    analysis = Analysis(req.language, req.entities, req.score_threshold, req.patterns)
    if analysis.is_long(req.text):
        results = Analysis.merge_long(
            await request.run(
                analysis.submit_long(
                    request, req.text, CUSTOM_PATTERN_BUDGET_SECONDS, req.return_decision_process
                )
            )
        )
    else:
        [[results]] = await request.run(
            [
                analysis.submit_texts(
                    request,
                    [req.text],
                    CUSTOM_PATTERN_BUDGET_SECONDS,
                    return_decision_process=req.return_decision_process,
                )
            ]
        )
    logger.info(
        "analyze lang=%s chars=%d entities=%d duration_ms=%.1f",
        req.language,
        len(req.text),
        len(results),
        request.elapsed_ms(),
    )
    return results


@app.post("/analyze_batch")
async def analyze_batch(req: AnalyzeBatchRequest, arrived: Arrival) -> list[list[Span]]:
    """Analyze many texts, returning one span list per input in request order — the
    batched counterpart to /analyze."""
    request = RequestContext(Priority.INTERACTIVE, arrived)
    analysis = Analysis(req.language, req.entities, req.score_threshold, req.patterns)
    return await analysis.analyze(request, req.texts)


@app.post("/anonymize")
async def anonymize(req: AnonymizeRequest, arrived: Arrival) -> dict[str, Any]:
    request = RequestContext(Priority.INTERACTIVE, arrived)
    operators = resolve_operators(req.anonymizers, req.operators, req.patterns)
    [result] = await request.run(
        [request.submit("anonymize_with_items", req.text, req.analyzer_results, operators)]
    )
    logger.info(
        "anonymize chars=%d spans=%d duration_ms=%.1f",
        len(req.text),
        len(req.analyzer_results),
        request.elapsed_ms(),
    )
    return result


@app.post("/anonymize_batch")
async def anonymize_batch(req: AnonymizeBatchRequest, arrived: Arrival) -> dict[str, list[str]]:
    """Mask many texts, returning masked text per item in request order — the batched
    counterpart to /anonymize. Anonymization is pure string work (no NLP), so callers
    should send only items with detected spans."""
    request = RequestContext(Priority.INTERACTIVE, arrived)
    operators = resolve_operators(req.anonymizers, req.operators, req.patterns)
    texts = [item.text for item in req.items]
    batches = _batches(texts, list(range(len(texts))))
    masked = await request.run(
        [
            request.submit(
                "anonymize_texts",
                [(req.items[i].text, req.items[i].analyzer_results) for i in batch],
                operators,
            )
            for batch in batches
        ]
    )
    return {"texts": [text for batch in masked for text in batch]}


@app.post("/redact")
async def redact(req: RedactRequest, arrived: Arrival) -> dict[str, str]:
    """Analyze + anonymize one text in a single round-trip (the combined counterpart
    to /analyze followed by /anonymize). Returns masked text; a text with no detected
    PII passes through unchanged."""
    request = RequestContext(Priority.INTERACTIVE, arrived)
    analysis = Analysis(req.language, req.entities, req.score_threshold, req.patterns)
    operators = resolve_operators(req.anonymizers, req.operators, req.patterns)
    [masked], span_count = await analysis.mask(request, [req.text], operators)
    logger.info(
        "redact lang=%s chars=%d spans=%d duration_ms=%.1f",
        req.language,
        len(req.text),
        span_count,
        request.elapsed_ms(),
    )
    return {"text": masked}


@app.post("/redact_batch")
async def redact_batch(req: RedactBatchRequest, arrived: Arrival) -> dict[str, list[str]]:
    """Analyze + anonymize many texts in a single round-trip (the combined counterpart
    to /analyze_batch followed by /anonymize_batch). Returns masked text per input in
    request order; texts with no detected PII pass through unchanged."""
    request = RequestContext(
        Priority.BACKGROUND if req.priority == "background" else Priority.INTERACTIVE, arrived
    )
    analysis = Analysis(req.language, req.entities, req.score_threshold, req.patterns)
    operators = resolve_operators(req.anonymizers, req.operators, req.patterns)
    masked, span_count = await analysis.mask(request, req.texts, operators)
    logger.info(
        "redact_batch lang=%s texts=%d chars=%d entities=%s nlp=%s spans=%d priority=%s "
        "duration_ms=%.1f",
        req.language,
        len(req.texts),
        sum(map(len, req.texts)),
        len(analysis.entities) if analysis.entities else "all",
        "skip" if analysis.regex_only else "full",
        span_count,
        req.priority,
        request.elapsed_ms(),
    )
    return {"texts": masked}
