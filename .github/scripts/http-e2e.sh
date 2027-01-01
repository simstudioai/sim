#!/usr/bin/env bash
# Runs one end-to-end suite group over real HTTP, each against its own app: `next dev`, except
# CI groups, which reuse the production build from `e2e-build`.
# The job extracts it into apps/sim/.next before running these suites.
#
# Usage: http-e2e.sh <scim|cli|workflow-stop-after|desktop-inbox|assistant-actions|organization-search|search-permissions|browser-extension|browser-extension-native|browser-extension-navigation|browser-extension-composer|browser-extension-capture|browser-extension-access|project-files|markdown-viewer|markdown-viewer-chromium|markdown-viewer-webkit|sign-in-lockout|sign-out-storage|sso-oidc|mobile|public-routes|visual-tour|visual-tour-stress>   (run from apps/sim)
#
# The job provides DATABASE_URL, BETTER_AUTH_SECRET, ENCRYPTION_KEY and a Redis on 127.0.0.1:6379
# (Redis is required, so every app and realtime server gets REDIS_URL); each group sets the rest of
# its app's environment here. Reports and server logs land in $RUNNER_TEMP/e2e.
#
# Under `next dev` the first request cold-compiles the app under Turbopack, which takes 60-185s on
# a healthy CI runner and has run past 300s on a degraded one. The readiness deadline, about three
# times the healthy worst case, only has to catch a hung boot: an exited server fails immediately,
# and either way the server log tail lands in the job log.
#
# Each app starts from an empty Turbopack dev cache: a cache written under other NEXT_PUBLIC_*
# values, by a server that `next dev` SIGKILLs 100ms after SIGTERM, can panic Turbopack or wedge a
# route compile on restore. It runs in its own session under an E2E_APP tag, and stop-session.sh
# returns only once every process in that session or carrying that tag has exited (Next's
# telemetry flush runs detached and still writes .next/dev).
set -euo pipefail

group=${1:?usage: http-e2e.sh <scim|cli|workflow-stop-after|desktop-inbox|assistant-actions|organization-search|search-permissions|browser-extension|browser-extension-native|browser-extension-navigation|browser-extension-composer|browser-extension-capture|browser-extension-access|project-files|markdown-viewer|markdown-viewer-chromium|markdown-viewer-webkit|sign-in-lockout|sign-out-storage|sso-oidc|mobile|public-routes|visual-tour|visual-tour-stress>}

# The Playwright browsers each group drives, as install-playwright.sh arguments (mobile chooses its
# own below). `http-e2e.sh <group> --install-browsers` installs just these and exits, so CI can
# install them while it waits for the production build rather than after it. `--browser-engine` prints
# the engine whose system packages the group needs, or nothing.
case "$group" in
  scim) group_browsers=(chromium) ;;
  assistant-actions|organization-search|sign-in-lockout|sign-out-storage|visual-tour|visual-tour-stress) group_browsers=(--only-shell chromium) ;;
  browser-extension|browser-extension-*) group_browsers=(--no-shell chromium) ;;
  markdown-viewer) group_browsers=(--only-shell chromium webkit) ;;
  markdown-viewer-chromium) group_browsers=(--only-shell chromium) ;;
  markdown-viewer-webkit) group_browsers=(--only-shell webkit) ;;
  *) group_browsers=() ;;
esac
if [ "${2:-}" = --browser-engine ]; then
  if [ "${#group_browsers[@]}" -gt 0 ]; then echo "${group_browsers[-1]}"; fi
  exit 0
fi
if [ "${2:-}" = --install-browsers ]; then
  if [ "${#group_browsers[@]}" -gt 0 ]; then
    exec bash "$GITHUB_WORKSPACE/.github/scripts/install-playwright.sh" "${group_browsers[@]}"
  fi
  exit 0
fi

report_dir="$RUNNER_TEMP/e2e"
ready_timeout_seconds=600
export REDIS_URL=${REDIS_URL:-redis://127.0.0.1:6379}
mkdir -p "$report_dir"

server_pid=''
app_tag=''
server_log=''
status_log=''
realtime_pid=''
round_trips_pid=''
round_trips_log=''
realtime_tag=''
realtime_log=''
browsers_pid=''
local_app_url=''
# `dev` or `start`; a group sets it before start_app.
app_server=${E2E_APP_SERVER:-dev}

finish() {
  local status=$?
  if [ -n "$server_pid" ]; then
    bash "$GITHUB_WORKSPACE/.github/scripts/stop-session.sh" "$server_pid" "$app_tag" || status=1
    wait "$server_pid" 2>/dev/null || true
    if [ -n "$status_log" ] && [ "$app_server" = start ]; then
      # `next start` logs no requests; RouteHandler's closing line for each API request carries
      # its status (an unhandled error's line is a 500 without one) and duration.
      jq -Rr 'fromjson? | objects | select(.module == "RouteHandler" and .duration != null
        and ((.path // "") | startswith("/api/")))
        | "\(.method) \(.path) \(.status // 500) in \(.duration)ms"' \
        "$server_log" > "$status_log"
    elif [ -n "$status_log" ]; then
      awk '/^ (GET|POST|PUT|PATCH|DELETE|HEAD) \/api\// { print }' "$server_log" > "$status_log"
    fi
    if [ "$status" -ne 0 ]; then
      tail -n 200 "$server_log"
    fi
  fi
  if [ -n "$realtime_pid" ]; then
    bash "$GITHUB_WORKSPACE/.github/scripts/stop-session.sh" "$realtime_pid" "$realtime_tag" || status=1
    wait "$realtime_pid" 2>/dev/null || true
    if [ "$status" -ne 0 ]; then
      tail -n 100 "$realtime_log"
    fi
  fi
  if [ -n "$round_trips_pid" ]; then
    kill "$round_trips_pid" 2>/dev/null || true
    if [ "$status" -ne 0 ]; then tail -n 20 "$round_trips_log"; fi
  fi
  if [ -n "$browsers_pid" ]; then
    kill -- "-$browsers_pid" 2>/dev/null || true
    wait "$browsers_pid" 2>/dev/null || true
  fi
  exit "$status"
}
trap finish EXIT

start_browser_install() {
  local name=$1
  shift
  browsers_log="$report_dir/$name-playwright-install.log"
  setsid --wait bash "$GITHUB_WORKSPACE/.github/scripts/install-playwright.sh" "$@" > "$browsers_log" 2>&1 &
  browsers_pid=$!
}

wait_for_browsers() {
  if ! wait "$browsers_pid"; then
    browsers_pid=''
    tail -n 100 "$browsers_log"
    echo "::error::Playwright browser install failed."
    exit 1
  fi
  browsers_pid=''
}

# start_app <name> <port> <label> [record-http-status]
start_app() {
  local name=$1 port=$2 label=$3
  server_log="$report_dir/$name-next.log"
  if [ "${4:-}" = record-http-status ]; then
    status_log="$report_dir/$name-http-status.log"
  fi
  app_tag="$name-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$$"
  local_app_url="http://127.0.0.1:$port"
  export NEXT_PUBLIC_APP_URL="${E2E_APP_PUBLIC_URL:-$local_app_url}"
  export DISABLE_TELEMETRY=true NEXT_TELEMETRY_DISABLED=1
  if [ "$app_server" = start ]; then
    if [ ! -f .next/BUILD_ID ]; then
      echo "::error::No production build in apps/sim/.next for next start."
      exit 1
    fi
    # Production logs only errors by default; INFO writes the RouteHandler lines the status log
    # reads.
    E2E_APP="$app_tag" LOG_LEVEL=INFO setsid node ../../node_modules/next/dist/bin/next start \
      --hostname 127.0.0.1 --port "$port" > "$server_log" 2>&1 &
  else
    rm -rf .next/dev
    E2E_APP="$app_tag" setsid node ../../node_modules/next/dist/bin/next dev --hostname 127.0.0.1 \
      --port "$port" > "$server_log" 2>&1 &
  fi
  server_pid=$!
  wait_ready "$server_pid" "$local_app_url/api/health" "$label app"
  if [ "$app_server" = start ]; then warm_app "$label"; fi
}

# warm_app <label>: `next start` loads each server bundle on its first request (next.config.ts
# turns off preloadEntriesOnStart), and on a runner the page, server-rendering and route bundles
# each block the event loop for seconds while they load, after /api/health already answers.
# Without this, a suite's first page load pays for all of them inside its first assertion's wait.
# The sign-in page, the session route and an organization page load them, untimed, before a suite
# starts. The proxy sends an organization page request without a session cookie to a bare /login
# before any page code runs, so that request carries a cookie the proxy only checks is present.
# The organization layout then rejects the session and redirects to sign-in with a callbackUrl
# back to the page, which proves the page's bundles loaded.
warm_app() {
  local path response
  for path in /login /api/auth/get-session; do
    if ! curl --silent --output /dev/null --max-time 120 "$local_app_url$path"; then
      echo "::error::Local $1 app did not answer $path while loading its server bundles."
      exit 1
    fi
  done
  if ! response=$(curl --silent --include --max-time 120 \
    --cookie 'better-auth.session_token=warm-up' "$local_app_url/o/warm-up/search"); then
    echo "::error::Local $1 app did not answer an organization page while loading its bundles."
    exit 1
  fi
  if ! grep -qF 'callbackUrl=%2Fo%2Fwarm-up' <<< "$response"; then
    echo "::error::Local $1 app answered the organization page before its layout ran:"
    head -n 20 <<< "$response"
    exit 1
  fi
}

# start_realtime <name> <port>: the Socket.IO server the app's browser clients connect to, so pages
# render connected rather than under a "Reconnecting..." notification. Start after start_app, which
# exports the app URL the server allows as an origin; NEXT_PUBLIC_SOCKET_URL must already be set
# when the app starts.
start_realtime() {
  local name=$1 port=$2
  realtime_tag="$name-realtime-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$$"
  realtime_log="$report_dir/$name-realtime.log"
  (cd ../realtime && PORT="$port" E2E_APP="$realtime_tag" exec setsid bun run start \
    > "$realtime_log" 2>&1) &
  realtime_pid=$!
  wait_ready "$realtime_pid" "http://127.0.0.1:$port/health" "$name realtime server"
}

# wait_ready <pid> <health-url> <label>
wait_ready() {
  local pid=$1 url=$2 label=$3
  local started=$SECONDS
  until curl --fail --silent --max-time 10 "$url" > /dev/null; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "::error::Local $label exited during startup."
      exit 1
    fi
    if [ $((SECONDS - started)) -ge "$ready_timeout_seconds" ]; then
      echo "::error::Local $label did not become ready within $ready_timeout_seconds seconds."
      exit 1
    fi
    sleep 2
  done
  echo "Local $label ready after $((SECONDS - started))s"
}

case "$group" in
  scim)
    export NEXT_PUBLIC_FORCE_HOSTED=true
    export BILLING_ENABLED=true
    export ENTERPRISE_ENABLED=true
    export SCIM_ENABLED=true
    export SSO_ENABLED=true
    export ORGANIZATIONS_ENABLED=true
    export INTERNAL_API_SECRET=scim-http-ci-local-secret-at-least-32-characters
    export DB_TX_TRIPWIRE=throw
    export NEXT_PUBLIC_CHAT_DISABLED=true
    export SIM_LINKS=true
    export PEOPLE=true
    export CRON_SECRET=people-directory-sync-local-e2e-secret
    start_browser_install people "${group_browsers[@]}"
    start_app scim 3017 SCIM record-http-status
    wait_for_browsers
    export PEOPLE_E2E_SCREENSHOT_DIR="$report_dir/people-ui-report.json.artifacts"
    SCIM_E2E_BASE_URL="$local_app_url" \
    SCIM_E2E_DATABASE_URL="$DATABASE_URL" \
    SCIM_E2E_REDIS_URL="$REDIS_URL" \
    SCIM_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    SCIM_E2E_REPORT_PATH="$report_dir/scim-e2e-report.json" \
      bun run test:scim:e2e
    VERSION_COMPARE_E2E_BASE_URL="$local_app_url" \
    VERSION_COMPARE_E2E_DATABASE_URL="$DATABASE_URL" \
    VERSION_COMPARE_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    VERSION_COMPARE_E2E_REPORT_PATH="$report_dir/version-compare-http-report.json" \
      bun run test:workflow-version-compare:e2e
    WORKFLOW_SOURCE_E2E_BASE_URL="$local_app_url" \
    WORKFLOW_SOURCE_E2E_DATABASE_URL="$DATABASE_URL" \
    WORKFLOW_SOURCE_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    WORKFLOW_SOURCE_E2E_REPORT_PATH="$report_dir/workflow-source-e2e-report.json" \
      bun run test:workflow-source:e2e
    WORKFLOW_SOURCE_APPLY_E2E_BASE_URL="$local_app_url" \
    WORKFLOW_SOURCE_APPLY_E2E_DATABASE_URL="$DATABASE_URL" \
    WORKFLOW_SOURCE_APPLY_E2E_REPORT_PATH="$report_dir/workflow-source-apply-e2e-report.json" \
      bun run test:workflow-source-apply:e2e
    WORKSPACE_SOURCE_E2E_BASE_URL="$local_app_url" \
    WORKSPACE_SOURCE_E2E_DATABASE_URL="$DATABASE_URL" \
    WORKSPACE_SOURCE_E2E_REPORT_PATH="$report_dir/workspace-source-e2e-report.json" \
      bun run test:workspace-source:e2e
    SIM_LINKS_E2E_BASE_URL="$local_app_url" \
    SIM_LINKS_E2E_DATABASE_URL="$DATABASE_URL" \
    SIM_LINKS_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    SIM_LINKS_E2E_REPORT_PATH="$report_dir/sim-links-e2e-report.json" \
      bun run test:sim-links:e2e
    PEOPLE_E2E_BASE_URL="$local_app_url" \
    PEOPLE_E2E_DATABASE_URL="$DATABASE_URL" \
    PEOPLE_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    PEOPLE_E2E_REPORT_PATH="$report_dir/people-e2e-report.json" \
      bun run test:people:e2e
    ;;

  # The search suites serve their own fixtures in-process and need no app. They share this group
  # because they finish in seconds. Self-hosted, so runs are not admitted through hosted billing.
  cli)
    for search in google-content lucid zoom google-meet; do
      report_var="SEARCH_$(echo "$search" | tr 'a-z-' 'A-Z_')_REPORT_PATH"
      env NEXT_PUBLIC_APP_URL=http://127.0.0.1:3040 NEXT_PUBLIC_FORCE_HOSTED=false \
        "$report_var=$report_dir/search-$search.json" \
        bun "scripts/test-search-$search-e2e.ts"
    done
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export INTERNAL_API_SECRET=cli-http-ci-local-secret-at-least-32-characters
    export SIM_MCP_URL=http://mcp.sim.test/mcp
    # The app reaches Postgres through a relay that counts round trips, for the API contract suite.
    round_trips_log="$report_dir/postgres-round-trips.log"
    ROUND_TRIPS_RELAY_PORT=5433 ROUND_TRIPS_CONTROL_PORT=5434 ROUND_TRIPS_DATABASE_URL="$DATABASE_URL" \
      bun --no-env-file scripts/postgres-round-trips.ts > "$round_trips_log" 2>&1 &
    round_trips_pid=$!
    wait_ready "$round_trips_pid" http://127.0.0.1:5434 'Postgres round-trip relay'
    relay_database_url="${DATABASE_URL/:5432/:5433}"
    if [ "$relay_database_url" = "$DATABASE_URL" ]; then
      echo "::error::DATABASE_URL must name port 5432, so the app can be pointed at the relay."
      exit 1
    fi
    DATABASE_URL="$relay_database_url" start_app cli 3018 CLI
    MCP_HOST_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    MCP_HOST_E2E_REPORT_PATH="$report_dir/mcp-host-e2e-report.json" \
      bun --no-env-file scripts/test-mcp-host-e2e.ts
    MCP_PUBLISHING_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    MCP_PUBLISHING_E2E_DATABASE_URL="$DATABASE_URL" \
    MCP_PUBLISHING_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    MCP_PUBLISHING_E2E_REPORT_PATH="$report_dir/mcp-publishing-e2e-report.json" \
      bun --no-env-file scripts/test-mcp-publishing-e2e.ts
    CLI_LATENCY_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    CLI_LATENCY_E2E_DATABASE_URL="$DATABASE_URL" \
    CLI_LATENCY_E2E_RUNS=1 \
    CLI_LATENCY_E2E_WARMUP=1 \
    CLI_LATENCY_E2E_REPORT_PATH="$report_dir/cli-run-latency-report.json" \
      bun run test:cli-run-latency:e2e
    API_CONTRACT_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    API_CONTRACT_E2E_DATABASE_URL="$DATABASE_URL" \
    API_CONTRACT_E2E_ROUND_TRIPS_URL=http://127.0.0.1:5434 \
    API_CONTRACT_E2E_REPORT_PATH="$report_dir/api-contract-report.json" \
      bun run test:api-contract:e2e
    ;;

  # Self-hosted, so runs are not admitted through hosted billing's usage reservation.
  workflow-stop-after)
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export CRON_SECRET=stop-after-e2e-local-cron-secret
    export INTERNAL_API_SECRET=stop-after-http-ci-local-secret-at-least-32-characters
    export DB_TX_TRIPWIRE=throw
    export NEXT_PUBLIC_CHAT_DISABLED=true
    start_app workflow-stop-after 3018 workflow record-http-status
    STOP_AFTER_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    STOP_AFTER_E2E_DATABASE_URL="$DATABASE_URL" \
    STOP_AFTER_E2E_REPORT_PATH="$report_dir/workflow-stop-after-http-report.json" \
    STOP_AFTER_E2E_CRON_SECRET="$CRON_SECRET" \
      bun run test:workflow-stop-after:e2e
    ;;

  desktop-inbox|assistant-actions|organization-search|search-permissions)
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export COPILOT_TOOL_PERMISSIONS_ENABLED=true
    export KNOWLEDGE_MEMBER_ACCESS=true CREDENTIAL_GROUPS=true ACCESS_CONTROL_ENABLED=true
    if [ "${#group_browsers[@]}" -gt 0 ]; then start_browser_install "$group" "${group_browsers[@]}"; fi
    export INTERNAL_API_SECRET=desktop-inbox-http-ci-local-secret-at-least-32-characters
    export DB_TX_TRIPWIRE=throw
    start_app "$group" 3019 "$group" record-http-status
    if [ "${#group_browsers[@]}" -gt 0 ]; then wait_for_browsers; fi
    case "$group" in
      desktop-inbox)
        DESKTOP_INBOX_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
        DESKTOP_INBOX_E2E_DATABASE_URL="$DATABASE_URL" \
        DESKTOP_INBOX_E2E_REDIS_URL="$REDIS_URL" \
        DESKTOP_INBOX_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
        DESKTOP_INBOX_E2E_REPORT_PATH="$report_dir/desktop-inbox-http-report.json" \
          bun run test:desktop-inbox:e2e
        ;;
      assistant-actions)
        ASSISTANT_ACTIONS_E2E_BASE_URL="$local_app_url" \
        ASSISTANT_ACTIONS_E2E_DATABASE_URL="$DATABASE_URL" \
        ASSISTANT_ACTIONS_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
        ASSISTANT_ACTIONS_E2E_REPORT_PATH="$report_dir/assistant-actions-ui-report.json" \
          bun --no-env-file scripts/test-assistant-actions-e2e.ts
        ;;
      # The 500,000-identity import uploads 300 parts in order, so it runs beside the browser
      # suite rather than ahead of it.
      search-permissions)
        GITLAB_CSV_E2E_BASE_URL="$local_app_url" \
        GITLAB_CSV_E2E_LARGE_IMPORT=1 \
        GITLAB_CSV_E2E_REPORT_PATH="$report_dir/gitlab-csv-permissions-http-report.json" \
          bun --no-env-file scripts/test-gitlab-csv-permissions-e2e.ts
        ;;
      organization-search)
        ORGANIZATION_SEARCH_E2E_BASE_URL="$local_app_url" \
        ORGANIZATION_SEARCH_E2E_DATABASE_URL="$DATABASE_URL" \
        ORGANIZATION_SEARCH_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
        ORGANIZATION_SEARCH_E2E_REPORT_PATH="$report_dir/organization-search-ui-report.json" \
          bun --no-env-file scripts/test-organization-search-e2e.ts
        ORG_COMPOSER_E2E_BASE_URL="$local_app_url" \
        ORG_COMPOSER_E2E_DATABASE_URL="$DATABASE_URL" \
        ORG_COMPOSER_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
        ORG_COMPOSER_E2E_REPORT_PATH="$report_dir/organization-composer-requests-report.json" \
          bun --no-env-file scripts/test-organization-composer-requests-e2e.ts
        ;;
    esac
    ;;

  browser-extension|browser-extension-native|browser-extension-navigation|browser-extension-composer|browser-extension-capture|browser-extension-access)
    extension_group=all
    if [ "$group" != browser-extension ]; then extension_group=${group#browser-extension-}; fi
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export KNOWLEDGE_MEMBER_ACCESS=true CREDENTIAL_GROUPS=true ACCESS_CONTROL_ENABLED=true
    export SIM_LINKS=true
    export API_ENCRYPTION_KEY="$ENCRYPTION_KEY"
    # Self-hosted Sim shows Chat only with a Chat key. Intercepted runs use a fixture key; live Chat
    # (EXTENSION_APP_E2E_LIVE_CHAT=1) keeps the real one. Direct transport skips the checkpoint
    # receiver, which would otherwise poll the hosted Mothership.
    export COPILOT_API_KEY="${COPILOT_API_KEY:-browser-extension-e2e-ci-local-copilot-key}"
    export MOTHERSHIP_SIM_TRANSPORT=direct
    export INTERNAL_API_SECRET=browser-extension-http-ci-local-secret-at-least-32-characters
    start_browser_install "$group" "${group_browsers[@]}"
    extension_identity=$(bun - <<'JS'
      import { generateKeyPairSync, createHash } from 'node:crypto'
      const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
      const der = publicKey.export({ type: 'spki', format: 'der' })
      const id = [...createHash('sha256').update(der).digest('hex').slice(0, 32)]
        .map(c => String.fromCharCode(97 + parseInt(c, 16))).join('')
      process.stdout.write(`${der.toString('base64')}\n${id}`)
JS
    )
    export SIM_EXTENSION_KEY="${extension_identity%%$'\n'*}"
    export BROWSER_EXTENSION_IDS="${extension_identity#*$'\n'},jjfmbkjckaejgoipijoahophcgolielj"
    start_app "$group" 3007 'browser extension' record-http-status
    wait_for_browsers
    EXTENSION_APP_E2E_BASE_URL="$local_app_url" \
    EXTENSION_APP_E2E_DATABASE_URL="$DATABASE_URL" \
    EXTENSION_APP_E2E_GROUP="$extension_group" \
    EXTENSION_APP_E2E_REPORT_PATH="$report_dir/$group/report.json" \
      bun run test:browser-extension:e2e
    ;;

  project-files)
    PROJECT_FILES_E2E_ADMIN_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres \
    PROJECT_FILES_E2E_REDIS_URL="$REDIS_URL" \
    PROJECT_FILES_E2E_BASE_URL=http://127.0.0.1:3050 \
    PROJECT_FILES_E2E_RELAY_URL=http://127.0.0.1:3052 \
    PROJECT_FILES_E2E_REPORT_PATH="$report_dir/project-files/orchestration.json" \
      bun --no-env-file scripts/test-project-files-e2e.ts
    ;;

  # CI runs each browser as its own group, on its own app and database.
  markdown-viewer|markdown-viewer-chromium|markdown-viewer-webkit)
    markdown_browser=${group#markdown-viewer}
    markdown_browser=${markdown_browser#-}
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export INTERNAL_API_SECRET=markdown-viewer-http-ci-local-secret-at-least-32-characters
    export NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3027 SOCKET_SERVER_URL=http://127.0.0.1:3027
    start_browser_install "$group" "${group_browsers[@]}"
    start_app "$group" 3026 'Markdown viewer' record-http-status
    start_realtime "$group" 3027
    wait_for_browsers
    MARKDOWN_VIEWER_E2E_BROWSER="$markdown_browser" \
    MARKDOWN_VIEWER_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    MARKDOWN_VIEWER_E2E_DATABASE_URL="$DATABASE_URL" \
    MARKDOWN_VIEWER_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    MARKDOWN_VIEWER_E2E_REPORT_PATH="$report_dir/$group-ui-report.json" \
      bun run test:markdown-viewer:e2e
    ;;

  # Sign-out erasing the signed-in user's IndexedDB data, with realtime so the file editor saves.
  sign-out-storage)
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export NEXT_PUBLIC_CHAT_DISABLED=true
    export INTERNAL_API_SECRET=sign-out-storage-http-ci-local-secret-at-least-32-characters
    export NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3029 SOCKET_SERVER_URL=http://127.0.0.1:3029
    start_browser_install sign-out-storage "${group_browsers[@]}"
    start_app sign-out-storage 3028 'sign-out storage' record-http-status
    start_realtime sign-out-storage 3029
    wait_for_browsers
    SIGN_OUT_STORAGE_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    SIGN_OUT_STORAGE_E2E_DATABASE_URL="$DATABASE_URL" \
    SIGN_OUT_STORAGE_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    SIGN_OUT_STORAGE_E2E_REPORT_PATH="$report_dir/sign-out-storage-ui-report.json" \
      bun run test:sign-out-storage:e2e
    ;;

  # The production build, so Better Auth's own sign-in limiter is on as it is for users.
  sign-in-lockout)
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    # /sso and /verify show their forms only with these on. No code is ever delivered.
    export SSO_ENABLED=true EMAIL_VERIFICATION_ENABLED=true
    export SMTP_HOST=127.0.0.1 SMTP_PORT=1025
    start_browser_install sign-in-lockout "${group_browsers[@]}"
    start_app sign-in-lockout 3030 'sign-in lockout' record-http-status
    wait_for_browsers
    SIGN_IN_LOCKOUT_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    SIGN_IN_LOCKOUT_E2E_DATABASE_URL="$DATABASE_URL" \
    SIGN_IN_LOCKOUT_E2E_REPORT_PATH="$report_dir/sign-in-lockout-ui-report.json" \
      bun run test:sign-in-lockout:e2e
    ;;

  # The production build, self-hosted so the loopback IdP is a reachable configured endpoint.
  # TRUSTED_ORIGINS is Better Auth's allowance for an internal IdP's token, userinfo and JWKS URLs.
  sso-oidc)
    app_server=start
    sso_idp_port=3033
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export SSO_ENABLED=true
    export ORGANIZATIONS_ENABLED=true
    export TRUSTED_ORIGINS="http://127.0.0.1:$sso_idp_port"
    export INTERNAL_API_SECRET=sso-oidc-http-ci-local-secret-at-least-32-characters
    start_app sso-oidc 3032 'SSO OIDC' record-http-status
    SSO_OIDC_E2E_BASE_URL="$local_app_url" \
    SSO_OIDC_E2E_DATABASE_URL="$DATABASE_URL" \
    SSO_OIDC_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    SSO_OIDC_E2E_IDP_PORT="$sso_idp_port" \
    SSO_OIDC_E2E_REPORT_PATH="$report_dir/sso-oidc-e2e-report.json" \
      bun run test:sso-oidc:e2e
    ;;

  # MOBILE_E2E_BROWSER (chromium or webkit) narrows the job to one browser; unset runs both.
  mobile)
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export INTERNAL_API_SECRET=mobile-http-ci-local-secret-at-least-32-characters
    # Self-hosted Sim shows Chat only with a Chat key; the suite uses seeded conversations, not a real
    # Mothership. Direct transport skips the checkpoint receiver, which would poll the hosted one.
    export COPILOT_API_KEY=mobile-e2e-ci-local-copilot-key
    export MOTHERSHIP_SIM_TRANSPORT=direct
    export NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3025 SOCKET_SERVER_URL=http://127.0.0.1:3025
    read -ra browsers <<< "${MOBILE_E2E_BROWSER:-chromium webkit}"
    if [ "${PLAYWRIGHT_WEBKIT_WS_ENDPOINT+x}" = x ]; then
      if [ "${MOBILE_E2E_BROWSER:-}" != webkit ]; then
        echo "::error::A remote endpoint requires explicit WebKit selection." >&2
        exit 1
      fi
    else
      start_browser_install mobile --only-shell "${browsers[@]}"
    fi
    start_app mobile 3024 'mobile browser' record-http-status
    start_realtime mobile 3025
    if [ "${PLAYWRIGHT_WEBKIT_WS_ENDPOINT+x}" != x ]; then
      wait_for_browsers
    fi
    MOBILE_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    MOBILE_E2E_DATABASE_URL="$DATABASE_URL" \
    MOBILE_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    MOBILE_E2E_REPORT_PATH="$report_dir/mobile-e2e-report.json" \
      bun run test:mobile:e2e
    ;;

  public-routes)
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    start_app public-routes 3024 'public routes' record-http-status
    # Plain HTTP assertions have no browser-specific behavior.
    PUBLIC_ROUTES_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    PUBLIC_ROUTES_E2E_REPORT_PATH="$report_dir/public-routes-e2e-report.json" \
      bun run test:public-routes:e2e
    ;;

  # temporary: SIM-1933 visual review
  # Screenshots every surface in light and dark for review, and fails on a page that breaks. Org
  # pages behind flags are on so they can be captured; Chat uses seeded conversations, not a real
  # Mothership, as in mobile. The pages tour has every page with data and empty at 1440;
  # visual-tour-stress runs the stress tour on the same app: lots of data at four widths, failed
  # and held loads, zoom, forced colors, awkward names, other roles, and every dialog and state.
  visual-tour|visual-tour-stress)
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export INTERNAL_API_SECRET=visual-tour-http-ci-local-secret-at-least-32-characters
    export COPILOT_API_KEY=visual-tour-e2e-ci-local-copilot-key
    export MOTHERSHIP_SIM_TRANSPORT=direct
    export KNOWLEDGE_MEMBER_ACCESS=true CREDENTIAL_GROUPS=true ACCESS_CONTROL_ENABLED=true
    export ORGANIZATIONS_ENABLED=true SSO_ENABLED=true SIM_LINKS=true PEOPLE=true MEETINGS=true
    export WORKFLOW_TESTS=true
    # Every gated settings section the tour can render without billing: their enterprise flags,
    # Sim Mailer's AgentMail key (never called until an inbox is turned on), and a sandbox
    # provider that is ready without credentials. Billing would need Stripe, and with it on every
    # one of these would need a paid plan instead, so the tour reports Subscription as skipped.
    export AUDIT_LOGS_ENABLED=true USAGE_MONITORING_ENABLED=true DATA_RETENTION_ENABLED=true
    export DATA_DRAINS_ENABLED=true FORKING_ENABLED=true CUSTOM_BLOCKS_ENABLED=true
    export INBOX_ENABLED=true AGENTMAIL_API_KEY=visual-tour-e2e-ci-local-agentmail-key
    export SANDBOXES_ENABLED=true SANDBOX_PROVIDER=kubernetes SANDBOX_K8S_ALLOW_UNISOLATED=true
    export NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3035 SOCKET_SERVER_URL=http://127.0.0.1:3035
    start_browser_install "$group" "${group_browsers[@]}"
    start_app "$group" 3034 'visual tour' record-http-status
    start_realtime "$group" 3035
    wait_for_browsers
    VISUAL_TOUR_E2E_SUITE=$([ "$group" = visual-tour-stress ] && echo stress || echo pages) \
    VISUAL_TOUR_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    VISUAL_TOUR_E2E_DATABASE_URL="$DATABASE_URL" \
    VISUAL_TOUR_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    VISUAL_TOUR_E2E_REDIS_URL="$REDIS_URL" \
    VISUAL_TOUR_E2E_REPORT_PATH="$report_dir/$group-ui-report.json" \
      bun --no-env-file scripts/test-visual-tour-e2e.ts
    ;;

  *)
    echo "::error::Unknown end-to-end group: $group" >&2
    exit 2
    ;;
esac
