#!/bin/sh
# Refuses to run without CRON_SECRET, but exits 0 so a `restart: on-failure`
# Compose service stays stopped instead of crash-looping, while the rest of the
# stack is unaffected.
set -eu

if [ -z "${CRON_SECRET:-}" ]; then
  echo "sim-cron: CRON_SECRET is not set — background jobs are disabled." >&2
  echo "sim-cron:" >&2
  echo "sim-cron: Scheduled workflows, polling triggers, knowledge base connector" >&2
  echo "sim-cron: syncs and other background jobs will not run until it is configured." >&2
  echo "sim-cron:" >&2
  echo "sim-cron: Set CRON_SECRET for this scheduler to the same value the app has" >&2
  echo "sim-cron: (generate one with: openssl rand -hex 32, and give both the same)," >&2
  echo "sim-cron: then restart the scheduler and the app." >&2
  exit 0
fi

exec /usr/local/bin/supercronic -passthrough-logs /etc/sim/crontab
