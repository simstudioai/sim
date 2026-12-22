#!/bin/sh
# Runs the PII service's checks. pyflakes reads every module, engine.py included,
# for undefined names and unused imports, which the tests cannot see: they run the
# worker pool and the web process's planning against a stand-in engine
# (tests/fake_engine.py), so they need FastAPI but not Presidio or the spaCy models.
# Dependencies go in a local virtualenv: FastAPI at the service's pinned version,
# httpx for its test client, and regex as the image gets it (through Presidio,
# unpinned).
set -eu
cd "$(dirname "$0")/.."
[ -x .venv/bin/python ] || python3 -m venv .venv
.venv/bin/pip install --quiet --disable-pip-version-check "$(grep '^fastapi==' requirements.txt)" httpx==0.29.0 regex pyflakes==3.4.0
.venv/bin/python -m pyflakes *.py tests/*.py
exec .venv/bin/python -m unittest discover -s tests
