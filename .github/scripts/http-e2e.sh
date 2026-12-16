#!/usr/bin/env bash
# Runs one end-to-end suite group over real HTTP, each against its own app: `next dev`, except
# CI groups, which reuse the production build from `e2e-build`.
# The job extracts it into apps/sim/.next before running these suites.
#
# Usage: http-e2e.sh <scim|cli|stop-after|desktop-inbox|assistant-actions|organization-search|search-permissions|org-redesign|browser-extension|browser-extension-native|browser-extension-navigation|browser-extension-composer|browser-extension-capture|browser-extension-access|project-files|markdown-viewer|markdown-viewer-chromium|markdown-viewer-webkit|workflow-code-ui|mobile|public-routes|platform-live|platform-live-self-hosted>   (run from apps/sim)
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

group=${1:?usage: http-e2e.sh <scim|cli|stop-after|desktop-inbox|assistant-actions|organization-search|search-permissions|org-redesign|browser-extension|browser-extension-native|browser-extension-navigation|browser-extension-composer|browser-extension-capture|browser-extension-access|project-files|markdown-viewer|markdown-viewer-chromium|markdown-viewer-webkit|workflow-code-ui|mobile|public-routes|platform-live|platform-live-self-hosted>}

# The Playwright browsers each group drives, as install-playwright.sh arguments (mobile chooses its
# own below). `http-e2e.sh <group> --install-browsers` installs just these and exits, so CI can
# install them while it waits for the production build rather than after it.
case "$group" in
  assistant-actions|organization-search|org-redesign|workflow-code-ui) group_browsers=(--only-shell chromium) ;;
  browser-extension|browser-extension-*) group_browsers=(--no-shell chromium) ;;
  markdown-viewer) group_browsers=(--only-shell chromium webkit) ;;
  markdown-viewer-chromium) group_browsers=(--only-shell chromium) ;;
  markdown-viewer-webkit) group_browsers=(--only-shell webkit) ;;
  *) group_browsers=() ;;
esac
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
realtime_tag=''
realtime_log=''
agent_pid=''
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
  if [ -n "$agent_pid" ]; then
    kill "$agent_pid" 2>/dev/null || true
    wait "$agent_pid" 2>/dev/null || true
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

# start_scripted_agent <name> <port>: the scripted Mothership worker at the app's SIM_AGENT_API_URL,
# ready before the app starts so no chat turn can reach a port nothing listens on yet.
start_scripted_agent() {
  local name=$1 port=$2
  bun --no-env-file scripts/platform-e2e/live/support/scripted-agent.ts "$port" \
    > "$report_dir/$name-agent.log" 2>&1 &
  agent_pid=$!
  wait_ready "$agent_pid" "http://127.0.0.1:$port/health" 'scripted agent'
}

# stop_app: stops the app start_app started, so a group can start it again under other flags.
stop_app() {
  bash "$GITHUB_WORKSPACE/.github/scripts/stop-session.sh" "$server_pid" "$app_tag"
  wait "$server_pid" 2>/dev/null || true
  server_pid=''
}

# platform_live_environment: one hosted Enterprise organization, the deterministic seed its specs
# read, and a scripted worker in place of the model. Hosted is decided by the app's hostname, which
# the job maps to loopback. Google and Microsoft answer only to real credentials, so those clients
# are fixtures, and what no fixture can reach is reported by the specs as a skip. Each group starts
# the realtime server after its app, as org-redesign does, and holds the same tripwire and tool
# permissions, so a route that passes one suite cannot fail on the same stack in the other.
platform_live_environment() {
  app_server=start
  export REDIS_URL=redis://127.0.0.1:6379
  export E2E_APP_PUBLIC_URL=http://platform-live.sim.ai:3027
  export NEXT_PUBLIC_APP_URL="$E2E_APP_PUBLIC_URL"
  export INTERNAL_API_BASE_URL=http://127.0.0.1:3027 TRUSTED_ORIGINS=http://127.0.0.1:3027
  export BILLING_ENABLED=true NEXT_PUBLIC_BILLING_ENABLED=true
  export ENTERPRISE_ENABLED=true NEXT_PUBLIC_ENTERPRISE_ENABLED=true
  export SSO_ENABLED=true NEXT_PUBLIC_SSO_ENABLED=true
  export SCIM_ENABLED=true NEXT_PUBLIC_SCIM_ENABLED=true
  export ORGANIZATIONS_ENABLED=true NEXT_PUBLIC_ORGANIZATIONS_ENABLED=true
  export KNOWLEDGE_MEMBER_ACCESS=true CREDENTIAL_GROUPS=true ACCESS_CONTROL_ENABLED=true
  export NEXT_PUBLIC_ACCESS_CONTROL_ENABLED=true
  export SIM_LINKS=true PEOPLE=true
  # The rollout flags of the workspace tabs the Platform removed, on so the live suite proves no
  # flag brings them back (`concealment.spec.ts`).
  export DASHBOARDS=true CHANGELOG=true WORKFLOW_TESTS=true
  # The extension panel serves only a deployment that names its extension (`boundaries.spec.ts`).
  export BROWSER_EXTENSION_IDS=abcdefghijklmnopabcdefghijklmnop
  export INTERNAL_API_SECRET=platform-live-ci-local-secret-at-least-32-characters
  export COPILOT_TOOL_PERMISSIONS_ENABLED=true
  export DB_TX_TRIPWIRE=throw
  export NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3030 SOCKET_SERVER_URL=http://127.0.0.1:3030
  export COPILOT_API_KEY=platform-live-ci-local-copilot-key MOTHERSHIP_SIM_TRANSPORT=direct
  export SIM_AGENT_API_URL=http://127.0.0.1:3029
  export GOOGLE_CLIENT_ID=platform-live-google-client GOOGLE_CLIENT_SECRET=platform-live-google-secret
  export MICROSOFT_CLIENT_ID=platform-live-microsoft-client MICROSOFT_CLIENT_SECRET=platform-live-microsoft-secret
  export STRIPE_SECRET_KEY=sk_test_platform_live STRIPE_WEBHOOK_SECRET=whsec_platform_live

  export PLATFORM_LIVE_ORIGIN="$E2E_APP_PUBLIC_URL"
  export PLATFORM_LIVE_PASSWORD=platform-live-password-1
  export PLATFORM_LIVE_ORGANIZATION_ID=platform-live-organization
  export PLATFORM_LIVE_ORGANIZATION_NAME='Sim Live Org'
  export PLATFORM_LIVE_OWNER_EMAIL=olive@platform-live.test
  export PLATFORM_LIVE_EMAIL=ada@platform-live.test
  export PLATFORM_LIVE_MEMBER_EMAIL=mia@platform-live.test
  export PLATFORM_LIVE_CONNECTED_EMAIL=cory@platform-live.test
  export PLATFORM_LIVE_ROLE_TARGET_EMAIL=rae@platform-live.test
  export PLATFORM_LIVE_REFUSED_INVITE_EMAIL=otto@platform-live.test
  export PLATFORM_LIVE_OFF_ORGANIZATION_ID=platform-live-organization-off
  export PLATFORM_LIVE_OFF_EMAIL=odessa@platform-live.test
  export PLATFORM_LIVE_NO_CHAT_EMAIL=noor@platform-live.test
  export PLATFORM_LIVE_ORCHESTRATOR=1
  # The scripted agent's gated tool answers to this text (`scripted-agent.ts`).
  export PLATFORM_LIVE_APPROVAL_PROMPT='Run the approval probe'
  # Checks seed their own sessions and rows there and put back what they change, so the shared seed
  # stays as it was. The secret signs those sessions' cookies, as the app's sign-in does.
  export PLATFORM_LIVE_DATABASE_URL="$DATABASE_URL"
  export PLATFORM_LIVE_AUTH_SECRET="$BETTER_AUTH_SECRET"
  bun --no-env-file scripts/platform-live-seed.ts
}

# run_platform_live <project> <report-name>
run_platform_live() {
  local project=$1 name=$2
  PLATFORM_LIVE_REPORT_PATH="$report_dir/$name/report.json" \
    bun run test:platform:live --project="$project" ${PLATFORM_LIVE_GREP:+--grep "$PLATFORM_LIVE_GREP"}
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
    start_app scim 3017 SCIM record-http-status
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
    start_app cli 3018 CLI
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
    ;;

  # Self-hosted, so runs are not admitted through hosted billing's usage reservation.
  stop-after)
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export CRON_SECRET=stop-after-e2e-local-cron-secret
    export INTERNAL_API_SECRET=stop-after-http-ci-local-secret-at-least-32-characters
    export DB_TX_TRIPWIRE=throw
    export NEXT_PUBLIC_CHAT_DISABLED=true
    start_app stop-after 3018 workflow record-http-status
    STOP_AFTER_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    STOP_AFTER_E2E_DATABASE_URL="$DATABASE_URL" \
    STOP_AFTER_E2E_REPORT_PATH="$report_dir/stop-after-http-report.json" \
    STOP_AFTER_E2E_CRON_SECRET="$CRON_SECRET" \
      bun run test:workflow-stop-after:e2e
    ;;

  desktop-inbox|assistant-actions|organization-search|search-permissions)
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export COPILOT_TOOL_PERMISSIONS_ENABLED=true
    export KNOWLEDGE_MEMBER_ACCESS=true CREDENTIAL_GROUPS=true ACCESS_CONTROL_ENABLED=true
    # Self-hosted permission groups need a license key; CI's comes from the SIM_CI_LICENSE_KEY secret.
    export SIM_LICENSE_KEY="${SIM_CI_LICENSE_KEY:-}"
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
      # The 500,000-identity import uploads 700 parts in order, so it runs beside the browser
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
        ;;
    esac
    ;;

  # One hosted Enterprise organization, a scripted worker in place of the
  # model, and the app twice: with People off, then on. Hosted is decided by the
  # app's hostname, which the job maps to loopback. Both phases report, whichever fails.
  org-redesign)
    app_server=start
    export REDIS_URL=redis://127.0.0.1:6379
    export E2E_APP_PUBLIC_URL=http://org-redesign.sim.ai:3029
    export NEXT_PUBLIC_APP_URL="$E2E_APP_PUBLIC_URL"
    export INTERNAL_API_BASE_URL=http://127.0.0.1:3029 TRUSTED_ORIGINS=http://127.0.0.1:3029
    export NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3030 SOCKET_SERVER_URL=http://127.0.0.1:3030
    export BILLING_ENABLED=true NEXT_PUBLIC_BILLING_ENABLED=true
    export ENTERPRISE_ENABLED=true NEXT_PUBLIC_ENTERPRISE_ENABLED=true
    export ORGANIZATIONS_ENABLED=true NEXT_PUBLIC_ORGANIZATIONS_ENABLED=true
    export SSO_ENABLED=true NEXT_PUBLIC_SSO_ENABLED=true
    export KNOWLEDGE_MEMBER_ACCESS=true CREDENTIAL_GROUPS=true ACCESS_CONTROL_ENABLED=true
    export NEXT_PUBLIC_ACCESS_CONTROL_ENABLED=true SIM_LINKS=true
    export COPILOT_TOOL_PERMISSIONS_ENABLED=true
    export INTERNAL_API_SECRET=org-redesign-ci-local-secret-at-least-32-characters
    export COPILOT_API_KEY=org-redesign-ci-local-copilot-key MOTHERSHIP_SIM_TRANSPORT=direct
    export SIM_AGENT_API_URL=http://127.0.0.1:3031
    export GOOGLE_CLIENT_ID=org-redesign-google-client GOOGLE_CLIENT_SECRET=org-redesign-google-secret
    export JIRA_CLIENT_ID=org-redesign-jira-client JIRA_CLIENT_SECRET=org-redesign-jira-secret
    export CONFLUENCE_CLIENT_ID=org-redesign-confluence-client CONFLUENCE_CLIENT_SECRET=org-redesign-confluence-secret
    export STRIPE_SECRET_KEY=sk_test_org_redesign STRIPE_WEBHOOK_SECRET=whsec_org_redesign
    export DB_TX_TRIPWIRE=throw
    export BROWSER_EXTENSION_IDS=abcdefghijklmnopabcdefghijklmnop
    bun --no-env-file scripts/org-redesign-seed.ts
    start_browser_install org-redesign "${group_browsers[@]}"
    start_scripted_agent org-redesign 3031
    start_app org-redesign 3029 'organization redesign' record-http-status
    start_realtime org-redesign 3030
    wait_for_browsers
    run_status=0
    ORG_REDESIGN_E2E_ORIGIN="$E2E_APP_PUBLIC_URL" \
    ORG_REDESIGN_E2E_DATABASE_URL="$DATABASE_URL" \
    ORG_REDESIGN_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    ORG_REDESIGN_E2E_REPORT_PATH="$report_dir/org-redesign-ui-report.json" \
      bun --no-env-file scripts/test-org-redesign-e2e.ts || run_status=$?
    stop_app
    export PEOPLE=true
    start_app org-redesign-people 3029 'organization redesign, People on'
    ORG_REDESIGN_E2E_PHASE=people \
    ORG_REDESIGN_E2E_ORIGIN="$E2E_APP_PUBLIC_URL" \
    ORG_REDESIGN_E2E_DATABASE_URL="$DATABASE_URL" \
    ORG_REDESIGN_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    ORG_REDESIGN_E2E_REPORT_PATH="$report_dir/org-redesign-people-ui-report.json" \
      bun --no-env-file scripts/test-org-redesign-e2e.ts || run_status=$?
    exit "$run_status"
    ;;

  browser-extension|browser-extension-native|browser-extension-navigation|browser-extension-composer|browser-extension-capture|browser-extension-access)
    extension_group=all
    if [ "$group" != browser-extension ]; then extension_group=${group#browser-extension-}; fi
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export KNOWLEDGE_MEMBER_ACCESS=true CREDENTIAL_GROUPS=true ACCESS_CONTROL_ENABLED=true
    export SIM_LINKS=true
    export SIM_LICENSE_KEY="${SIM_CI_LICENSE_KEY:-}"
    export API_ENCRYPTION_KEY="$ENCRYPTION_KEY"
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
    export BROWSER_EXTENSION_IDS="${extension_identity#*$'\n'}"
    # The scripted worker answers the one turn the suite lets the server admit; every other send is
    # answered in the browser.
    export INTERNAL_API_SECRET=browser-extension-ci-local-secret-at-least-32-characters
    export COPILOT_API_KEY=browser-extension-ci-local-copilot-key MOTHERSHIP_SIM_TRANSPORT=direct
    export SIM_AGENT_API_URL=http://127.0.0.1:3029
    start_scripted_agent "$group" 3029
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

  # The Code tab with realtime, so canvas edits persist.
  workflow-code-ui)
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export NEXT_PUBLIC_CHAT_DISABLED=true
    export INTERNAL_API_SECRET=workflow-code-ui-http-ci-local-secret-at-least-32-characters
    export NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3029 SOCKET_SERVER_URL=http://127.0.0.1:3029
    start_browser_install workflow-code-ui "${group_browsers[@]}"
    start_app workflow-code-ui 3028 'workflow Code tab' record-http-status
    start_realtime workflow-code-ui 3029
    wait_for_browsers
    WORKFLOW_CODE_UI_E2E_BASE_URL="$NEXT_PUBLIC_APP_URL" \
    WORKFLOW_CODE_UI_E2E_DATABASE_URL="$DATABASE_URL" \
    WORKFLOW_CODE_UI_E2E_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    WORKFLOW_CODE_UI_E2E_REPORT_PATH="$report_dir/workflow-code-ui-report.json" \
      bun run test:workflow-code-ui:e2e
    ;;

  # MOBILE_E2E_BROWSER (chromium or webkit) narrows the job to one browser; unset runs both.
  mobile)
    app_server=start
    export NEXT_PUBLIC_FORCE_HOSTED=false
    export INTERNAL_API_SECRET=mobile-http-ci-local-secret-at-least-32-characters
    # No Enterprise member access or credential groups: the suite's personal organization proves
    # Integrations and Skills work for every organization.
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

  # The product routes on the hosted Enterprise stack: the main app's production build, its realtime
  # server and a scripted worker in place of the model.
  platform-live)
    platform_live_environment
    start_browser_install platform-live --only-shell chromium
    start_scripted_agent platform-live 3029
    start_app platform-live 3027 'Product' record-http-status
    start_realtime platform-live 3030
    wait_for_browsers
    run_platform_live product platform-live
    ;;

  # That build as a self-hoster runs it: not on a Sim hostname, billing and Enterprise off.
  platform-live-self-hosted)
    platform_live_environment
    unset BILLING_ENABLED NEXT_PUBLIC_BILLING_ENABLED ENTERPRISE_ENABLED NEXT_PUBLIC_ENTERPRISE_ENABLED
    export E2E_APP_PUBLIC_URL=http://127.0.0.1:3027 PLATFORM_LIVE_ORIGIN=http://127.0.0.1:3027
    export ALLOWED_ORIGINS=http://127.0.0.1:3027
    start_browser_install platform-live --only-shell chromium
    start_scripted_agent platform-live-self-hosted 3029
    start_app platform-live-self-hosted 3027 'Self-hosted' record-http-status
    start_realtime platform-live-self-hosted 3030
    wait_for_browsers
    run_platform_live self-hosted platform-live-self-hosted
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

  *)
    echo "::error::Unknown end-to-end group: $group" >&2
    exit 2
    ;;
esac
