#!/usr/bin/env bash
# `git fetch` with a time limit and one fresh attempt. About 1 in 150 connections to github.com
# stalls in the TLS handshake until curl's 300 s connect timeout, and git has no shorter setting.
# An attempt past the limit is stalled: it is killed and tried once more, with a warning. Any
# other failure is real and fails at once, as does a second stall.
#
# Usage: git-fetch.sh <limit-seconds> <git fetch arguments...>
set -uo pipefail

limit=$1
shift
for attempt in 1 2; do
  timeout --kill-after=10s "${limit}s" git fetch "$@" && exit 0
  status=$?
  if [ "$status" -ne 124 ] && [ "$status" -ne 137 ]; then exit "$status"; fi
  echo "::warning title=git fetch stalled::attempt ${attempt} of 2 ran past ${limit} s"
done
echo "::error title=git fetch stalled::both attempts ran past ${limit} s"
exit 1
