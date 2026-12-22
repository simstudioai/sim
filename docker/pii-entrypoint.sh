#!/bin/sh
# Starts uvicorn as PID 1 (exec) so SIGTERM reaches it directly. One uvicorn process
# serves HTTP and schedules the work on PII_WORKERS worker processes it starts and
# replaces itself (apps/pii/pool.py).
set -- --host 0.0.0.0 --port 5001 --timeout-graceful-shutdown 300

# The load balancer in front keeps idle connections to this service open for 300s and
# reuses them. uvicorn's 5s default closed them first, so a request sent on a connection
# uvicorn was closing came back as an instant load-balancer 502. Keep-alive must outlast
# the load balancer's idle timeout so the load balancer is always the side that closes.
set -- "$@" --timeout-keep-alive "${PII_TIMEOUT_KEEP_ALIVE:-310}"

exec uvicorn server:app "$@"
