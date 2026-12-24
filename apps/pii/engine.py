"""NER and masking work for the Presidio service, run inside its worker processes.

Each worker process loads one AnalyzerEngine (5 large spaCy models for NER plus
regex/checksum pattern recognizers, incl. a native check-digit VIN recognizer) and
one AnonymizerEngine in `init`, then runs units of work sent by the web process
(see pool.py). A unit is bounded: a batch of short texts, one window of a long
text, a long text's pattern pass, or anonymization, so no unit holds a worker for
long. Everything here runs in one thread of one process. Spans cross the process
boundary as JSON-ready dicts (`Span`), so the web process never loads Presidio.
"""

import time
from itertools import accumulate
from typing import Any

import regex as regex_module
from fastapi.encoders import jsonable_encoder
from presidio_analyzer import (
    AnalyzerEngine,
    BatchAnalyzerEngine,
    Pattern,
    PatternRecognizer,
    RecognizerResult,
)
from presidio_analyzer.nlp_engine import NlpEngineProvider
from presidio_analyzer.predefined_recognizers import (
    AuAbnRecognizer,
    AuAcnRecognizer,
    AuMedicareRecognizer,
    AuTfnRecognizer,
    EsNieRecognizer,
    EsNifRecognizer,
    FiPersonalIdentityCodeRecognizer,
    InAadhaarRecognizer,
    InPanRecognizer,
    InPassportRecognizer,
    InVehicleRegistrationRecognizer,
    InVoterRecognizer,
    ItDriverLicenseRecognizer,
    ItFiscalCodeRecognizer,
    ItIdentityCardRecognizer,
    ItPassportRecognizer,
    ItVatCodeRecognizer,
    PlPeselRecognizer,
    SgFinRecognizer,
    SgUenRecognizer,
    SpacyRecognizer,
    UkNinoRecognizer,
)
from presidio_anonymizer import AnonymizerEngine
from presidio_anonymizer.entities import OperatorConfig, OperatorResult
from spacy.tokenizer import Tokenizer
from spacy.tokens import Doc

import piecewise
from pool import UnitRejected

# Languages served. Each needs its spaCy model installed in the image; the
# es/it/pl/fi predefined recognizers (ES_NIF, IT_FISCAL_CODE, PL_PESEL, ...)
# auto-load once their NLP engine is present.
NLP_CONFIGURATION = {
    "nlp_engine_name": "spacy",
    "models": [
        {"lang_code": "en", "model_name": "en_core_web_lg"},
        {"lang_code": "es", "model_name": "es_core_news_lg"},
        {"lang_code": "it", "model_name": "it_core_news_lg"},
        {"lang_code": "pl", "model_name": "pl_core_news_lg"},
        {"lang_code": "fi", "model_name": "fi_core_news_lg"},
    ],
}
SUPPORTED_LANGUAGES = [m["lang_code"] for m in NLP_CONFIGURATION["models"]]

# spaCy pipeline components PII detection does not use. NER depends only on
# `tok2vec` + `ner`; the parser (the most expensive stage), tagger, morphologizer,
# attribute_ruler and lemmatizer are dead weight here. Disabling them is a ~2x
# throughput win with NO change to the detected entities. The only side effect is
# that Presidio's lemma-based context score-boosting weakens slightly — an
# acceptable trade for the speed on this CPU-bound service.
NER_ONLY_DISABLE = ("parser", "tagger", "morphologizer", "attribute_ruler", "lemmatizer")

# Predefined recognizers Presidio ships but does NOT load into the default
# registry — they must be added explicitly. Each carries its own
# supported_language, so it fires under that language once its NLP model is
# loaded. en: UK/AU/IN/SG locale ids; es/it/pl/fi: national ids.
EXTRA_RECOGNIZERS = [
    UkNinoRecognizer,
    AuAbnRecognizer,
    AuAcnRecognizer,
    AuTfnRecognizer,
    AuMedicareRecognizer,
    InPanRecognizer,
    InAadhaarRecognizer,
    InVehicleRegistrationRecognizer,
    InVoterRecognizer,
    InPassportRecognizer,
    SgFinRecognizer,
    SgUenRecognizer,
    EsNifRecognizer,
    EsNieRecognizer,
    ItFiscalCodeRecognizer,
    ItDriverLicenseRecognizer,
    ItVatCodeRecognizer,
    ItPassportRecognizer,
    ItIdentityCardRecognizer,
    PlPeselRecognizer,
    FiPersonalIdentityCodeRecognizer,
]


class VinRecognizer(PatternRecognizer):
    """VIN (17 chars, A-Z/0-9 excluding I/O/Q) with ISO 3779 check-digit
    validation (position 9). Validation makes accidental matches on arbitrary
    17-char codes (request ids, SKUs, tokens) extremely unlikely. Some
    non-North-American VINs omit the check digit and are skipped — an
    intentional bias toward precision.
    """

    _TRANSLIT = {
        **{str(d): d for d in range(10)},
        "A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6, "G": 7, "H": 8,
        "J": 1, "K": 2, "L": 3, "M": 4, "N": 5, "P": 7, "R": 9,
        "S": 2, "T": 3, "U": 4, "V": 5, "W": 6, "X": 7, "Y": 8, "Z": 9,
    }
    _WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]

    def validate_result(self, pattern_text: str):
        vin = pattern_text.upper()
        if len(vin) != 17:
            return False
        try:
            total = sum(self._TRANSLIT[c] * w for c, w in zip(vin, self._WEIGHTS))
        except KeyError:
            return False
        check = total % 11
        expected = "X" if check == 10 else str(check)
        return vin[8] == expected


def _register_common_recognizers(analyzer: AnalyzerEngine) -> None:
    """Regex/checksum recognizers on top of spaCy NER + the Presidio defaults."""
    # VIN is language-agnostic, so register it under every served language —
    # a recognizer only fires for the language the caller routes to.
    vin_pattern = Pattern(name="vin", regex=r"\b[A-HJ-NPR-Z0-9]{17}\b", score=0.7)
    for language in SUPPORTED_LANGUAGES:
        analyzer.registry.add_recognizer(
            VinRecognizer(
                supported_entity="VIN",
                patterns=[vin_pattern],
                context=["vin", "vehicle", "chassis"],
                supported_language=language,
            )
        )
    for recognizer_cls in EXTRA_RECOGNIZERS:
        analyzer.registry.add_recognizer(recognizer_cls())


# spaCy's tokenizer peels a whitespace-free run one prefix or suffix at a time and
# searches the whole run again for each, so a long run such as minified JSON costs
# time quadratic in its length (about 4.5s for a 100,000-character array of small
# objects), and a pass cannot be interrupted. A run at least this
# long is instead split in linear time into single symbols and words, keeping
# word characters joined by `.`, `,` or `:` together as spaCy does (`1,2,3`,
# `example.com`) so NER does not read each piece of a number as its own entity.
# Shorter runs use spaCy's tokenizer.
TOKENIZER_RUN_CHARS = 100
_LONG_RUN = regex_module.compile(rf"(?<!\S)\S{{{TOKENIZER_RUN_CHARS},}}")
_RUN_PIECE = regex_module.compile(r"\w+(?:[.,:]\w+)*|\W")


class LongRunTokenizer:
    """spaCy tokenizer that splits runs of TOKENIZER_RUN_CHARS or more non-space
    characters in linear time and leaves the rest to spaCy's own tokenizer. The
    Doc's text is the input unchanged, because Presidio runs its pattern
    recognizers on `doc.text`."""

    def __init__(self, tokenizer: Tokenizer) -> None:
        self.tokenizer = tokenizer

    def __call__(self, text: str) -> Doc:
        if not _LONG_RUN.search(text):
            return self.tokenizer(text)
        words: list[str] = []
        spaces: list[bool] = []
        start = 0
        for run in _LONG_RUN.finditer(text):
            self._tokenize_into(text[start : run.start()], words, spaces)
            pieces = _RUN_PIECE.findall(run.group())
            words.extend(pieces)
            spaces.extend([False] * len(pieces))
            start = run.end()
            # spaCy attaches one following space to the token before it.
            if text.startswith(" ", start):
                spaces[-1] = True
                start += 1
        self._tokenize_into(text[start:], words, spaces)
        return Doc(self.tokenizer.vocab, words=words, spaces=spaces)

    def _tokenize_into(self, text: str, words: list[str], spaces: list[bool]) -> None:
        for token in self.tokenizer(text):
            words.append(token.text)
            spaces.append(bool(token.whitespace_))


def build_analyzer() -> AnalyzerEngine:
    nlp_engine = NlpEngineProvider(nlp_configuration=NLP_CONFIGURATION).create_engine()
    for nlp in getattr(nlp_engine, "nlp", {}).values():
        for pipe in NER_ONLY_DISABLE:
            if pipe in nlp.pipe_names:
                nlp.disable_pipe(pipe)
        nlp.tokenizer = LongRunTokenizer(nlp.tokenizer)
    analyzer = AnalyzerEngine(nlp_engine=nlp_engine, supported_languages=SUPPORTED_LANGUAGES)
    _register_common_recognizers(analyzer)
    return analyzer


# Every entity the spaCy NER recognizers can actually produce. A request touching
# any of these must run spaCy; a request naming only non-NER (regex/checksum)
# entities can skip it. The registry's SpacyRecognizers CLAIM every entity in
# Presidio's default NER-model mapping — including PHONE_NUMBER/AGE/ID/EMAIL,
# which exist for transformer models and which no spaCy model can emit — so the
# claimed set is intersected with the entities the loaded models' NER labels map
# onto. Without that filter, selecting PHONE_NUMBER (present in nearly every
# redaction rule) silently forces the full spaCy pass and the regex-only fast
# path never fires. The floor guarantees the core NER entities always take the
# full pass even if label introspection ever derives empty.
_SPACY_NER_FLOOR = frozenset({"PERSON", "LOCATION", "NRP", "DATE_TIME", "ORGANIZATION"})


def _producible_ner_entities(analyzer: AnalyzerEngine) -> frozenset:
    """Presidio entities some loaded spaCy model's NER labels map onto."""
    configuration = getattr(analyzer.nlp_engine, "ner_model_configuration", None)
    mapping = configuration.model_to_presidio_entity_mapping if configuration else {}
    producible = set()
    for nlp in getattr(analyzer.nlp_engine, "nlp", {}).values():
        if "ner" not in nlp.pipe_names:
            continue
        for label in nlp.get_pipe("ner").labels:
            entity = mapping.get(label)
            if entity:
                producible.add(entity)
    return frozenset(producible)


# Presidio's BatchAnalyzerEngine defaults nlp.pipe to batch_size=1, so a 2000-text
# request runs 2000 separate spaCy forward passes.
NLP_BATCH_SIZE = 256

Span = dict[str, Any]
"""A RecognizerResult as the JSON the API returns for it."""


def _spans(results: list[RecognizerResult], offset: int = 0) -> list[Span]:
    spans = jsonable_encoder([result.to_dict() for result in results])
    for span in spans:
        span["start"] += offset
        span["end"] += offset
    return spans


def _recognizer_results(spans: list[Span]) -> list[RecognizerResult]:
    return [
        RecognizerResult(
            entity_type=span["entity_type"],
            start=span["start"],
            end=span["end"],
            score=span.get("score", 1.0),
        )
        for span in spans
    ]


def _anonymize(
    text: str, spans: list[Span], operators: dict[str, OperatorConfig] | None
) -> list[tuple[str, list[OperatorResult]]]:
    """`text` anonymized a piece at a time (see piecewise.split): each piece's masked
    text and what was replaced in it, listed from its end back. A piece without spans
    stays as it is."""
    masked: list[tuple[str, list[OperatorResult]]] = []
    for piece, piece_spans in piecewise.split(text, spans):
        if not piece_spans:
            masked.append((piece, []))
            continue
        result = anonymizer.anonymize(
            text=piece, analyzer_results=_recognizer_results(piece_spans), operators=operators
        )
        masked.append((result.text, result.items))
    return masked


def _masked_text(text: str, spans: list[Span], operators: dict[str, OperatorConfig] | None) -> str:
    return "".join(piece for piece, _ in _anonymize(text, spans, operators))


class _MatchBudget:
    """Custom-pattern matching seconds a unit has left, shared by its recognizers."""

    def __init__(self, seconds: float) -> None:
        self.remaining = seconds


class BudgetedPatternRecognizer(PatternRecognizer):
    """Custom-pattern recognizer that charges its matching time to the unit's budget
    and rejects the unit once the budget is spent."""

    def __init__(self, budget: _MatchBudget, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._budget = budget

    def analyze(self, *args: Any, **kwargs: Any) -> list[RecognizerResult]:
        started = time.perf_counter()
        results = super().analyze(*args, **kwargs)
        self._budget.remaining -= time.perf_counter() - started
        if self._budget.remaining < 0:
            raise UnitRejected("Custom patterns exceeded the matching budget for this request")
        return results


def _custom_recognizers(
    patterns: list[dict[str, str]], language: str, seconds: float
) -> list[PatternRecognizer]:
    """Ad-hoc recognizers for a request's custom patterns, already validated by the
    web process, sharing this unit's `seconds` of matching time. Each pattern is a
    dict of its `entity` id, `name` and `regex`."""
    budget = _MatchBudget(seconds)
    recognizers: list[PatternRecognizer] = [
        BudgetedPatternRecognizer(
            budget,
            supported_entity=p["entity"],
            # Score 1.0 so a user's explicit pattern wins any overlap with a
            # built-in detector (e.g. spaCy tagging "EMP-123456" as ORGANIZATION
            # under detect-all). Presidio resolves overlapping spans by score, so
            # the custom replacement — not the built-in token — is applied.
            patterns=[Pattern(name=p["name"], regex=p["regex"], score=1.0)],
            supported_language=language,
        )
        for p in patterns
    ]
    return recognizers


def build_operators(
    raw_operators: dict[str, dict[str, Any]] | None,
) -> dict[str, OperatorConfig] | None:
    if not raw_operators:
        return None
    operators: dict[str, OperatorConfig] = {}
    for entity, raw_cfg in raw_operators.items():
        op_cfg = dict(raw_cfg)
        op_type = op_cfg.pop("type", "replace")
        operators[entity] = OperatorConfig(op_type, op_cfg)
    return operators


# This process's engines, set by `init` before any unit runs.
analyzer: AnalyzerEngine | None = None
batch_analyzer: BatchAnalyzerEngine | None = None
anonymizer: AnonymizerEngine | None = None
_BLANK_ARTIFACTS: dict = {}


def init() -> dict[str, Any]:
    """Load the engines into this worker process. Returns what the web process needs
    to plan work without loading any model itself."""
    global analyzer, batch_analyzer, anonymizer, _BLANK_ARTIFACTS
    analyzer = build_analyzer()
    batch_analyzer = BatchAnalyzerEngine(analyzer_engine=analyzer)
    anonymizer = AnonymizerEngine()
    # One blank NlpArtifacts per language. Passing these to analyze() skips the spaCy
    # tok2vec+ner pass entirely: the pattern recognizers still match on the raw text,
    # and SpacyRecognizer finds nothing in blank artifacts. Only context-based score
    # boosting (which needs real tokens) is unavailable, which changes nothing while
    # no score_threshold is set. Read-only, so safe to share across units.
    _BLANK_ARTIFACTS = {
        language: analyzer.nlp_engine.process_text("", language)
        for language in SUPPORTED_LANGUAGES
    }
    ner_entities = _SPACY_NER_FLOOR | (
        frozenset(
            entity
            for recognizer in analyzer.registry.recognizers
            if isinstance(recognizer, SpacyRecognizer)
            for entity in recognizer.supported_entities
        )
        & _producible_ner_entities(analyzer)
    )
    return {
        "ner_entities": ner_entities,
        "supported_entities": {
            language: analyzer.get_supported_entities(language) for language in SUPPORTED_LANGUAGES
        },
    }


def analyze_texts(
    texts: list[str],
    language: str,
    entities: list[str] | None,
    score_threshold: float | None,
    regex_only: bool,
    patterns: list[dict[str, str]],
    pattern_seconds: float,
    return_decision_process: bool = False,
) -> list[list[Span]]:
    """Spans of texts that fit one NER pass together. Regex-only requests skip spaCy
    (blank artifacts)."""
    return [
        _spans(per_text)
        for per_text in _analyze_texts(
            texts,
            language,
            entities,
            score_threshold,
            regex_only,
            patterns,
            pattern_seconds,
            return_decision_process,
        )
    ]


def _analyze_texts(
    texts: list[str],
    language: str,
    entities: list[str] | None,
    score_threshold: float | None,
    regex_only: bool,
    patterns: list[dict[str, str]],
    pattern_seconds: float,
    return_decision_process: bool = False,
) -> list[list[RecognizerResult]]:
    recognizers = _custom_recognizers(patterns, language, pattern_seconds)
    if regex_only or return_decision_process:
        results = [
            analyzer.analyze(
                text=text,
                language=language,
                entities=entities or None,
                score_threshold=score_threshold,
                return_decision_process=return_decision_process,
                nlp_artifacts=_BLANK_ARTIFACTS.get(language) if regex_only else None,
                ad_hoc_recognizers=recognizers or None,
            )
            for text in texts
        ]
    else:
        results = [
            list(per_text)
            for per_text in batch_analyzer.analyze_iterator(
                texts=texts,
                language=language,
                batch_size=NLP_BATCH_SIZE,
                entities=entities or None,
                score_threshold=score_threshold,
                ad_hoc_recognizers=recognizers or None,
            )
        ]
    return results


def mask_texts(
    texts: list[str],
    language: str,
    entities: list[str] | None,
    score_threshold: float | None,
    regex_only: bool,
    patterns: list[dict[str, str]],
    pattern_seconds: float,
    operators: dict[str, dict[str, Any]] | None,
) -> tuple[list[str], int]:
    """`analyze_texts`, then anonymization of the texts with spans. Returns the masked
    texts (unchanged where nothing was found) and how many spans were found."""
    results = _analyze_texts(
        texts, language, entities, score_threshold, regex_only, patterns, pattern_seconds
    )
    built = build_operators(operators)
    masked = [
        _masked_text(text, [result.to_dict() for result in found], built) if found else text
        for text, found in zip(texts, results)
    ]
    return masked, sum(map(len, results))


def analyze_patterns(
    text: str,
    language: str,
    entities: list[str] | None,
    score_threshold: float | None,
    patterns: list[dict[str, str]],
    pattern_seconds: float,
    return_decision_process: bool = False,
) -> list[Span]:
    """The pattern, checksum and custom recognizers over a whole long text, which have
    no length limit, so no match can straddle a window's edge. spaCy is skipped (blank
    artifacts); its entities come from `analyze_window`."""
    recognizers = _custom_recognizers(patterns, language, pattern_seconds)
    results = analyzer.analyze(
        text=text,
        language=language,
        entities=entities or None,
        score_threshold=score_threshold,
        return_decision_process=return_decision_process,
        nlp_artifacts=_BLANK_ARTIFACTS.get(language),
        ad_hoc_recognizers=recognizers or None,
    )
    return _spans(results)


def analyze_window(
    window: str,
    offset: int,
    language: str,
    entities: list[str],
    score_threshold: float | None,
    return_decision_process: bool = False,
) -> list[Span]:
    """NER over one window of a long text, with spans shifted to whole-text offsets."""
    return _spans(
        analyzer.analyze(
            text=window,
            language=language,
            entities=entities,
            score_threshold=score_threshold,
            return_decision_process=return_decision_process,
        ),
        offset,
    )


def anonymize_texts(
    items: list[tuple[str, list[Span]]],
    operators: dict[str, dict[str, Any]] | None,
) -> list[str]:
    """Masked text for each (text, spans) pair."""
    built = build_operators(operators)
    return [_masked_text(text, spans, built) for text, spans in items]


def anonymize_with_items(
    text: str,
    spans: list[Span],
    operators: dict[str, dict[str, Any]] | None,
) -> dict[str, Any]:
    """/anonymize: mask one text from caller-supplied spans, a piece at a time (see
    piecewise.split), with what was replaced at its place in the masked text."""
    pieces = _anonymize(text, spans, build_operators(operators))
    offsets = accumulate((len(piece) for piece, _ in pieces), initial=0)
    placed = list(zip(pieces, offsets))
    return {
        "text": "".join(piece for piece, _ in pieces),
        # The anonymizer lists what it replaced from the end of its text back.
        "items": [
            {
                "operator": item.operator,
                "entity_type": item.entity_type,
                "start": item.start + offset,
                "end": item.end + offset,
                "text": item.text,
            }
            for (_, items), offset in reversed(placed)
            for item in items
        ],
    }
