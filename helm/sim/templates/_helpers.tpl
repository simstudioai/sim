{{/*
Expand the name of the chart.
*/}}
{{- define "sim.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
We truncate at 63 chars because some Kubernetes name fields are limited to this (by the DNS naming spec).
If release name contains chart name it will be used as a full name.
*/}}
{{- define "sim.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create a CronJob name that leaves room for the Job controller's generated suffix.
Long names retain a stable hash so independently configured jobs cannot collide.
*/}}
{{- define "sim.cronjobName" -}}
{{- $name := printf "%s-%s" (include "sim.fullname" .root) .jobName -}}
{{- if gt (len $name) 52 -}}
{{- printf "%s-%s" ($name | trunc 43 | trimSuffix "-") ($name | sha256sum | trunc 8) -}}
{{- else -}}
{{- $name -}}
{{- end -}}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "sim.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "sim.labels" -}}
helm.sh/chart: {{ include "sim.chart" . }}
{{ include "sim.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- with .Values.global.commonLabels }}
{{ toYaml . }}
{{- end }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "sim.selectorLabels" -}}
app.kubernetes.io/name: {{ include "sim.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
App specific labels
*/}}
{{- define "sim.app.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: app
{{- end }}

{{/*
App selector labels
*/}}
{{- define "sim.app.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: app
{{- end }}

{{/*
Realtime specific labels
*/}}
{{- define "sim.realtime.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: realtime
{{- end }}

{{/*
Realtime selector labels
*/}}
{{- define "sim.realtime.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: realtime
{{- end }}

{{- define "sim.redis.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: redis
{{- end }}

{{/*
PostgreSQL specific labels
*/}}
{{- define "sim.postgresql.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: postgresql
{{- end }}

{{/*
PostgreSQL selector labels
*/}}
{{- define "sim.postgresql.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: postgresql
{{- end }}

{{/*
Ollama specific labels
*/}}
{{- define "sim.ollama.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: ollama
{{- end }}

{{/*
Ollama selector labels
*/}}
{{- define "sim.ollama.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: ollama
{{- end }}

{{/*
PII (Presidio) specific labels
*/}}
{{- define "sim.pii.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: pii
{{- end }}

{{/*
PII (Presidio) selector labels
*/}}
{{- define "sim.pii.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: pii
{{- end }}

{{/*
Copilot specific labels
*/}}
{{- define "sim.copilot.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: copilot
{{- end }}

{{/*
Copilot selector labels
*/}}
{{- define "sim.copilot.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: copilot
{{- end }}

{{/*
Copilot PostgreSQL specific labels
*/}}
{{- define "sim.copilotPostgresql.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: copilot-postgresql
{{- end }}

{{/*
Copilot PostgreSQL selector labels
*/}}
{{- define "sim.copilotPostgresql.selectorLabels" -}}
{{ include "sim.selectorLabels" . }}
app.kubernetes.io/component: copilot-postgresql
{{- end }}

{{/*
Create the name of the service account to use
*/}}
{{- define "sim.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "sim.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Create image name with optional registry and digest pinning.
Accepts a context dict with:
  imageRoot       — the image object (repository, optional registry, optional tag, optional digest, pullPolicy)
  global          — .Values.global (for imageRegistry and useRegistryForAllImages)
  chartAppVersion — .Chart.AppVersion (used as default tag when imageRoot.tag is empty)

Registry: global.useRegistryForAllImages=true puts global.imageRegistry on every image (a full
mirror). Otherwise imageRoot.registry, when set, wins (the copilot image lives on Docker Hub,
not the ghcr.io default), and global.imageRegistry applies to the remaining simstudioai/* images.

Resolution order:
  1. If imageRoot.digest is set, render "<registry?/>repo@<digest>"
  2. Else render "<registry?/>repo:<tag>" where tag defaults to chartAppVersion
Usage: {{ include "sim.image" (dict "imageRoot" .Values.app.image "global" .Values.global "chartAppVersion" .Chart.AppVersion) }}
*/}}
{{- define "sim.image" -}}
{{- $imageRoot := .imageRoot -}}
{{- $global := .global -}}
{{- $repository := $imageRoot.repository -}}
{{- $digest := $imageRoot.digest | default "" -}}
{{- $tag := $imageRoot.tag | default "" | toString -}}
{{- if and (eq $tag "") (eq $digest "") -}}
  {{- $tag = .chartAppVersion | default "" | toString -}}
{{- end -}}
{{- $registry := "" -}}
{{- if and $global $global.imageRegistry $global.useRegistryForAllImages -}}
  {{- $registry = $global.imageRegistry -}}
{{- else if $imageRoot.registry -}}
  {{- $registry = $imageRoot.registry -}}
{{- else if and $global $global.imageRegistry (hasPrefix "simstudioai/" $repository) -}}
  {{- $registry = $global.imageRegistry -}}
{{- end -}}
{{- $repoPath := $repository -}}
{{- if $registry -}}
  {{- $repoPath = printf "%s/%s" $registry $repository -}}
{{- end -}}
{{- if ne $digest "" -}}
{{- printf "%s@%s" $repoPath $digest }}
{{- else -}}
{{- $resolvedTag := required (printf "sim.image: no tag or digest resolvable for %q (set imageRoot.tag, imageRoot.digest, or Chart.AppVersion)" $repository) $tag -}}
{{- printf "%s:%s" $repoPath $resolvedTag }}
{{- end -}}
{{- end }}

{{/*
Database URL for internal PostgreSQL
*/}}
{{- define "sim.databaseUrl" -}}
{{- if .Values.postgresql.enabled }}
{{- $host := printf "%s-postgresql" (include "sim.fullname" .) }}
{{- $port := .Values.postgresql.service.port }}
{{- $username := .Values.postgresql.auth.username }}
{{- $database := .Values.postgresql.auth.database }}
{{- $sslMode := ternary "require" "disable" .Values.postgresql.tls.enabled }}
{{- printf "postgresql://%s:$(POSTGRES_PASSWORD)@%s:%v/%s?sslmode=%s" $username $host $port $database $sslMode }}
{{- else if .Values.externalDatabase.enabled }}
{{- $host := .Values.externalDatabase.host }}
{{- $port := .Values.externalDatabase.port }}
{{- $username := .Values.externalDatabase.username }}
{{- $database := .Values.externalDatabase.database }}
{{- $sslMode := .Values.externalDatabase.sslMode }}
{{- printf "postgresql://%s:$(EXTERNAL_DB_PASSWORD)@%s:%v/%s?sslmode=%s" $username $host $port $database $sslMode }}
{{- end }}
{{- end }}

{{/*
Fail when a secret still holds a documentation placeholder ("CHANGE-ME-...",
"your-...") instead of a generated value. A shape check rather than a list of
exact strings, so a placeholder reworded in an example is still rejected.
Usage: include "sim.rejectPlaceholderSecret" (list "<values path>" <value>)
*/}}
{{- define "sim.rejectPlaceholderSecret" -}}
{{- if regexMatch "(?i)^(change[-_ ]?me|your[-_ ])" (toString (index . 1)) }}
{{- fail (printf "%s must not use a placeholder value. Generate a secure value with: openssl rand -hex 32" (index . 0)) }}
{{- end }}
{{- end }}

{{/*
Validate required secrets and reject default placeholder values
Skip validation when using existing secrets or External Secrets Operator
*/}}
{{- define "sim.validateSecrets" -}}
{{- $useExistingAppSecret := and .Values.app.secrets .Values.app.secrets.existingSecret .Values.app.secrets.existingSecret.enabled }}
{{- $useExternalSecrets := and .Values.externalSecrets .Values.externalSecrets.enabled }}
{{- $useExistingPostgresSecret := and .Values.postgresql.auth.existingSecret .Values.postgresql.auth.existingSecret.enabled }}
{{- $useExistingExternalDbSecret := and .Values.externalDatabase.existingSecret .Values.externalDatabase.existingSecret.enabled }}
{{- if and .Values.postgresql.enabled .Values.externalDatabase.enabled }}
{{- fail "Both postgresql.enabled and externalDatabase.enabled are true. The chart currently uses the bundled database; set externalDatabase.enabled=false to keep it, or migrate your data and set postgresql.enabled=false." }}
{{- end }}
{{- if and $useExistingAppSecret (not .Values.app.secrets.existingSecret.name) }}
{{- fail "app.secrets.existingSecret.enabled=true but app.secrets.existingSecret.name is empty. Set it to the name of your pre-created app Secret." }}
{{- end }}
{{- if and .Values.postgresql.enabled $useExistingPostgresSecret (not .Values.postgresql.auth.existingSecret.name) }}
{{- fail "postgresql.auth.existingSecret.enabled=true but postgresql.auth.existingSecret.name is empty. Set it to the name of your pre-created Secret holding POSTGRES_PASSWORD." }}
{{- end }}
{{- if and .Values.externalDatabase.enabled $useExistingExternalDbSecret (not .Values.externalDatabase.existingSecret.name) }}
{{- fail "externalDatabase.existingSecret.enabled=true but externalDatabase.existingSecret.name is empty. Set it to the name of your pre-created Secret holding EXTERNAL_DB_PASSWORD." }}
{{- end }}
{{- /* App secrets validation - skip if using existing secret or ESO */ -}}
{{- if not (or $useExistingAppSecret $useExternalSecrets) }}
{{- if and .Values.app.enabled (not .Values.app.env.BETTER_AUTH_SECRET) }}
{{- fail "app.env.BETTER_AUTH_SECRET is required for production deployment" }}
{{- end }}
{{- if and .Values.app.enabled (not .Values.app.env.ENCRYPTION_KEY) }}
{{- fail "app.env.ENCRYPTION_KEY is required for production deployment" }}
{{- end }}
{{- if and .Values.app.enabled (not .Values.app.env.INTERNAL_API_SECRET) }}
{{- fail "app.env.INTERNAL_API_SECRET is required for production deployment (shared auth between sim-app and sim-realtime pods). Generate one with: openssl rand -hex 32" }}
{{- end }}
{{- range $key := list "BETTER_AUTH_SECRET" "ENCRYPTION_KEY" "INTERNAL_API_SECRET" "CRON_SECRET" "API_ENCRYPTION_KEY" }}
{{- include "sim.rejectPlaceholderSecret" (list (printf "app.env.%s" $key) (index $.Values.app.env $key)) }}
{{- end }}
{{- if .Values.realtime.enabled }}
{{- include "sim.rejectPlaceholderSecret" (list "realtime.env.BETTER_AUTH_SECRET" .Values.realtime.env.BETTER_AUTH_SECRET) }}
{{- end }}
{{- /* CRON_SECRET is required when cronjobs are enabled — pods reference it via secretKeyRef and would fail to start if the key is missing from the Secret. */ -}}
{{- if and .Values.cronjobs.enabled (not .Values.app.env.CRON_SECRET) }}
{{- fail "app.env.CRON_SECRET is required when cronjobs.enabled=true (every cron pod authenticates with this token). Generate one with: openssl rand -hex 32, or set cronjobs.enabled=false." }}
{{- end }}
{{- end }}
{{- /* PostgreSQL password validation - skip if using existing secret or ESO */ -}}
{{- if not (or $useExistingPostgresSecret $useExternalSecrets) }}
{{- if and .Values.postgresql.enabled (not .Values.postgresql.auth.password) }}
{{- fail "postgresql.auth.password is required when using internal PostgreSQL" }}
{{- end }}
{{- if .Values.postgresql.enabled }}
{{- include "sim.rejectPlaceholderSecret" (list "postgresql.auth.password" .Values.postgresql.auth.password) }}
{{- end }}
{{- if and .Values.postgresql.enabled .Values.postgresql.auth.password (not (regexMatch "^[a-zA-Z0-9._-]+$" .Values.postgresql.auth.password)) }}
{{- fail "postgresql.auth.password must only contain alphanumeric characters, hyphens, underscores, or periods to ensure DATABASE_URL compatibility. Generate with: openssl rand -base64 16 | tr -d '/+='" }}
{{- end }}
{{- end }}
{{- /* External database password validation - skip if using existing secret or ESO */ -}}
{{- if not (or $useExistingExternalDbSecret $useExternalSecrets) }}
{{- if and .Values.externalDatabase.enabled (not .Values.externalDatabase.password) }}
{{- fail "externalDatabase.password is required when using external database" }}
{{- end }}
{{- if .Values.externalDatabase.enabled }}
{{- include "sim.rejectPlaceholderSecret" (list "externalDatabase.password" .Values.externalDatabase.password) }}
{{- end }}
{{- if and .Values.externalDatabase.enabled .Values.externalDatabase.password (not (regexMatch "^[a-zA-Z0-9._-]+$" .Values.externalDatabase.password)) }}
{{- fail "externalDatabase.password must only contain alphanumeric characters, hyphens, underscores, or periods to ensure DATABASE_URL compatibility." }}
{{- end }}
{{- end }}
{{- include "sim.validateRedis" . }}
{{- /* ESO coverage validation - every key set in app.env / realtime.env must be mapped in externalSecrets.remoteRefs.app */ -}}
{{- include "sim.validateExternalSecretCoverage" . }}
{{- end }}

{{/*
Sim requires Redis. With redis.enabled=false every enabled component (app,
realtime) must get REDIS_URL from a source that reaches its pod:

  - both pods: a top-level extraEnvVars entry named REDIS_URL (inlined on app
    and realtime), or app.env.REDIS_URL / realtime.env.REDIS_URL (written into
    the app Secret both pods envFrom)
  - app only: app.envDefaults.REDIS_URL (inlined on the app container)
  - realtime only: realtime.envDefaults.REDIS_URL (inlined on realtime)

A pre-created app Secret cannot be read, so it is trusted. Under External
Secrets the same check runs in sim.validateExternalSecretCoverage, where a
remoteRefs.app.REDIS_URL mapping stands in for the app Secret.
*/}}
{{- define "sim.validateRedis" -}}
{{- $useExistingAppSecret := and .Values.app.secrets .Values.app.secrets.existingSecret .Values.app.secrets.existingSecret.enabled }}
{{- $useExternalSecrets := and .Values.externalSecrets .Values.externalSecrets.enabled }}
{{- if not (or $useExistingAppSecret $useExternalSecrets) }}
{{- $inSecret := or (include "sim.nonEmptyEnv" (list .Values.app.env "REDIS_URL")) (include "sim.nonEmptyEnv" (list .Values.realtime.env "REDIS_URL")) }}
{{- $uncovered := include "sim.redisUncoveredComponents" (dict "root" . "shared" $inSecret) }}
{{- if $uncovered }}
{{- fail (printf "Sim requires Redis: redis.enabled=false but no REDIS_URL reaches the %s pod. Set app.env.REDIS_URL to your Redis (redis:// or rediss://), add a REDIS_URL entry to extraEnvVars (e.g. valueFrom.secretKeyRef), supply it via app.secrets.existingSecret or externalSecrets.remoteRefs.app.REDIS_URL, or set redis.enabled=true to deploy the bundled Redis." $uncovered) }}
{{- end }}
{{- end }}
{{- end }}

{{/*
"true" when the env map (first arg) holds a non-empty value for the key (second arg).
*/}}
{{- define "sim.nonEmptyEnv" -}}
{{- $value := index (index . 0 | default dict) (index . 1) -}}
{{- if and $value (ne (toString $value) "") (ne (toString $value) "<nil>") -}}
true
{{- end -}}
{{- end }}

{{/*
The app env keys the chart wires to the in-cluster Mothership, comma-joined, or empty. They are
chart-computed defaults, so they follow the envDefaults rules: none in existingSecret mode (the
pre-created Secret is the source of truth), and a key is skipped when app.env sets it or, under
ESO, externalSecrets.remoteRefs.app maps it, since an inline env entry would mask that value.
*/}}
{{- define "sim.app.copilotWiredKeys" -}}
{{- $useExistingSecret := and .Values.app.secrets.existingSecret.enabled (not .Values.externalSecrets.enabled) -}}
{{- if and .Values.copilot.enabled (not $useExistingSecret) -}}
{{- $remoteRefs := default (dict) (default (dict) .Values.externalSecrets.remoteRefs).app -}}
{{- $keys := list -}}
{{- range $key := list "SIM_AGENT_API_URL" "MOTHERSHIP_SIM_TRANSPORT" "COPILOT_API_KEY" -}}
{{- $mapped := and $.Values.externalSecrets.enabled (index $remoteRefs $key) -}}
{{- if not (or (include "sim.nonEmptyEnv" (list $.Values.app.env $key)) $mapped) -}}
{{- $keys = append $keys $key -}}
{{- end -}}
{{- end -}}
{{- join "," $keys -}}
{{- end -}}
{{- end }}

{{/*
"true" when an image root pins a tag or a digest, else empty.
*/}}
{{- define "sim.imagePinned" -}}
{{- if or (include "sim.nonEmptyEnv" (list . "tag")) (include "sim.nonEmptyEnv" (list . "digest")) -}}
true
{{- end -}}
{{- end }}

{{/*
With redis.enabled=false, the enabled components ("app", "realtime", joined by
" and ") that no REDIS_URL source reaches. `shared` is whether the app Secret
carries REDIS_URL, which both pods envFrom. An envDefaults REDIS_URL counts
only while no app.env (or, for realtime, realtime.env) REDIS_URL masks it: the
deployments skip inlining a default the operator set there. Empty when every
enabled component is covered, or when the chart deploys Redis itself.
*/}}
{{- define "sim.redisUncoveredComponents" -}}
{{- $root := .root -}}
{{- if not $root.Values.redis.enabled -}}
{{- $shared := .shared -}}
{{- range $root.Values.extraEnvVars | default list -}}
{{- if and (eq (toString .name) "REDIS_URL") (or .valueFrom (and .value (ne (toString .value) ""))) -}}
{{- $shared = true -}}
{{- end -}}
{{- end -}}
{{- $setInAppEnv := include "sim.nonEmptyEnv" (list $root.Values.app.env "REDIS_URL") -}}
{{- $setInRealtimeEnv := include "sim.nonEmptyEnv" (list $root.Values.realtime.env "REDIS_URL") -}}
{{- $appDefault := and (not $setInAppEnv) (include "sim.nonEmptyEnv" (list $root.Values.app.envDefaults "REDIS_URL")) -}}
{{- $realtimeDefault := and (not $setInAppEnv) (not $setInRealtimeEnv) (include "sim.nonEmptyEnv" (list $root.Values.realtime.envDefaults "REDIS_URL")) -}}
{{- $uncovered := list -}}
{{- if and $root.Values.app.enabled (not $shared) (not $appDefault) -}}
{{- $uncovered = append $uncovered "app" -}}
{{- end -}}
{{- if and $root.Values.realtime.enabled (not $shared) (not $realtimeDefault) -}}
{{- $uncovered = append $uncovered "realtime" -}}
{{- end -}}
{{- join " and " $uncovered -}}
{{- end -}}
{{- end }}

{{/*
Validate that every key set in app.env / realtime.env is also mapped in
externalSecrets.remoteRefs.app when ESO is enabled. When ESO is on, the
chart-managed Secret is not rendered — anything not mapped via ESO would
be silently missing at runtime.

Chart-computed keys (DATABASE_URL, SOCKET_SERVER_URL, OLLAMA_URL, PII_URL)
are exempt because they're inlined on the container, not sourced from the
Secret.

Fail-fast is only safe for ESO because we can introspect remoteRefs at
template time. For existingSecret we cannot read the user's pre-created
Secret, so coverage there is documented (values.yaml + README) rather
than enforced.
*/}}
{{- define "sim.validateExternalSecretCoverage" -}}
{{- if and .Values.externalSecrets .Values.externalSecrets.enabled -}}
{{- $remoteRefs := default (dict) (default (dict) .Values.externalSecrets.remoteRefs).app -}}
{{- $chartComputed := list "DATABASE_URL" "SOCKET_SERVER_URL" "OLLAMA_URL" "PII_URL" -}}
{{- $appEnv := default (dict) .Values.app.env -}}
{{/*
  Required-key coverage: these are non-optional at runtime. With ESO enabled
  the chart-managed Secret is not rendered, so a missing key surfaces as a
  runtime CrashLoopBackOff with cryptic env errors. Fail at template time
  if the key is neither set in app.env nor mapped via remoteRefs.app.
*/}}
{{- /*
  Only remoteRefs reach the synced Secret: app.env / realtime.env must be mapped there too (checked
  below for each enabled component), and a disabled component's env is synced nowhere.
*/ -}}
{{- $redisInSecret := index $remoteRefs "REDIS_URL" -}}
{{- $redisUncovered := include "sim.redisUncoveredComponents" (dict "root" . "shared" $redisInSecret) -}}
{{- if $redisUncovered -}}
{{- fail (printf "Required key 'REDIS_URL' is missing for the %s pod: redis.enabled=false and externalSecrets.enabled=true but the key is neither mapped in externalSecrets.remoteRefs.app nor supplied by an extraEnvVars entry. Map it via externalSecrets.remoteRefs.app.REDIS_URL='path/in/store' so it is synced into the app Secret." $redisUncovered) }}
{{- end -}}
{{- if .Values.app.enabled -}}
{{- $required := list "BETTER_AUTH_SECRET" "ENCRYPTION_KEY" "INTERNAL_API_SECRET" -}}
{{- if .Values.cronjobs.enabled -}}
{{- $required = append $required "CRON_SECRET" -}}
{{- end -}}
{{- range $key := $required -}}
{{- $inEnv := index $appEnv $key -}}
{{- $mapped := index $remoteRefs $key -}}
{{- if and (or (not $inEnv) (eq (toString $inEnv) "") (eq (toString $inEnv) "<nil>")) (not $mapped) -}}
{{- fail (printf "Required key '%s' is missing: externalSecrets.enabled=true but the key is neither set in app.env nor mapped in externalSecrets.remoteRefs.app. Map it via externalSecrets.remoteRefs.app.%s='path/in/store' so it is synced into the app Secret." $key $key) }}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if .Values.app.enabled -}}
{{- range $key, $value := default (dict) .Values.app.env -}}
{{- if not (has $key $chartComputed) -}}
{{- if and (ne (toString $value) "") (ne (toString $value) "<nil>") -}}
{{- $mapped := index $remoteRefs $key -}}
{{- if not $mapped -}}
{{- fail (printf "Key '%s' is set in app.env but externalSecrets.enabled=true and externalSecrets.remoteRefs.app.%s is not configured. When ESO is enabled the chart-managed app Secret is not rendered, so the container would start with no value. Either map it via externalSecrets.remoteRefs.app.%s='path/in/store' or remove it from app.env." $key $key $key) }}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if .Values.realtime.enabled -}}
{{- range $key, $value := default (dict) .Values.realtime.env -}}
{{- if not (has $key $chartComputed) -}}
{{- if and (ne (toString $value) "") (ne (toString $value) "<nil>") -}}
{{- $mapped := index $remoteRefs $key -}}
{{- if not $mapped -}}
{{- fail (printf "Key '%s' is set in realtime.env but externalSecrets.enabled=true and externalSecrets.remoteRefs.app.%s is not configured. Either map it via externalSecrets.remoteRefs.app.%s='path/in/store' or remove it from realtime.env." $key $key $key) }}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
Get the app secrets name
Returns the name of the secret containing app credentials (auth, encryption keys)
*/}}
{{- define "sim.appSecretName" -}}
{{- if and .Values.app.secrets .Values.app.secrets.existingSecret .Values.app.secrets.existingSecret.enabled -}}
{{- .Values.app.secrets.existingSecret.name -}}
{{- else -}}
{{- printf "%s-app-secrets" (include "sim.fullname" .) -}}
{{- end -}}
{{- end }}

{{/*
Get the PostgreSQL secret name
Returns the name of the secret containing PostgreSQL password
*/}}
{{- define "sim.postgresqlSecretName" -}}
{{- if and .Values.postgresql.auth.existingSecret .Values.postgresql.auth.existingSecret.enabled -}}
{{- .Values.postgresql.auth.existingSecret.name -}}
{{- else -}}
{{- printf "%s-postgresql-secret" (include "sim.fullname" .) -}}
{{- end -}}
{{- end }}

{{/*
Get the external database secret name
Returns the name of the secret containing external database password
*/}}
{{- define "sim.externalDbSecretName" -}}
{{- if and .Values.externalDatabase.existingSecret .Values.externalDatabase.existingSecret.enabled -}}
{{- .Values.externalDatabase.existingSecret.name -}}
{{- else -}}
{{- printf "%s-external-db-secret" (include "sim.fullname" .) -}}
{{- end -}}
{{- end }}

{{/*
Check if app secrets should be created by the chart
Returns true if we should create the app secrets (not using existing or ESO)
*/}}
{{- define "sim.createAppSecrets" -}}
{{- $useExistingAppSecret := and .Values.app.secrets .Values.app.secrets.existingSecret .Values.app.secrets.existingSecret.enabled }}
{{- $useExternalSecrets := and .Values.externalSecrets .Values.externalSecrets.enabled }}
{{- if not (or $useExistingAppSecret $useExternalSecrets) -}}
true
{{- end -}}
{{- end }}

{{/*
Check if PostgreSQL secret should be created by the chart
Returns true if we should create the PostgreSQL secret (not using existing or ESO)
*/}}
{{- define "sim.createPostgresqlSecret" -}}
{{- $useExistingSecret := and .Values.postgresql.auth.existingSecret .Values.postgresql.auth.existingSecret.enabled }}
{{- $useExternalSecrets := and .Values.externalSecrets .Values.externalSecrets.enabled }}
{{- if not (or $useExistingSecret $useExternalSecrets) -}}
true
{{- end -}}
{{- end }}

{{/*
Check if external database secret should be created by the chart
Returns true if we should create the external database secret (not using existing or ESO)
*/}}
{{- define "sim.createExternalDbSecret" -}}
{{- $useExistingSecret := and .Values.externalDatabase.existingSecret .Values.externalDatabase.existingSecret.enabled }}
{{- $useExternalSecrets := and .Values.externalSecrets .Values.externalSecrets.enabled }}
{{- if not (or $useExistingSecret $useExternalSecrets) -}}
true
{{- end -}}
{{- end }}

{{/*
Ollama URL
*/}}
{{- define "sim.ollamaUrl" -}}
{{- if .Values.ollama.enabled }}
{{- $serviceName := printf "%s-ollama" (include "sim.fullname" .) }}
{{- $port := .Values.ollama.service.port }}
{{- printf "http://%s:%v" $serviceName $port }}
{{- else }}
{{- .Values.app.env.OLLAMA_URL | default "http://localhost:11434" }}
{{- end }}
{{- end }}

{{/*
PII (Presidio) service URL
*/}}
{{- define "sim.piiUrl" -}}
{{- if .Values.pii.enabled }}
{{- $serviceName := printf "%s-pii" (include "sim.fullname" .) }}
{{- $port := .Values.pii.service.port }}
{{- printf "http://%s:%v" $serviceName $port }}
{{- else }}
{{- .Values.app.env.PII_URL | default "http://localhost:5001" }}
{{- end }}
{{- end }}

{{/*
Whether the chart owns Redis for this release.

False only when the operator points app.env.REDIS_URL at their own instance —
then deploying a bundled one would leave an unused pod. Secret-manager modes do
NOT suppress it: the bundled URL ships as a ConfigMap listed before the app
Secret in envFrom, so any operator-supplied REDIS_URL (chart Secret, pre-created
Secret, or ESO-synced) overrides it without the chart needing to see the value.
See templates/configmap-redis.yaml.
*/}}
{{- define "sim.chartManagesRedis" -}}
{{- if and .Values.redis.enabled (not (.Values.app.env.REDIS_URL | default "")) -}}
true
{{- end -}}
{{- end }}

{{/*
Socket Server URL (internal)
*/}}
{{- define "sim.socketServerUrl" -}}
{{- if .Values.realtime.enabled }}
{{- $serviceName := printf "%s-realtime" (include "sim.fullname" .) }}
{{- $port := .Values.realtime.service.port }}
{{- printf "http://%s:%v" $serviceName $port }}
{{- else }}
{{- .Values.app.env.SOCKET_SERVER_URL | default "http://localhost:3002" }}
{{- end }}
{{- end }}

{{/*
Resource limits and requests
*/}}
{{- define "sim.resources" -}}
{{- if .resources }}
resources:
  {{- if .resources.limits }}
  limits:
    {{- toYaml .resources.limits | nindent 4 }}
  {{- end }}
  {{- if .resources.requests }}
  requests:
    {{- toYaml .resources.requests | nindent 4 }}
  {{- end }}
{{- end }}
{{- end }}

{{/*
Pod-level security context with Pod Security Standards "restricted" defaults.
User-supplied `.podSecurityContext` values override defaults (user wins).
Usage: {{ include "sim.podSecurityContext" .Values.app | nindent 6 }}
*/}}
{{- define "sim.podSecurityContext" -}}
{{- $defaults := dict "runAsNonRoot" true "runAsUser" 1001 "runAsGroup" 1001 "fsGroup" 1001 "seccompProfile" (dict "type" "RuntimeDefault") -}}
{{- $user := default (dict) .podSecurityContext -}}
{{- $merged := mergeOverwrite (deepCopy $defaults) $user -}}
securityContext:
  {{- toYaml $merged | nindent 2 }}
{{- end }}

{{/*
Container-level security context with Pod Security Standards "restricted" defaults.
User-supplied `.securityContext` values override defaults (user wins).
`readOnlyRootFilesystem` is intentionally NOT defaulted — set it per-workload in values
when the container can tolerate a read-only root (Next.js writes to `.next/cache` and `.next/server/route-cache`,
Postgres writes to `/var/lib/postgresql/data`, so they're left writable by default).
Usage: {{ include "sim.containerSecurityContext" .Values.app | nindent 10 }}
*/}}
{{- define "sim.containerSecurityContext" -}}
{{- $defaults := dict "runAsNonRoot" true "allowPrivilegeEscalation" false "capabilities" (dict "drop" (list "ALL")) "seccompProfile" (dict "type" "RuntimeDefault") -}}
{{- $user := default (dict) .securityContext -}}
{{- $merged := mergeOverwrite (deepCopy $defaults) $user -}}
securityContext:
  {{- toYaml $merged | nindent 2 }}
{{- end }}

{{/*
Backwards-compatible alias for container security context.
*/}}
{{- define "sim.securityContext" -}}
{{- include "sim.containerSecurityContext" . }}
{{- end }}

{{/*
Node selector
*/}}
{{- define "sim.nodeSelector" -}}
{{- if .nodeSelector }}
nodeSelector:
  {{- toYaml .nodeSelector | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Tolerations
*/}}
{{- define "sim.tolerations" -}}
{{- if .tolerations }}
tolerations:
  {{- toYaml .tolerations | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Affinity
*/}}
{{- define "sim.affinity" -}}
{{- if .affinity }}
affinity:
  {{- toYaml .affinity | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Topology spread constraints — spreads pods across failure domains.
Pass the per-component spec (.Values.app, .Values.realtime, ...). Users supply
the full constraint list including labelSelector; pattern mirrors affinity.
Usage: {{ include "sim.topologySpreadConstraints" .Values.app | nindent 6 }}
*/}}
{{- define "sim.topologySpreadConstraints" -}}
{{- if .topologySpreadConstraints }}
topologySpreadConstraints:
  {{- toYaml .topologySpreadConstraints | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Copilot environment secret name
*/}}
{{- define "sim.copilot.envSecretName" -}}
{{- if and .Values.copilot.server.secret.name (ne .Values.copilot.server.secret.name "") -}}
{{- .Values.copilot.server.secret.name -}}
{{- else -}}
{{- printf "%s-copilot-env" (include "sim.fullname" .) -}}
{{- end -}}
{{- end }}

{{/*
Copilot database secret name
*/}}
{{- define "sim.copilot.databaseSecretName" -}}
{{- if .Values.copilot.postgresql.enabled -}}
{{- printf "%s-copilot-postgresql-secret" (include "sim.fullname" .) -}}
{{- else if and .Values.copilot.database.existingSecretName (ne .Values.copilot.database.existingSecretName "") -}}
{{- .Values.copilot.database.existingSecretName -}}
{{- else -}}
{{- printf "%s-copilot-database-secret" (include "sim.fullname" .) -}}
{{- end -}}
{{- end }}

{{/*
Copilot database secret key
*/}}
{{- define "sim.copilot.databaseSecretKey" -}}
{{- default "DATABASE_URL" .Values.copilot.database.secretKey -}}
{{- end }}

{{/*
Validate Copilot configuration
*/}}
{{- define "sim.copilot.validate" -}}
{{- if .Values.copilot.enabled -}}
  {{- if not (include "sim.imagePinned" .Values.copilot.server.image) -}}
    {{- fail "copilot.server.image.tag (or copilot.server.image.digest) is required when copilot.enabled=true: the copilot (Mothership) image is versioned separately from this chart, so pin the main-<commit> tag or the digest from the Mothership release notes. The image is a private Docker Hub repository: create a docker-registry Secret for docker.io with username simstudioai and the Sim-issued registry token, and list it in copilot.server.imagePullSecrets." -}}
  {{- end -}}
  {{- /* Names the Go service read; the TypeScript image ignores them and would refuse to start. */ -}}
  {{- $renamed := dict "SIM_AGENT_API_KEY" "COPILOT_INBOUND_API_KEY" "SIM_BASE_URL" "SIM_ENDPOINT" "OPENAI_API_KEY_1" "OPENAI_API_KEY" -}}
  {{- $env := .Values.copilot.server.env -}}
  {{- $remoteRefs := default (dict) (default (dict) .Values.externalSecrets.remoteRefs).copilot -}}
  {{- range $old, $new := $renamed -}}
    {{- if or (include "sim.nonEmptyEnv" (list $env $old)) (index $remoteRefs $old) -}}
      {{- fail (printf "copilot %s was renamed to %s in chart 1.16.0 (the TypeScript Mothership image does not read the old name). Move the value under the new key in copilot.server.env or externalSecrets.remoteRefs.copilot." $old $new) -}}
    {{- end -}}
  {{- end -}}
  {{- if and (not .Values.copilot.server.secret.create) (or (not .Values.copilot.server.secret.name) (eq .Values.copilot.server.secret.name "")) -}}
    {{- fail "copilot.server.secret.name must be provided when copilot.server.secret.create=false" -}}
  {{- end -}}
  {{- if .Values.copilot.server.secret.create -}}
    {{- $useExternalSecrets := and .Values.externalSecrets .Values.externalSecrets.enabled -}}
    {{- $required := list "INTERNAL_API_SECRET" "LICENSE_KEY" "COPILOT_INBOUND_API_KEY" "SIM_ENDPOINT" "REDIS_URL" -}}
    {{- range $key := $required -}}
      {{- $inEnv := and $env (index $env $key) (ne (index $env $key) "") -}}
      {{- $mapped := index $remoteRefs $key -}}
      {{- if not (or $inEnv (and $useExternalSecrets $mapped)) -}}
        {{- if $useExternalSecrets -}}
          {{- fail (printf "Required key '%s' is missing: externalSecrets.enabled=true but the key is neither set in copilot.server.env nor mapped in externalSecrets.remoteRefs.copilot. Map it via externalSecrets.remoteRefs.copilot.%s='path/in/store' so it is synced into the copilot Secret." $key $key) -}}
        {{- else -}}
          {{- fail (printf "copilot.server.env.%s is required when copilot is enabled" $key) -}}
        {{- end -}}
      {{- end -}}
      {{- if not $useExternalSecrets -}}
        {{- include "sim.rejectPlaceholderSecret" (list (printf "copilot.server.env.%s" $key) (index (default dict $env) $key)) -}}
      {{- end -}}
    {{- end -}}
    {{- if $useExternalSecrets -}}
      {{- range $key, $value := $env -}}
        {{- if and (ne (toString $value) "") (ne (toString $value) "<nil>") -}}
          {{- if not (index $remoteRefs $key) -}}
            {{- fail (printf "Key '%s' is set in copilot.server.env but externalSecrets.enabled=true and externalSecrets.remoteRefs.copilot.%s is not configured. When ESO is enabled the chart-managed copilot Secret is not rendered, so the container would start with no value. Either map it via externalSecrets.remoteRefs.copilot.%s='path/in/store' or remove it from copilot.server.env." $key $key $key) -}}
          {{- end -}}
        {{- end -}}
      {{- end -}}
    {{- end -}}
  {{- end -}}
  {{- if .Values.copilot.postgresql.enabled -}}
    {{- if or (not .Values.copilot.postgresql.auth.password) (eq .Values.copilot.postgresql.auth.password "") -}}
      {{- fail "copilot.postgresql.auth.password is required when copilot.postgresql.enabled=true" -}}
    {{- end -}}
    {{- include "sim.rejectPlaceholderSecret" (list "copilot.postgresql.auth.password" .Values.copilot.postgresql.auth.password) -}}
  {{- else -}}
    {{- if and (or (not .Values.copilot.database.existingSecretName) (eq .Values.copilot.database.existingSecretName "")) (or (not .Values.copilot.database.url) (eq .Values.copilot.database.url "")) -}}
      {{- fail "Provide copilot.database.existingSecretName or copilot.database.url when copilot.postgresql.enabled=false" -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- end }}

{{/*
Inline env entries the app container applies over its Secret, in precedence order (a later entry
for the same name wins): envDefaults (see sim.envDefaultsEntries), existingSecret-mode app.env
values, then extraEnvVars. The derived NEXT_PUBLIC_SOCKET_URL and BETTER_AUTH_URL are emitted only
when no other source sets them; BETTER_AUTH_URL comes last, so its $(NEXT_PUBLIC_APP_URL) expands
whichever entry defines that. Shared with the migrations init container so both resolve a key alike.
*/}}
{{- define "sim.appEnvOverrides" -}}
{{- include "sim.envDefaultsEntries" (dict "root" . "component" "app") }}
{{- /*
  In existingSecret mode the chart-managed Secret is not rendered, so
  non-empty values in app.env would otherwise go nowhere — inline them
  here so the user's overrides actually reach the pod. Skipped in ESO
  mode (ESO is the source of truth; inlining would mask the synced value)
  and in inline mode (values flow through the chart-managed Secret).
*/}}
{{- if and .Values.app.secrets.existingSecret.enabled (not .Values.externalSecrets.enabled) }}
{{- $chartComputed := list "DATABASE_URL" "SOCKET_SERVER_URL" "OLLAMA_URL" "PII_URL" }}
{{- range $key, $value := .Values.app.env | default dict }}
{{- if and (ne (toString $value) "") (ne (toString $value) "<nil>") (not (has $key $chartComputed)) }}
- name: {{ $key }}
  value: {{ $value | quote }}
{{- end }}
{{- end }}
{{- end }}
{{- include "sim.socketUrlEntry" . }}
{{- with .Values.extraEnvVars }}
{{ toYaml . }}
{{- end }}
{{- include "sim.betterAuthUrlEntry" (dict "root" . "component" "app") }}
{{- end }}

{{/*
Every envDefaults value a released chart has shipped, per component ("app" or "realtime"), as YAML
mapping each key to a list of values. In existingSecret mode a value on this list is not the
operator's choice, even from a values file copied from an older chart (NEXT_PUBLIC_BRAND_NAME,
BETTER_AUTH_URL, the free-tier limits), so it is never inlined over the Secret. Helm does not
expose a chart's own values.yaml to templates (.Files leaves it out), so the values are listed
here. Only ever add to a list: tests/env-defaults_test.yaml fails when today's values.yaml holds a
value missing here, or when one from tests/values/historical-env-defaults.yaml is dropped.
*/}}
{{- define "sim.shippedEnvDefaults" -}}
{{- if eq . "realtime" }}
ALLOWED_ORIGINS: ["http://localhost:3000"]
BETTER_AUTH_URL: ["http://localhost:3000"]
NEXT_PUBLIC_APP_URL: ["http://localhost:3000"]
NODE_ENV: ["production"]
{{- else }}
ACCESS_CONTROL_ENABLED: ["false"]
ADMISSION_GATE_MAX_INFLIGHT: ["500"]
BETTER_AUTH_URL: ["http://localhost:3000"]
BILLING_CONCURRENCY_LIMIT_ENTERPRISE: ["1000"]
BILLING_CONCURRENCY_LIMIT_FREE: ["10"]
BILLING_CONCURRENCY_LIMIT_PRO: ["50"]
BILLING_CONCURRENCY_LIMIT_TEAM: ["200"]
EMAIL_VERIFICATION_ENABLED: ["false"]
ENTERPRISE_TABLE_ROWS_LIMIT: ["1000000"]
ENTERPRISE_TABLES_LIMIT: ["10000"]
EXECUTION_TIMEOUT_ASYNC_ENTERPRISE: ["5400"]
EXECUTION_TIMEOUT_ASYNC_FREE: ["5400"]
EXECUTION_TIMEOUT_ASYNC_PRO: ["5400"]
EXECUTION_TIMEOUT_ASYNC_TEAM: ["5400"]
EXECUTION_TIMEOUT_ENTERPRISE: ["3000"]
EXECUTION_TIMEOUT_FREE: ["300"]
EXECUTION_TIMEOUT_PRO: ["3000"]
EXECUTION_TIMEOUT_TEAM: ["3000"]
FREE_TABLE_ROWS_LIMIT: ["1000"]
FREE_TABLES_LIMIT: ["3"]
IVM_DISTRIBUTED_LEASE_MIN_TTL_MS: ["120000"]
IVM_DISTRIBUTED_MAX_INFLIGHT_PER_OWNER: ["2200"]
IVM_MAX_ACTIVE_PER_OWNER: ["200"]
IVM_MAX_CONCURRENT: ["10000"]
IVM_MAX_FETCH_OPTIONS_JSON_CHARS: ["262144"]
IVM_MAX_FETCH_RESPONSE_BYTES: ["8388608"]
IVM_MAX_FETCH_RESPONSE_CHARS: ["4000000"]
IVM_MAX_FETCH_URL_LENGTH: ["8192"]
IVM_MAX_OWNER_WEIGHT: ["5"]
IVM_MAX_PER_WORKER: ["2500"]
IVM_MAX_QUEUE_SIZE: ["10000"]
IVM_MAX_QUEUED_PER_OWNER: ["2000"]
IVM_MAX_STDOUT_CHARS: ["200000"]
IVM_POOL_SIZE: ["4"]
IVM_QUEUE_TIMEOUT_MS: ["300000"]
IVM_WORKER_IDLE_TIMEOUT_MS: ["60000"]
NEXT_PUBLIC_ACCESS_CONTROL_ENABLED: ["false"]
NEXT_PUBLIC_APP_URL: ["http://localhost:3000"]
NEXT_PUBLIC_BRAND_NAME: ["Sim"]
NEXT_PUBLIC_ORGANIZATIONS_ENABLED: ["false"]
NEXT_PUBLIC_SUPPORT_EMAIL: ["help@sim.ai"]
NEXT_TELEMETRY_DISABLED: ["1"]
NODE_ENV: ["production"]
ORGANIZATIONS_ENABLED: ["false"]
PRO_TABLE_ROWS_LIMIT: ["5000"]
PRO_TABLES_LIMIT: ["25"]
RATE_LIMIT_FREE_ASYNC: ["200"]
RATE_LIMIT_FREE_SYNC: ["50"]
RATE_LIMIT_WINDOW_MS: ["60000"]
TEAM_TABLE_ROWS_LIMIT: ["10000"]
TEAM_TABLES_LIMIT: ["100"]
VERTEX_LOCATION: ["us-central1"]
{{- end }}
{{- end }}

{{/*
"true" when an extraEnvVars entry (first arg: the list) supplies the key (second arg), by a
non-empty value or a valueFrom.
*/}}
{{- define "sim.extraEnvSets" -}}
{{- $key := index . 1 -}}
{{- range index . 0 | default list -}}
{{- if and (eq (toString .name) $key) (or .valueFrom (and .value (ne (toString .value) ""))) -}}
true
{{- end -}}
{{- end -}}
{{- end }}

{{/*
"true" when the key (dict "root" $ "key" "<KEY>") is mapped in externalSecrets.remoteRefs.app and
External Secrets is on, so the synced app Secret carries it.
*/}}
{{- define "sim.remoteRefMapsApp" -}}
{{- $values := .root.Values -}}
{{- if $values.externalSecrets.enabled -}}
{{- $remoteRefs := default (dict) (default (dict) $values.externalSecrets.remoteRefs).app -}}
{{- if index $remoteRefs .key -}}
true
{{- end -}}
{{- end -}}
{{- end }}

{{/*
"true" when the operator supplies the key (dict "root" $ "key" "<KEY>" "component" "app"|"realtime")
anywhere the chart can see on that component's pod: app.env (the shared Secret), the component's
env and envDefaults, extraEnvVars, or remoteRefs.app under External Secrets.
*/}}
{{- define "sim.keySupplied" -}}
{{- $values := .root.Values -}}
{{- $component := index $values .component -}}
{{- if or (include "sim.nonEmptyEnv" (list $values.app.env .key)) (include "sim.nonEmptyEnv" (list $component.env .key)) (include "sim.nonEmptyEnv" (list $component.envDefaults .key)) (include "sim.extraEnvSets" (list $values.extraEnvVars .key)) (include "sim.remoteRefMapsApp" (dict "root" .root "key" .key)) -}}
true
{{- end -}}
{{- end }}

{{/*
Inline env entries for a component's envDefaults (dict "root" $ "component" "app"|"realtime").
Kubernetes `env` beats `envFrom`, so a default is skipped wherever it would mask a value the
operator supplied through the Secret:
  - app.env (and, for realtime, realtime.env) sets the key: it reaches the pod via the Secret, or
    inline in existingSecret mode
  - External Secrets maps the key in remoteRefs.app: the synced Secret carries it
  - existingSecret mode and the value is still the chart's shipped default: the pre-created Secret
    is the source of truth, so only a value the operator changed in envDefaults is inlined
*/}}
{{- define "sim.envDefaultsEntries" -}}
{{- $root := .root -}}
{{- $values := $root.Values -}}
{{- $useExistingSecret := and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled) -}}
{{- $maskingEnvs := list $values.app.env -}}
{{- if eq .component "realtime" -}}
{{- $maskingEnvs = append $maskingEnvs $values.realtime.env -}}
{{- end -}}
{{- $shipped := include "sim.shippedEnvDefaults" .component | fromYaml -}}
{{- range $key, $value := (index $values .component).envDefaults | default dict -}}
{{- $masked := include "sim.remoteRefMapsApp" (dict "root" $root "key" $key) -}}
{{- range $env := $maskingEnvs -}}
{{- if include "sim.nonEmptyEnv" (list $env $key) -}}
{{- $masked = "true" -}}
{{- end -}}
{{- end -}}
{{- if and $useExistingSecret (has (toString $value) (index $shipped $key | default list)) -}}
{{- $masked = "true" -}}
{{- end -}}
{{- if and (not $masked) (ne (toString $value) "") (ne (toString $value) "<nil>") }}
- name: {{ $key }}
  value: {{ $value | quote }}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
BETTER_AUTH_URL for a component (dict "root" $ "component" "app"|"realtime") when the operator set
it nowhere the chart can see: it follows NEXT_PUBLIC_APP_URL through dependent env expansion, which
resolves against envFrom and every earlier env entry, so it is emitted last.
Never in existingSecret mode, where the pre-created Secret may hold it and an inline entry would
mask it.
*/}}
{{- define "sim.betterAuthUrlEntry" -}}
{{- $values := .root.Values -}}
{{- $useExistingSecret := and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled) -}}
{{- $explicit := include "sim.keySupplied" (dict "root" .root "key" "BETTER_AUTH_URL" "component" .component) -}}
{{- if not (or $useExistingSecret $explicit) }}
- name: BETTER_AUTH_URL
  value: "$(NEXT_PUBLIC_APP_URL)"
{{- end -}}
{{- end }}

{{/*
The host an ingress serves realtime on: realtime.host, or the app host when it is empty or
sim-ws.local, the placeholder charts before 1.20.0 shipped (a values file copied from one still names
it, and no browser connects there). Takes the ingress values (.Values.ingress or .Values.ingressInternal).
*/}}
{{- define "sim.ingressRealtimeHost" -}}
{{- if or (not .realtime.host) (eq (toString .realtime.host) "sim-ws.local") -}}
{{- .app.host -}}
{{- else -}}
{{- .realtime.host -}}
{{- end -}}
{{- end }}

{{/*
The realtime ingress paths, as a YAML list. Under the pre-1.20.0 placeholder host the old default
paths ([/ Prefix]) become /socket.io, since that host now resolves to the app host. Takes the
ingress values.
*/}}
{{- define "sim.ingressRealtimePaths" -}}
{{- $paths := .realtime.paths | default list -}}
{{- if and (eq (toString .realtime.host) "sim-ws.local") (eq (len $paths) 1) (eq (toString (index $paths 0).path) "/") (eq (toString (index $paths 0).pathType) "Prefix") -}}
{{- $paths = list (dict "path" "/socket.io" "pathType" "Prefix") -}}
{{- end -}}
{{- toYaml $paths -}}
{{- end }}

{{/*
Fail when realtime shares the app's ingress host with a "/" path: that rule is listed first and
would route every app request to realtime. Takes (list <ingress values> "<values path>").
*/}}
{{- define "sim.validateIngressRealtimePaths" -}}
{{- $ingress := index . 0 -}}
{{- if eq (include "sim.ingressRealtimeHost" $ingress) (toString $ingress.app.host) -}}
{{- range include "sim.ingressRealtimePaths" $ingress | fromYamlArray -}}
{{- if eq (toString .path) "/" -}}
{{- fail (printf "%s.realtime.paths contains \"/\" while realtime shares the app host %q: that rule would send every app request to the realtime service. Use the path /socket.io (the default), or set %s.realtime.host to a separate hostname." (index $ 1) (toString $ingress.app.host) (index $ 1)) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
NEXT_PUBLIC_SOCKET_URL for the app when the public ingress serves realtime on its own host and the
operator set the URL nowhere the chart can see. Browsers otherwise connect to the page's origin,
which that ingress does not route to realtime. The scheme is https when ingress.tls.enabled or the
NEXT_PUBLIC_APP_URL the pod resolves (extraEnvVars, else app.env, else app.envDefaults) is https.
A URL only External Secrets supplies is opaque, so it falls back to ingress.tls.enabled; with TLS
terminated in front of the ingress, set NEXT_PUBLIC_SOCKET_URL. Never in existingSecret mode (the
pre-created Secret may hold it).
*/}}
{{- define "sim.socketUrlEntry" -}}
{{- $values := .Values -}}
{{- $useExistingSecret := and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled) -}}
{{- if and $values.ingress.enabled $values.realtime.enabled (not $useExistingSecret) -}}
{{- $realtimeHost := include "sim.ingressRealtimeHost" $values.ingress -}}
{{- $explicit := include "sim.keySupplied" (dict "root" . "key" "NEXT_PUBLIC_SOCKET_URL" "component" "app") -}}
{{- /* https when the ingress terminates TLS, or when the public app URL says a load balancer in front does. */ -}}
{{- $appUrl := toString (index ($values.app.envDefaults | default dict) "NEXT_PUBLIC_APP_URL") -}}
{{- if include "sim.nonEmptyEnv" (list $values.app.env "NEXT_PUBLIC_APP_URL") -}}
{{- $appUrl = toString (index $values.app.env "NEXT_PUBLIC_APP_URL") -}}
{{- end -}}
{{- if include "sim.remoteRefMapsApp" (dict "root" . "key" "NEXT_PUBLIC_APP_URL") -}}
{{- $appUrl = "" -}}
{{- end -}}
{{- range $values.extraEnvVars | default list -}}
{{- if eq (toString .name) "NEXT_PUBLIC_APP_URL" -}}
{{- $appUrl = ternary "" (toString .value) (empty .value) -}}
{{- end -}}
{{- end -}}
{{- $scheme := "http" -}}
{{- if or (and $values.ingress.tls $values.ingress.tls.enabled) (hasPrefix "https://" $appUrl) -}}
{{- $scheme = "https" -}}
{{- end -}}
{{- if and (ne $realtimeHost (toString $values.ingress.app.host)) (not $explicit) }}
- name: NEXT_PUBLIC_SOCKET_URL
  value: {{ printf "%s://%s" $scheme $realtimeHost | quote }}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
"true" when the app stores uploads on its container filesystem: STORAGE_PROVIDER is "local", or it
is unset and no object store has the keys the app needs to select it (packages/deployment-config
STORAGE_CAPABILITY: azure = AZURE_STORAGE_CONTAINER_NAME + AZURE_CONNECTION_STRING or
AZURE_ACCOUNT_NAME + AZURE_ACCOUNT_KEY, s3 = AWS_REGION + S3_BUCKET_NAME, gcs = GCS_BUCKET_NAME).
A key counts when app.env, app.envDefaults, extraEnvVars, or (under External Secrets)
remoteRefs.app supplies it. A pre-created app Secret cannot be read, so it is trusted, and a volume
mounted at the uploads directory keeps the files.
*/}}
{{- define "sim.localStorageInUse" -}}
{{- $root := . -}}
{{- $values := .Values -}}
{{- $useExistingSecret := and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled) -}}
{{- $uploadsMounted := false -}}
{{- range concat ($values.extraVolumeMounts | default list) ($values.app.extraVolumeMounts | default list) -}}
{{- if eq (trimSuffix "/" (toString .mountPath)) "/app/apps/sim/uploads" -}}
{{- $uploadsMounted = true -}}
{{- end -}}
{{- end -}}
{{- if and $values.app.enabled (not $useExistingSecret) (not $uploadsMounted) -}}
{{- $present := dict -}}
{{- range $key := list "AWS_REGION" "S3_BUCKET_NAME" "AZURE_STORAGE_CONTAINER_NAME" "AZURE_CONNECTION_STRING" "AZURE_ACCOUNT_NAME" "AZURE_ACCOUNT_KEY" "GCS_BUCKET_NAME" -}}
{{- if include "sim.keySupplied" (dict "root" $root "key" $key "component" "app") -}}
{{- $_ := set $present $key true -}}
{{- end -}}
{{- end -}}
{{- /* The provider the pod resolves, in env precedence order; "?" when a secret reference supplies it. */ -}}
{{- $provider := "" -}}
{{- if include "sim.nonEmptyEnv" (list $values.app.envDefaults "STORAGE_PROVIDER") -}}
{{- $provider = toString (index $values.app.envDefaults "STORAGE_PROVIDER") -}}
{{- end -}}
{{- if include "sim.nonEmptyEnv" (list $values.app.env "STORAGE_PROVIDER") -}}
{{- $provider = toString (index $values.app.env "STORAGE_PROVIDER") -}}
{{- end -}}
{{- if include "sim.remoteRefMapsApp" (dict "root" $root "key" "STORAGE_PROVIDER") -}}
{{- $provider = "?" -}}
{{- end -}}
{{- range $values.extraEnvVars | default list -}}
{{- if eq (toString .name) "STORAGE_PROVIDER" -}}
{{- if .valueFrom -}}
{{- $provider = "?" -}}
{{- else if and .value (ne (toString .value) "") -}}
{{- $provider = toString .value -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- $azureReady := and (hasKey $present "AZURE_STORAGE_CONTAINER_NAME") (or (hasKey $present "AZURE_CONNECTION_STRING") (and (hasKey $present "AZURE_ACCOUNT_NAME") (hasKey $present "AZURE_ACCOUNT_KEY"))) -}}
{{- $s3Ready := and (hasKey $present "AWS_REGION") (hasKey $present "S3_BUCKET_NAME") -}}
{{- $gcsReady := hasKey $present "GCS_BUCKET_NAME" -}}
{{- if or (eq (lower $provider) "local") (and (eq $provider "") (not (or $azureReady $s3Ready $gcsReady))) -}}
true
{{- end -}}
{{- end -}}
{{- end }}

{{/*
Local upload storage is per pod, so more than one app replica splits uploads between pods and loses
each pod's on restart. Refused on install and upgrade alike (helm template, which Argo CD renders
with, always reports an install), unless app.storage.allowLocalWithReplicas accepts it.
*/}}
{{- define "sim.validateStorage" -}}
{{- $allowLocal := and .Values.app.storage .Values.app.storage.allowLocalWithReplicas -}}
{{- if and (not $allowLocal) (or (gt (int .Values.app.replicaCount) 1) .Values.autoscaling.enabled) (include "sim.localStorageInUse" .) -}}
{{- fail "More than one app replica (app.replicaCount > 1 or autoscaling.enabled) with uploads stored on each pod's own filesystem: no object storage is configured. Fix it one of three ways: (1) configure object storage in app.env, e.g. STORAGE_PROVIDER=s3 with AWS_REGION + S3_BUCKET_NAME, STORAGE_PROVIDER=azure with AZURE_STORAGE_CONTAINER_NAME + AZURE_CONNECTION_STRING (or AZURE_ACCOUNT_NAME + AZURE_ACCOUNT_KEY), or STORAGE_PROVIDER=gcs with GCS_BUCKET_NAME; (2) mount a shared (ReadWriteMany) volume at /app/apps/sim/uploads via app.extraVolumes and app.extraVolumeMounts; or (3) set app.storage.allowLocalWithReplicas=true to accept that uploads stay on the pod that received them and are lost when it restarts." -}}
{{- end -}}
{{- end }}

{{/*
Volume claim template labels for a bundled database StatefulSet
(dict "root" $ "name" "<StatefulSet name>" "claim" "<claim name>" "selectorLabels" "<include result>").
Kubernetes rejects any change to volumeClaimTemplates, so these must never change across upgrades:
an existing StatefulSet's labels are reused verbatim (releases made before 1.20.0 carry the chart
version in them), and a new one gets only labels that never change.
*/}}
{{- define "sim.volumeClaimTemplateLabels" -}}
{{- $root := .root -}}
{{- $existing := lookup "apps/v1" "StatefulSet" $root.Release.Namespace .name -}}
{{- $labels := .selectorLabels | fromYaml -}}
{{- if $existing -}}
{{- range ($existing.spec | default dict).volumeClaimTemplates | default list -}}
{{- if eq (toString .metadata.name) $.claim -}}
{{- $labels = .metadata.labels | default dict -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- with $labels -}}
labels:
  {{- toYaml . | nindent 2 }}
{{- end -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the port the in-sandbox agent listens on
(SANDBOX_AGENT_PORT in @sim/sandbox-agent-protocol).
*/}}
{{- define "sim.sandbox.agentPort" -}}
49983
{{- end }}

{{/*
Kubernetes sandbox provider: the RuntimeClass sandbox pods run under. An explicit
runtimeClass.name wins over the preset's name; empty when neither is set (only
valid with allowUnisolated).
*/}}
{{- define "sim.sandbox.runtimeClassName" -}}
{{- $rc := .Values.sandbox.kubernetes.runtimeClass -}}
{{- $presetNames := dict "isolated-sandbox" "isolated-sandbox" "gvisor" "gvisor" "kata" "kata-vm-isolation" -}}
{{- default (get $presetNames (toString $rc.preset)) $rc.name -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the handler of a chart-created RuntimeClass.
*/}}
{{- define "sim.sandbox.runtimeClassHandler" -}}
{{- $rc := .Values.sandbox.kubernetes.runtimeClass -}}
{{- $presetHandlers := dict "gvisor" "runsc" -}}
{{- default (get $presetHandlers (toString $rc.preset)) $rc.handler -}}
{{- end }}

{{/*
Kubernetes sandbox provider: one sandbox image reference, or empty when neither
tag nor digest is set (the app then uses the image built for its release, from
the registry sim.sandbox.defaultImageRegistry names).
Usage: {{ include "sim.sandbox.image" (dict "root" . "kind" "function") }}
*/}}
{{- define "sim.sandbox.image" -}}
{{- $image := index .root.Values.sandbox.kubernetes.images .kind -}}
{{- if or $image.tag $image.digest -}}
{{- include "sim.image" (dict "imageRoot" $image "global" .root.Values.global "chartAppVersion" "") -}}
{{- end -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the registry the release's default sandbox images
are pulled from, or empty to keep the registry they were published to. Those
images are simstudioai/* repositories, which sim.image prefixes with
global.imageRegistry whether or not useRegistryForAllImages is set, so the
global registry is the one that applies.
*/}}
{{- define "sim.sandbox.defaultImageRegistry" -}}
{{- with .Values.global -}}
{{- .imageRegistry | default "" -}}
{{- end -}}
{{- end }}

{{/*
Kubernetes sandbox provider labels.
*/}}
{{- define "sim.sandbox.labels" -}}
{{ include "sim.labels" . }}
app.kubernetes.io/component: sandbox
{{- end }}

{{/*
Kubernetes sandbox provider: fail at render time on a configuration the app would
refuse or that would weaken isolation.
*/}}
{{- define "sim.sandbox.validate" -}}
{{- $sbx := .Values.sandbox.kubernetes -}}
{{- if $sbx.enabled -}}
{{- $ns := $sbx.namespace.name -}}
{{- if not $ns -}}
{{- fail "sandbox.kubernetes.namespace.name is required when sandbox.kubernetes.enabled=true" -}}
{{- end -}}
{{- if eq $ns .Release.Namespace -}}
{{- fail (printf "sandbox.kubernetes.namespace.name must differ from the release namespace %q: the sandbox namespace's Pod Security level, quota, and NetworkPolicies apply to every pod in it" .Release.Namespace) -}}
{{- end -}}
{{- $preset := toString $sbx.runtimeClass.preset -}}
{{- if and $preset (not (has $preset (list "isolated-sandbox" "gvisor" "kata" "custom"))) -}}
{{- fail (printf "sandbox.kubernetes.runtimeClass.preset %q is not one of isolated-sandbox, gvisor, kata, custom" $preset) -}}
{{- end -}}
{{- if and (eq $preset "custom") (not $sbx.runtimeClass.name) -}}
{{- fail "sandbox.kubernetes.runtimeClass.name is required when runtimeClass.preset=custom" -}}
{{- end -}}
{{- if and (not (include "sim.sandbox.runtimeClassName" .)) (not $sbx.allowUnisolated) -}}
{{- fail "sandbox.kubernetes.runtimeClass.preset is required: sandboxes run untrusted code as root and need a VM or gVisor runtime. Set it for your platform: isolated-sandbox (EKS Nitro Sandboxes), gvisor (GKE Sandbox, or self-managed gVisor with runtimeClass.create=true), or kata (AKS Pod Sandboxing); any other runtime takes preset=custom with runtimeClass.name. Set allowUnisolated=true only to accept running it on the shared node kernel. See https://docs.sim.ai/platform/self-hosting/sandboxes#kubernetes-no-third-party" -}}
{{- end -}}
{{- if $sbx.runtimeClass.create -}}
{{- if not (include "sim.sandbox.runtimeClassName" .) -}}
{{- fail "sandbox.kubernetes.runtimeClass.preset or runtimeClass.name is required when runtimeClass.create=true: the chart has no name for the RuntimeClass it would create" -}}
{{- end -}}
{{- if has $preset (list "isolated-sandbox" "kata") -}}
{{- fail (printf "sandbox.kubernetes.runtimeClass.create must be false for preset %q: the cloud provider manages that RuntimeClass" $preset) -}}
{{- end -}}
{{- if not (include "sim.sandbox.runtimeClassHandler" .) -}}
{{- fail "sandbox.kubernetes.runtimeClass.handler is required when runtimeClass.create=true" -}}
{{- end -}}
{{- end -}}
{{- $handler := include "sim.sandbox.runtimeClassHandler" . -}}
{{- if has $handler (list "runc" "crun") -}}
{{- fail (printf "sandbox.kubernetes.runtimeClass.handler %q shares the node kernel; the chart neither creates nor vouches for a runc or crun RuntimeClass" $handler) -}}
{{- end -}}
{{- if and (not $sbx.namespace.create) (not $sbx.admissionPolicy.enabled) -}}
{{- fail "sandbox.kubernetes.admissionPolicy.enabled=false with namespace.create=false leaves nothing the chart renders to refuse a privileged or host-mounting pod in the sandbox namespace. Keep admissionPolicy.enabled=true (Kubernetes 1.30+), or set namespace.create=true so the chart creates the namespace with Pod Security baseline enforced" -}}
{{- end -}}
{{- range $key, $_ := $sbx.namespace.labels -}}
{{- if hasPrefix "pod-security.kubernetes.io/" $key -}}
{{- fail (printf "sandbox.kubernetes.namespace.labels must not set %q: the chart sets the sandbox namespace's Pod Security labels" $key) -}}
{{- end -}}
{{- end -}}
{{- if $sbx.limitRange.enabled -}}
{{- /* The agent init container's limits (pod.ts agentInstallerContainer); the LimitRange max applies to it too. */ -}}
{{- range $field, $floor := dict "cpu" "100m" "memory" "128Mi" "ephemeralStorage" "32Mi" -}}
{{- $value := toString (index $sbx.resources $field) -}}
{{- if lt (float64 (include "sim.quantity" $value)) (float64 (include "sim.quantity" $floor)) -}}
{{- fail (printf "sandbox.kubernetes.resources.%s %q is below %s, the agent init container's limit: the sandbox LimitRange would refuse every sandbox pod" $field $value $floor) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if not (has (toString $sbx.egress.profile) (list "internet" "restricted")) -}}
{{- fail (printf "sandbox.kubernetes.egress.profile %q is not one of internet, restricted" (toString $sbx.egress.profile)) -}}
{{- end -}}
{{- if eq (include "sim.serviceAccountName" .) "default" -}}
{{- fail "sandbox.kubernetes.enabled=true binds pod-management RBAC to the app ServiceAccount, which resolves to \"default\". Set serviceAccount.create=true or serviceAccount.name to a dedicated ServiceAccount" -}}
{{- end -}}
{{- if and $sbx.prePull.enabled (not (include "sim.sandbox.image" (dict "root" . "kind" "function"))) -}}
{{- fail "sandbox.kubernetes.prePull.enabled=true needs sandbox.kubernetes.images.function.tag or .digest, so the DaemonSet holds the exact image the app runs" -}}
{{- end -}}
{{- if and $sbx.quota.enabled (gt (int $sbx.warmCapacity.sandboxes) (int $sbx.quota.pods)) -}}
{{- fail (printf "sandbox.kubernetes.warmCapacity.sandboxes (%d) is above quota.pods (%d): room for more sandboxes than the quota admits is never used" (int $sbx.warmCapacity.sandboxes) (int $sbx.quota.pods)) -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
A Kubernetes quantity in base units, for comparison. Takes the grammar
values.schema.json admits for sandbox resources: a decimal with an optional suffix.
*/}}
{{- define "sim.quantity" -}}
{{- $number := regexFind "^[0-9]+(\\.[0-9]+)?" . -}}
{{- $suffix := trimPrefix $number . -}}
{{- $multipliers := dict "" 1.0 "m" 0.001 "k" 1e3 "M" 1e6 "G" 1e9 "T" 1e12 "P" 1e15 "E" 1e18 "Ki" 1024.0 "Mi" 1048576.0 "Gi" 1073741824.0 "Ti" 1099511627776.0 "Pi" 1125899906842624.0 "Ei" 1152921504606846976.0 -}}
{{- if or (not $number) (not (hasKey $multipliers $suffix)) -}}
{{- fail (printf "%q is not a Kubernetes quantity" .) -}}
{{- end -}}
{{- mulf (float64 $number) (get $multipliers $suffix) -}}
{{- end }}

{{/*
Kubernetes sandbox provider: env entries for the app container.
*/}}
{{- define "sim.sandbox.appEnv" -}}
{{- $sbx := .Values.sandbox.kubernetes -}}
- name: SANDBOX_PROVIDER
  value: kubernetes
- name: SANDBOX_K8S_NAMESPACE
  value: {{ $sbx.namespace.name | quote }}
{{- with include "sim.sandbox.runtimeClassName" . }}
- name: SANDBOX_K8S_RUNTIME_CLASS
  value: {{ . | quote }}
{{- end }}
{{- /*
  The handler of a RuntimeClass the chart created, or the one the operator named
  for an existing class. validate already refused runc and crun, so the chart
  vouches for it; naming it even when the app's built-in list covers it keeps that
  list in one place (isolation.ts). The app still compares it with the class's
  real handler, so a wrong name only refuses sandboxes.
*/}}
{{- if or $sbx.runtimeClass.create $sbx.runtimeClass.handler }}
- name: SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS
  value: {{ include "sim.sandbox.runtimeClassHandler" . | quote }}
{{- end }}
{{- if $sbx.allowUnisolated }}
- name: SANDBOX_K8S_ALLOW_UNISOLATED
  value: "true"
{{- end }}
{{- with include "sim.sandbox.defaultImageRegistry" . }}
- name: SANDBOX_K8S_IMAGE_REGISTRY
  value: {{ . | quote }}
{{- end }}
{{- range $kind := list "agent" "function" "pi" "mothership" "doc" }}
{{- with include "sim.sandbox.image" (dict "root" $ "kind" $kind) }}
- name: SANDBOX_K8S_{{ upper $kind }}_IMAGE
  value: {{ . | quote }}
{{- end }}
{{- end }}
- name: SANDBOX_K8S_CPU
  value: {{ $sbx.resources.cpu | toString | quote }}
- name: SANDBOX_K8S_MEMORY
  value: {{ $sbx.resources.memory | toString | quote }}
- name: SANDBOX_K8S_EPHEMERAL_STORAGE
  value: {{ $sbx.resources.ephemeralStorage | toString | quote }}
{{- with $sbx.nodeSelector }}
- name: SANDBOX_K8S_NODE_SELECTOR
  value: {{ toJson . | quote }}
{{- end }}
{{- with $sbx.tolerations }}
- name: SANDBOX_K8S_TOLERATIONS
  value: {{ toJson . | quote }}
{{- end }}
{{- with $sbx.imagePullSecret }}
- name: SANDBOX_K8S_IMAGE_PULL_SECRET
  value: {{ . | quote }}
{{- end }}
{{- end }}

{{/*
Kubernetes sandbox provider: what one sandbox pod requests of a resource, as the
scheduler counts it: half the limit (halfQuantity in kubernetes/settings.ts), or
the agent init container's request when that is larger (pod.ts), since a pod
requests the larger of its init containers and the sum of its containers.
Usage: {{ include "sim.sandbox.podRequest" (dict "limit" "1" "unit" "cpu" "init" "10m") }}
*/}}
{{- define "sim.sandbox.podRequest" -}}
{{- $limit := float64 (include "sim.quantity" (toString .limit)) -}}
{{- $init := float64 (include "sim.quantity" .init) -}}
{{- if eq .unit "cpu" -}}
{{- $half := max 1 (int64 (ceil (divf (round (mulf $limit 1000) 0) 2))) -}}
{{- printf "%dm" (max $half (int64 (round (mulf $init 1000) 0))) -}}
{{- else -}}
{{- $half := max 1 (int64 (ceil (divf (round $limit 0) 2))) -}}
{{- printf "%d" (max $half (int64 (round $init 0))) -}}
{{- end -}}
{{- end }}
