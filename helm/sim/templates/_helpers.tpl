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
Common labels plus app.kubernetes.io/component.
Usage: {{ include "sim.componentLabels" (dict "ctx" . "component" "app") }}
*/}}
{{- define "sim.componentLabels" -}}
{{ include "sim.labels" .ctx }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Selector labels plus app.kubernetes.io/component.
Usage: {{ include "sim.componentSelectorLabels" (dict "ctx" . "component" "app") }}
*/}}
{{- define "sim.componentSelectorLabels" -}}
{{ include "sim.selectorLabels" .ctx }}
app.kubernetes.io/component: {{ .component }}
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
The Secret key holding a complete DATABASE_URL for the external database, as (dict "name" "key"),
or empty when the chart builds the URL itself: externalDatabase.existingSecret.urlKey, or under
External Secrets a mapped externalSecrets.remoteRefs.externalDatabase.url (synced as DATABASE_URL).
*/}}
{{- define "sim.databaseUrlSecretRef" -}}
{{- $ext := .Values.externalDatabase -}}
{{- if and (not .Values.postgresql.enabled) $ext.enabled -}}
{{- if and $ext.existingSecret.enabled $ext.existingSecret.urlKey -}}
{{- toYaml (dict "name" (include "sim.externalDbSecretName" .) "key" $ext.existingSecret.urlKey) -}}
{{- else if and (not $ext.existingSecret.enabled) .Values.externalSecrets.enabled .Values.externalSecrets.remoteRefs.externalDatabase.url -}}
{{- toYaml (dict "name" (include "sim.externalDbSecretName" .) "key" "DATABASE_URL") -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
The DATABASE_URL env entry for app, realtime and migrations containers: from the Secret key
sim.databaseUrlSecretRef names, else built from the database values with the password expanded
from the database Secret loaded through envFrom.
*/}}
{{- define "sim.databaseUrlEnv" -}}
- name: DATABASE_URL
{{- with include "sim.databaseUrlSecretRef" . | fromYaml }}
  valueFrom:
    secretKeyRef:
      name: {{ .name }}
      key: {{ .key }}
{{- else }}
  value: {{ include "sim.databaseUrl" . | quote }}
{{- end }}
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
{{- fail "postgresql.enabled and externalDatabase.enabled are both true; the chart uses the bundled database. Set externalDatabase.enabled=false to keep it, or migrate your data and set postgresql.enabled=false." }}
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
{{- if and .Values.externalDatabase.enabled .Values.externalDatabase.existingSecret.urlKey (not $useExistingExternalDbSecret) }}
{{- fail "externalDatabase.existingSecret.urlKey is set but externalDatabase.existingSecret.enabled is false, so the URL would not be used. Set externalDatabase.existingSecret.enabled=true and .name to the Secret holding it." }}
{{- end }}
{{- if and .Values.externalDatabase.enabled $useExistingExternalDbSecret $useExternalSecrets .Values.externalSecrets.remoteRefs.externalDatabase.url }}
{{- fail "externalSecrets.remoteRefs.externalDatabase.url and externalDatabase.existingSecret are both set, but the app reads the database URL from only one. Keep the URL in your existing Secret (externalDatabase.existingSecret.urlKey) or unset externalDatabase.existingSecret.enabled to have External Secrets sync it." }}
{{- end }}
{{- /* Under ESO the database password Secret exists only when its remoteRef is mapped. */ -}}
{{- if and $useExternalSecrets .Values.postgresql.enabled (not $useExistingPostgresSecret) (not .Values.externalSecrets.remoteRefs.postgresql.password) }}
{{- fail "externalSecrets.enabled=true with the bundled PostgreSQL, but externalSecrets.remoteRefs.postgresql.password is empty: nothing would create the PostgreSQL password Secret the pods read. Set externalSecrets.remoteRefs.postgresql.password to the password's path in your secret store, or use postgresql.auth.existingSecret." }}
{{- end }}
{{- if and $useExternalSecrets .Values.externalDatabase.enabled (not $useExistingExternalDbSecret) (not .Values.externalSecrets.remoteRefs.externalDatabase.password) (not .Values.externalSecrets.remoteRefs.externalDatabase.url) }}
{{- fail "externalSecrets.enabled=true with externalDatabase.enabled=true, but externalSecrets.remoteRefs.externalDatabase.password and .url are empty: nothing would create the external database Secret the pods read. Set externalSecrets.remoteRefs.externalDatabase.password to the password's path in your secret store (or .url to a complete connection URL), or use externalDatabase.existingSecret." }}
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
{{- if and .Values.app.enabled (not .Values.app.env.API_ENCRYPTION_KEY) }}
{{- fail "app.env.API_ENCRYPTION_KEY is required: without it Sim stores API keys in plain text. Generate one with: openssl rand -hex 32 (keys stored before it was set keep working)." }}
{{- end }}
{{- range $key := list "BETTER_AUTH_SECRET" "ENCRYPTION_KEY" "INTERNAL_API_SECRET" "CRON_SECRET" "API_ENCRYPTION_KEY" }}
{{- include "sim.rejectPlaceholderSecret" (list (printf "app.env.%s" $key) (index $.Values.app.env $key)) }}
{{- end }}
{{- if .Values.realtime.enabled }}
{{- include "sim.rejectPlaceholderSecret" (list "realtime.env.BETTER_AUTH_SECRET" .Values.realtime.env.BETTER_AUTH_SECRET) }}
{{- if lt (len (toString (.Values.app.env.INTERNAL_API_SECRET | default ""))) 32 }}
{{- fail "app.env.INTERNAL_API_SECRET must be at least 32 characters: the realtime server refuses to start with a shorter one. Generate one with: openssl rand -hex 32" }}
{{- end }}
{{- end }}
{{- /* The scheduler reads CRON_SECRET via secretKeyRef, so it would not start without it. */ -}}
{{- if and .Values.app.enabled .Values.cron.enabled (not .Values.app.env.CRON_SECRET) }}
{{- fail "app.env.CRON_SECRET is required when cron.enabled=true (the background job scheduler authenticates with this token). Generate one with: openssl rand -hex 32, or set cron.enabled=false." }}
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
"true" when the chart gives the app its COPILOT_API_KEY from the in-cluster Mothership's Secret.
It is an inline env entry, which would mask every other source, so it is skipped in existingSecret
mode (the pre-created Secret may hold the key), when app.env sets it, and, under ESO, when
externalSecrets.remoteRefs.app maps it. The address needs no such rule: configmap-app-copilot.yaml.
*/}}
{{- define "sim.app.copilotKeyWired" -}}
{{- $useExistingSecret := and .Values.app.secrets.existingSecret.enabled (not .Values.externalSecrets.enabled) -}}
{{- if and .Values.copilot.enabled (not $useExistingSecret) -}}
{{- $remoteRefs := default (dict) (default (dict) .Values.externalSecrets.remoteRefs).app -}}
{{- $mapped := and .Values.externalSecrets.enabled (index $remoteRefs "COPILOT_API_KEY") -}}
{{- if not (or (include "sim.nonEmptyEnv" (list .Values.app.env "COPILOT_API_KEY")) $mapped) -}}
true
{{- end -}}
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
{{- $required := list "BETTER_AUTH_SECRET" "ENCRYPTION_KEY" "INTERNAL_API_SECRET" "API_ENCRYPTION_KEY" -}}
{{- if .Values.cron.enabled -}}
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
Checksum of the app Secret's sources (the chart Secret and the ExternalSecret manifest), as a pod
annotation value, so a pod that reads the Secret only at start rolls when it changes.
*/}}
{{- define "sim.appSecretChecksum" -}}
{{- printf "%s%s" (include (print .Template.BasePath "/secrets-app.yaml") .) (include (print .Template.BasePath "/external-secret-app.yaml") .) | sha256sum -}}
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
{{- .Values.app.env.OLLAMA_URL }}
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
The pre-created Secret holding the bundled Mothership PostgreSQL's POSTGRES_PASSWORD, or empty when
the chart creates that Secret from copilot.postgresql.auth.password.
*/}}
{{- define "sim.copilot.postgresqlExistingSecret" -}}
{{- $existing := .Values.copilot.postgresql.auth.existingSecret | default dict -}}
{{- if $existing.enabled -}}
{{- required "copilot.postgresql.auth.existingSecret.enabled=true but copilot.postgresql.auth.existingSecret.name is empty. Set it to the name of your pre-created Secret holding POSTGRES_PASSWORD." $existing.name -}}
{{- end -}}
{{- end }}

{{/*
The bundled Mothership PostgreSQL's connection URL, with the given password text
(dict "root" $ "password" "<already URL-safe password>").
*/}}
{{- define "sim.copilot.postgresqlUrl" -}}
{{- $pg := .root.Values.copilot.postgresql -}}
{{- printf "postgresql://%s:%s@%s-copilot-postgresql:%v/%s" $pg.auth.username .password (include "sim.fullname" .root) $pg.service.port $pg.auth.database -}}
{{- end }}

{{/*
Copilot database secret name
*/}}
{{- define "sim.copilot.databaseSecretName" -}}
{{- if .Values.copilot.postgresql.enabled -}}
{{- include "sim.copilot.postgresqlExistingSecret" . | default (printf "%s-copilot-postgresql-secret" (include "sim.fullname" .)) -}}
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
The Mothership reads DATABASE_URL, and its database Secret is loaded whole through envFrom, so a
copilot.database.secretKey other than DATABASE_URL needs this explicit mapping. The bundled
PostgreSQL's chart-created Secret holds DATABASE_URL; with a pre-created one holding only
POSTGRES_PASSWORD, the URL is built here from that password, expanded from envFrom.
*/}}
{{- define "sim.copilot.databaseUrlEnv" -}}
{{- $key := include "sim.copilot.databaseSecretKey" . -}}
{{- $pg := .Values.copilot.postgresql -}}
{{- if and $pg.enabled (include "sim.copilot.postgresqlExistingSecret" .) }}
- name: DATABASE_URL
  value: {{ include "sim.copilot.postgresqlUrl" (dict "root" . "password" "$(POSTGRES_PASSWORD)") | quote }}
{{- else if and (not $pg.enabled) (ne $key "DATABASE_URL") }}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "sim.copilot.databaseSecretName" . }}
      key: {{ $key }}
{{- end }}
{{- end }}

{{/*
Validate Copilot configuration
*/}}
{{- define "sim.copilot.validate" -}}
{{- if .Values.copilot.enabled -}}
  {{- if not (include "sim.imagePinned" .Values.copilot.server.image) -}}
    {{- fail "copilot.server.image.tag (or copilot.server.image.digest) is required when copilot.enabled=true: the copilot (Mothership) image is versioned separately from this chart, so pin the release's vX.Y.Z tag or its digest from the Mothership release notes. The image is a private Docker Hub repository: create a docker-registry Secret for docker.io with username simstudioai and the Sim-issued registry token, and list it in copilot.server.imagePullSecrets." -}}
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
    {{- /* configmap-copilot.yaml defaults SIM_ENDPOINT while the chart runs the app, and REDIS_URL while it runs Redis; secrets-copilot.yaml falls back to the app's INTERNAL_API_SECRET. */ -}}
    {{- $required := list "LICENSE_KEY" "COPILOT_INBOUND_API_KEY" -}}
    {{- if or $useExternalSecrets (not (include "sim.nonEmptyEnv" (list .Values.app.env "INTERNAL_API_SECRET"))) -}}
      {{- $required = prepend $required "INTERNAL_API_SECRET" -}}
    {{- end -}}
    {{- if not .Values.app.enabled -}}
      {{- $required = append $required "SIM_ENDPOINT" -}}
    {{- end -}}
    {{- if not (include "sim.chartManagesRedis" .) -}}
      {{- $required = append $required "REDIS_URL" -}}
    {{- end -}}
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
    {{- if not (include "sim.copilot.postgresqlExistingSecret" .) -}}
    {{- if or (not .Values.copilot.postgresql.auth.password) (eq .Values.copilot.postgresql.auth.password "") -}}
      {{- fail "copilot.postgresql.auth.password is required when copilot.postgresql.enabled=true (or set copilot.postgresql.auth.existingSecret)" -}}
    {{- end -}}
    {{- include "sim.rejectPlaceholderSecret" (list "copilot.postgresql.auth.password" .Values.copilot.postgresql.auth.password) -}}
    {{- end -}}
  {{- else -}}
    {{- if and (or (not .Values.copilot.database.existingSecretName) (eq .Values.copilot.database.existingSecretName "")) (or (not .Values.copilot.database.url) (eq .Values.copilot.database.url "")) -}}
      {{- fail "Provide copilot.database.existingSecretName or copilot.database.url when copilot.postgresql.enabled=false" -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- end }}

{{/*
Inline env entries a container (dict "root" $ "component" "app"|"realtime") applies over its
Secret, in precedence order (a later entry for the same name wins): envDefaults (see
sim.envDefaultsEntries); in existingSecret mode, app.env (overlaid on realtime by non-empty
realtime.env), since no chart Secret carries it; then extraEnvVars. The derived
NEXT_PUBLIC_SOCKET_URL (app only) and BETTER_AUTH_URL are emitted only when nothing else sets them;
BETTER_AUTH_URL comes last, so its $(NEXT_PUBLIC_APP_URL) expands whichever entry defines that.
The migrations init container reads the app's entries so both resolve a key alike.
*/}}
{{- define "sim.envOverrides" -}}
{{- $root := .root -}}
{{- $values := $root.Values -}}
{{- include "sim.envDefaultsEntries" (dict "root" $root "component" .component) }}
{{- if and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled) }}
{{- $chartComputed := list "DATABASE_URL" "SOCKET_SERVER_URL" "OLLAMA_URL" "PII_URL" }}
{{- /* Overlay by hand: sprig merge keeps the first source and treats "" as a value. */}}
{{- $effective := deepCopy ($values.app.env | default dict) }}
{{- if eq .component "realtime" }}
{{- range $key, $value := $values.realtime.env | default dict }}
{{- if and (ne (toString $value) "") (ne (toString $value) "<nil>") }}
{{- $_ := set $effective $key $value }}
{{- end }}
{{- end }}
{{- end }}
{{- range $key, $value := $effective }}
{{- if and (ne (toString $value) "") (ne (toString $value) "<nil>") (not (has $key $chartComputed)) }}
- name: {{ $key }}
  value: {{ $value | quote }}
{{- end }}
{{- end }}
{{- end }}
{{- if eq .component "app" }}
{{- include "sim.socketUrlEntry" $root }}
{{- end }}
{{- with $values.extraEnvVars }}
{{ toYaml . }}
{{- end }}
{{- include "sim.betterAuthUrlEntry" (dict "root" $root "component" .component) }}
{{- end }}

{{/*
The app.env / realtime.env maps that reach a component's pod (dict "root" $ "component"
"app"|"realtime"), as a YAML list, lowest precedence first. The chart-managed Secret, which both
pods read, holds both maps with non-empty app.env winning; in existingSecret mode only realtime
inlines realtime.env, over app.env.
*/}}
{{- define "sim.secretEnvs" -}}
{{- $values := .root.Values -}}
{{- $appEnv := $values.app.env | default dict -}}
{{- $realtimeEnv := $values.realtime.env | default dict -}}
{{- if not (and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled)) -}}
{{- toYaml (list $realtimeEnv $appEnv) -}}
{{- else if eq .component "realtime" -}}
{{- toYaml (list $appEnv $realtimeEnv) -}}
{{- else -}}
{{- toYaml (list $appEnv) -}}
{{- end -}}
{{- end }}

{{/*
The value a key resolves to on a component's pod (dict "root" $ "key" "<KEY>" "component"
"app"|"realtime"), in Kubernetes precedence: envDefaults (inlined except in existingSecret mode),
then app.env and realtime.env (see sim.secretEnvs), then externalSecrets.remoteRefs.app, then
extraEnvVars (the last entry wins). "" when unset; "?" when only a secret reference supplies it, so
the chart cannot read it. A pre-created app Secret is unreadable and not considered.
*/}}
{{- define "sim.envValue" -}}
{{- $values := .root.Values -}}
{{- $key := .key -}}
{{- $value := "" -}}
{{- if not (and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled)) -}}
{{- $defaults := include "sim.envDefaults" . | fromYaml -}}
{{- if include "sim.nonEmptyEnv" (list $defaults $key) -}}
{{- $value = toString (index $defaults $key) -}}
{{- end -}}
{{- end -}}
{{- $envs := include "sim.secretEnvs" . | fromYamlArray -}}
{{- range $env := $envs -}}
{{- if include "sim.nonEmptyEnv" (list $env $key) -}}
{{- $value = toString (index $env $key) -}}
{{- end -}}
{{- end -}}
{{- if and $values.externalSecrets.enabled (index (default (dict) (default (dict) $values.externalSecrets.remoteRefs).app) $key) -}}
{{- $value = "?" -}}
{{- end -}}
{{- range $values.extraEnvVars | default list -}}
{{- if eq (toString .name) $key -}}
{{- $value = ternary "?" (toString (.value | default "")) (not (empty .valueFrom)) -}}
{{- end -}}
{{- end -}}
{{- $value -}}
{{- end }}

{{/*
A component's envDefaults (dict "root" $ "component" "app"|"realtime") as YAML, with the public URL
filled in. Realtime takes the app's NEXT_PUBLIC_APP_URL default unless realtime.envDefaults sets its
own. While the public ingress is enabled, a NEXT_PUBLIC_APP_URL default that is empty or localhost
becomes the URL derived from it (sim.ingressAppUrl).
*/}}
{{- define "sim.envDefaults" -}}
{{- $values := .root.Values -}}
{{- $defaults := deepCopy ((index $values .component).envDefaults | default dict) -}}
{{- $appUrl := index ($values.app.envDefaults | default dict) "NEXT_PUBLIC_APP_URL" -}}
{{- if and $appUrl (not (hasKey $defaults "NEXT_PUBLIC_APP_URL")) -}}
{{- $_ := set $defaults "NEXT_PUBLIC_APP_URL" $appUrl -}}
{{- end -}}
{{- $derived := include "sim.ingressAppUrl" .root -}}
{{- $url := toString (index $defaults "NEXT_PUBLIC_APP_URL" | default "") -}}
{{- if and $derived (or (eq $url "") (hasPrefix "http://localhost" $url)) -}}
{{- $_ := set $defaults "NEXT_PUBLIC_APP_URL" $derived -}}
{{- end -}}
{{- toYaml $defaults -}}
{{- end }}

{{/*
The public URL the ingress serves the app at, https with ingress.tls.enabled and http otherwise,
or empty when the ingress is off or serves localhost. With TLS terminated in front of the ingress
the scheme is wrong, so such installs set NEXT_PUBLIC_APP_URL themselves.
*/}}
{{- define "sim.ingressAppUrl" -}}
{{- $ingress := .Values.ingress -}}
{{- if and $ingress.enabled $ingress.app.host (ne (toString $ingress.app.host) "localhost") -}}
{{- printf "%s://%s" (ternary "https" "http" (dig "tls" "enabled" false $ingress)) $ingress.app.host -}}
{{- end -}}
{{- end }}

{{/*
Inline env entries for a component's envDefaults (dict "root" $ "component" "app"|"realtime").
Kubernetes `env` beats `envFrom`, so a default is skipped where it would mask a value the operator
supplies through the Secret: app.env or realtime.env sets the key (see sim.secretEnvs), or External
Secrets maps it in remoteRefs.app. One that extraEnvVars names is skipped too, so no name is listed
twice. None are inlined in existingSecret mode: the pre-created Secret
is the source of truth there, and app.env (inlined in that mode) carries overrides.
*/}}
{{- define "sim.envDefaultsEntries" -}}
{{- $values := .root.Values -}}
{{- if not (and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled)) -}}
{{- $remoteRefs := dict -}}
{{- if $values.externalSecrets.enabled -}}
{{- $remoteRefs = default (dict) (default (dict) $values.externalSecrets.remoteRefs).app -}}
{{- end -}}
{{- $maskingEnvs := include "sim.secretEnvs" . | fromYamlArray -}}
{{- range $key, $value := include "sim.envDefaults" . | fromYaml -}}
{{- $masked := index $remoteRefs $key -}}
{{- range $env := $maskingEnvs -}}
{{- if include "sim.nonEmptyEnv" (list $env $key) -}}
{{- $masked = true -}}
{{- end -}}
{{- end -}}
{{- range $values.extraEnvVars | default list -}}
{{- if eq (toString .name) $key -}}
{{- $masked = true -}}
{{- end -}}
{{- end -}}
{{- if and (not $masked) (ne (toString $value) "") (ne (toString $value) "<nil>") }}
- name: {{ $key }}
  value: {{ $value | quote }}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
BETTER_AUTH_URL for a component (dict "root" $ "component" "app"|"realtime") when the operator set
it nowhere the chart can see. Current images ignore it; a realtime image older than the chart
(an image.tag pin) refuses to start without it. It follows NEXT_PUBLIC_APP_URL through dependent
env expansion, which resolves against envFrom and every earlier env entry, so it is emitted last.
Never in existingSecret mode, where the pre-created Secret may hold it and an inline entry would
mask it.
*/}}
{{- define "sim.betterAuthUrlEntry" -}}
{{- $values := .root.Values -}}
{{- $useExistingSecret := and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled) -}}
{{- $explicit := include "sim.envValue" (dict "root" .root "key" "BETTER_AUTH_URL" "component" .component) -}}
{{- if not (or $useExistingSecret $explicit) }}
- name: BETTER_AUTH_URL
  value: "$(NEXT_PUBLIC_APP_URL)"
{{- end -}}
{{- end }}

{{/*
The host an ingress serves realtime on: realtime.host, or the app host when it is empty or
sim-ws.local, the old default placeholder, which no browser connects to. Takes the ingress values
(.Values.ingress or .Values.ingressInternal).
*/}}
{{- define "sim.ingressRealtimeHost" -}}
{{- if or (not .realtime.host) (eq (toString .realtime.host) "sim-ws.local") -}}
{{- .app.host -}}
{{- else -}}
{{- .realtime.host -}}
{{- end -}}
{{- end }}

{{/*
The realtime ingress paths, as a YAML list. Under sim-ws.local, the old default placeholder, the old
default paths ([/ Prefix]) become /socket.io, since that host resolves to the app host. Takes the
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
{{- fail (printf "%s.realtime.paths has \"/\" on the app host %q, which would send every app request to realtime. Use /socket.io (the default) or a separate %s.realtime.host." (index $ 1) (toString $ingress.app.host) (index $ 1)) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
Fail when the public ingress serves a real host but the component (dict "root" $ "component"
"app"|"realtime") is given a localhost public URL, which breaks sign-in and live editing. A default
URL is derived from the ingress (sim.envDefaults), so only one set explicitly fails. A URL the chart
cannot read (existingSecret mode, secret references) is trusted.
*/}}
{{- define "sim.validatePublicUrl" -}}
{{- $ingress := .root.Values.ingress -}}
{{- $url := include "sim.envValue" (dict "root" .root "key" "NEXT_PUBLIC_APP_URL" "component" .component) -}}
{{- if and $ingress.enabled (ne (toString $ingress.app.host) "localhost") (hasPrefix "http://localhost" $url) -}}
{{- fail (printf "ingress serves %s, but NEXT_PUBLIC_APP_URL on the %s pod is %s. Set app.env.NEXT_PUBLIC_APP_URL to the address people open, such as https://%s, or remove it to derive it from the ingress." $ingress.app.host .component $url $ingress.app.host) -}}
{{- end -}}
{{- end }}

{{/*
NEXT_PUBLIC_SOCKET_URL for the app when the public ingress serves realtime on its own host and the
operator set the URL nowhere the chart can see. Browsers otherwise connect to the page's origin,
which that ingress does not route to realtime. The scheme is https when ingress.tls.enabled or the
NEXT_PUBLIC_APP_URL the pod resolves (sim.envValue) is https. A URL only a secret reference
supplies is unreadable, so it falls back to ingress.tls.enabled; with TLS
terminated in front of the ingress, set NEXT_PUBLIC_SOCKET_URL. Never in existingSecret mode (the
pre-created Secret may hold it).
*/}}
{{- define "sim.socketUrlEntry" -}}
{{- $values := .Values -}}
{{- $useExistingSecret := and $values.app.secrets.existingSecret.enabled (not $values.externalSecrets.enabled) -}}
{{- if and $values.ingress.enabled $values.realtime.enabled (not $useExistingSecret) -}}
{{- $realtimeHost := include "sim.ingressRealtimeHost" $values.ingress -}}
{{- $explicit := include "sim.envValue" (dict "root" . "key" "NEXT_PUBLIC_SOCKET_URL" "component" "app") -}}
{{- /* https when the ingress terminates TLS, or when the public app URL says a load balancer in front does. */ -}}
{{- $appUrl := include "sim.envValue" (dict "root" . "key" "NEXT_PUBLIC_APP_URL" "component" "app") -}}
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
The store the app puts uploads in, from the settings the chart can see (sim.envValue):
STORAGE_PROVIDER, else the first one with the keys the app needs to select it (packages/deployment-config
STORAGE_CAPABILITY: azure = AZURE_STORAGE_CONTAINER_NAME + AZURE_CONNECTION_STRING or
AZURE_ACCOUNT_NAME + AZURE_ACCOUNT_KEY, s3 = AWS_REGION + S3_BUCKET_NAME, gcs = GCS_BUCKET_NAME),
else "local". Empty when the app is off or a pre-created app Secret, which cannot be read, may set it.
*/}}
{{- define "sim.storageProvider" -}}
{{- $root := . -}}
{{- $useExistingSecret := and .Values.app.secrets.existingSecret.enabled (not .Values.externalSecrets.enabled) -}}
{{- if and .Values.app.enabled (not $useExistingSecret) -}}
{{- $set := dict -}}
{{- range $key := list "STORAGE_PROVIDER" "AWS_REGION" "S3_BUCKET_NAME" "AZURE_STORAGE_CONTAINER_NAME" "AZURE_CONNECTION_STRING" "AZURE_ACCOUNT_NAME" "AZURE_ACCOUNT_KEY" "GCS_BUCKET_NAME" -}}
{{- $_ := set $set $key (include "sim.envValue" (dict "root" $root "key" $key "component" "app")) -}}
{{- end -}}
{{- if $set.STORAGE_PROVIDER -}}
{{- lower $set.STORAGE_PROVIDER -}}
{{- else if and $set.AZURE_STORAGE_CONTAINER_NAME (or $set.AZURE_CONNECTION_STRING (and $set.AZURE_ACCOUNT_NAME $set.AZURE_ACCOUNT_KEY)) -}}
azure
{{- else if and $set.AWS_REGION $set.S3_BUCKET_NAME -}}
s3
{{- else if $set.GCS_BUCKET_NAME -}}
gcs
{{- else -}}
local
{{- end -}}
{{- end -}}
{{- end }}

{{/*
"true" when uploads stay on the app container's filesystem (sim.storageProvider), unless a volume
mounted at the uploads directory keeps the files.
*/}}
{{- define "sim.localStorageInUse" -}}
{{- $uploadsMounted := false -}}
{{- range concat (.Values.extraVolumeMounts | default list) (.Values.app.extraVolumeMounts | default list) -}}
{{- if eq (trimSuffix "/" (toString .mountPath)) "/app/apps/sim/uploads" -}}
{{- $uploadsMounted = true -}}
{{- end -}}
{{- end -}}
{{- if and (eq (include "sim.storageProvider" .) "local") (not $uploadsMounted) -}}
true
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
{{- fail "More than one app replica (app.replicaCount > 1 or autoscaling.enabled) needs object storage: uploads on each pod's filesystem are not shared and are lost on restart. Configure S3, Azure Blob, or GCS in app.env (see STORAGE_PROVIDER in values.yaml), mount a ReadWriteMany volume at /app/apps/sim/uploads, or set app.storage.allowLocalWithReplicas=true." -}}
{{- end -}}
{{- end }}

{{/*
Fail when uploads go to S3 without S3_EXECUTION_FILES_BUCKET_NAME: the app then uses a bucket named
sim-execution-files, which on AWS belongs to another account.
*/}}
{{- define "sim.validateS3Buckets" -}}
{{- if and (eq (include "sim.storageProvider" .) "s3") (not (include "sim.envValue" (dict "root" . "key" "S3_EXECUTION_FILES_BUCKET_NAME" "component" "app"))) -}}
{{- fail "S3 storage needs a second bucket for workflow execution files. Set app.env.S3_EXECUTION_FILES_BUCKET_NAME to a bucket you own (under External Secrets, app.envDefaults.S3_EXECUTION_FILES_BUCKET_NAME)." -}}
{{- end -}}
{{- end }}

{{/*
Volume claim template labels for a bundled database StatefulSet
(dict "root" $ "name" "<StatefulSet name>" "claim" "<claim name>" "selectorLabels" "<include result>").
Kubernetes rejects any change to volumeClaimTemplates, so these must never change across upgrades:
an existing StatefulSet's labels are reused verbatim, and a new one gets only labels that never
change.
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
Kubernetes sandbox provider: the port the network gate probes between the app and
sandbox pods (SANDBOX_NETWORK_GATE_PORT in @sim/sandbox-agent-protocol). Only the
app's own policy names it: the sandbox policy must keep refusing it both ways.
*/}}
{{- define "sim.sandbox.networkGatePort" -}}
19984
{{- end }}

{{/*
Kubernetes sandbox provider: the network gate mode. YAML reads an unquoted `off` as
false, so both spell it; null, as `--reuse-values` from an older chart leaves it, is the default.
*/}}
{{- define "sim.sandbox.networkGate" -}}
{{- $mode := .Values.sandbox.kubernetes.networkGate -}}
{{- if kindIs "invalid" $mode }}enforce{{ else if eq (toString $mode) "false" }}off{{ else }}{{ $mode }}{{ end -}}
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
Kubernetes sandbox provider: node selection for the pre-pull DaemonSet. A RuntimeClass's
scheduling is merged into each pod at admission, after the DaemonSet controller has already
placed one pod per node it selects, so a pod on a node the class excludes stays Pending (and
blocks helm --wait). The DaemonSet therefore selects the class's nodes itself: a chart-created
class's runtimeClass.scheduling, or the label the platform's class selects (AKS documents
kubernetes.azure.com/kata-vm-isolation, GKE Sandbox labels and taints its nodes
sandbox.gke.io/runtime=gvisor, and EKS Auto Mode labels Nitro Sandbox nodes
eks.amazonaws.com/nitro-sandbox). sandbox.kubernetes.nodeSelector adds keys, but may not give a
shared key another value, since Kubernetes rejects a pod whose nodeSelector conflicts with its
RuntimeClass's; its tolerations are added. A custom class the chart does not create, or a preset
whose class name is overridden, has no known selector, so nodeSelector is required.
*/}}
{{- define "sim.sandbox.prePullScheduling" -}}
{{- $sbx := .Values.sandbox.kubernetes -}}
{{- $rc := $sbx.runtimeClass -}}
{{- $preset := toString $rc.preset -}}
{{- $selector := dict -}}
{{- $tolerations := list -}}
{{- $presetNames := dict "isolated-sandbox" "isolated-sandbox" "gvisor" "gvisor" "kata" "kata-vm-isolation" -}}
{{- $knownPreset := and (hasKey $presetNames $preset) (or (not $rc.name) (eq (toString $rc.name) (get $presetNames $preset))) -}}
{{- if $rc.create -}}
{{- $scheduling := default (dict) $rc.scheduling -}}
{{- $selector = deepCopy (default (dict) $scheduling.nodeSelector) -}}
{{- $tolerations = default (list) $scheduling.tolerations -}}
{{- else if and $knownPreset (eq $preset "isolated-sandbox") -}}
{{- $selector = dict "eks.amazonaws.com/nitro-sandbox" "true" -}}
{{- else if and $knownPreset (eq $preset "gvisor") -}}
{{- $selector = dict "sandbox.gke.io/runtime" "gvisor" -}}
{{- $tolerations = list (dict "key" "sandbox.gke.io/runtime" "operator" "Equal" "value" "gvisor" "effect" "NoSchedule") -}}
{{- else if and $knownPreset (eq $preset "kata") -}}
{{- $selector = dict "kubernetes.azure.com/kata-vm-isolation" "true" -}}
{{- else if and (include "sim.sandbox.runtimeClassName" .) (not $sbx.nodeSelector) -}}
{{- fail "sandbox.kubernetes.prePull needs sandbox.kubernetes.nodeSelector with a RuntimeClass the chart neither creates nor knows: set it to the nodes the RuntimeClass schedules onto (kubectl get runtimeclass <name> -o jsonpath='{.scheduling}'), or the pre-pull pods on other nodes stay Pending" -}}
{{- end -}}
{{- range $key, $value := default (dict) $sbx.nodeSelector -}}
{{- if and (hasKey $selector $key) (ne (toString (get $selector $key)) (toString $value)) -}}
{{- fail (printf "sandbox.kubernetes.nodeSelector sets %s=%s, but the sandbox RuntimeClass schedules onto %s=%s: Kubernetes rejects a pod whose nodeSelector conflicts with its RuntimeClass's. Drop the key or use the RuntimeClass's value." $key (toString $value) $key (toString (get $selector $key))) -}}
{{- end -}}
{{- $_ := set $selector $key $value -}}
{{- end -}}
{{- $tolerations = concat $tolerations (default (list) $sbx.tolerations) -}}
{{- with $selector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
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
{{- /* The LimitRange max applies to the agent init container too. */ -}}
{{- range $field := list "cpu" "memory" "ephemeralStorage" -}}
{{- $floor := include "sim.sandbox.agentInitLimit" $field -}}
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
{{- $appImage := .Values.app.image -}}
{{- if or $appImage.digest (and $appImage.tag (ne (toString $appImage.tag) (toString .Chart.AppVersion))) -}}
{{- fail (printf "sandbox.kubernetes.prePull needs images.function.tag or .digest when app.image.tag or .digest is overridden: the bundled function image is the one appVersion %s runs." (toString .Chart.AppVersion)) -}}
{{- end -}}
{{- if not (include "sim.sandbox.bundledFunctionImage" .) -}}
{{- fail "sandbox.kubernetes.prePull needs images.function.tag or .digest: a chart from a git checkout carries no default function image." -}}
{{- end -}}
{{- end -}}
{{- /* "?" is a secret reference the chart cannot read, so it does not fail. */ -}}
{{- $trigger := include "sim.envValue" (dict "root" . "key" "TRIGGER_DEV_ENABLED" "component" "app") -}}
{{- if has (lower $trigger) (list "true" "1") -}}
{{- fail "sandbox.kubernetes.enabled=true with TRIGGER_DEV_ENABLED set: executions would run on Trigger.dev workers, which cannot reach sandbox pods in this cluster, and the app reports the Kubernetes provider misconfigured. Unset TRIGGER_DEV_ENABLED in app.env, app.envDefaults, and extraEnvVars so executions run on the database-backed job queue" -}}
{{- end -}}
{{- if $sbx.quota.enabled -}}
{{- range $field := list "cpu" "memory" "ephemeralStorage" -}}
{{- $explicit := toString (index $sbx.quota $field | default "") -}}
{{- if $explicit -}}
{{- $needed := include "sim.sandbox.quotaFloor" (dict "root" $ "field" $field) -}}
{{- if lt (float64 (include "sim.quantity" $explicit)) (float64 (include "sim.quantity" $needed)) -}}
{{- fail (printf "sandbox.kubernetes.quota.%s %q is below %s, what quota.pods (%d) sandboxes need (resources.%s plus RuntimeClass overhead). Raise it, or leave it empty to derive it." $field $explicit $needed (int $sbx.quota.pods) $field) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if and $sbx.quota.enabled (gt (int $sbx.warmCapacity.sandboxes) (int $sbx.quota.pods)) -}}
{{- fail (printf "sandbox.kubernetes.warmCapacity.sandboxes (%d) is above quota.pods (%d): room for more sandboxes than the quota admits is never used" (int $sbx.warmCapacity.sandboxes) (int $sbx.quota.pods)) -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the overhead one sandbox pod carries for a resource,
as a quantity ("0" when none): overhead.podFixed of a RuntimeClass the chart
creates. The overhead of one the platform provides is unknown here, so explicit
quotas cover it. ResourceQuota counts a pod's overhead on top of its containers.
Usage: {{ include "sim.sandbox.podOverhead" (dict "root" . "field" "memory") }}
*/}}
{{- define "sim.sandbox.podOverhead" -}}
{{- $sbx := .root.Values.sandbox.kubernetes -}}
{{- $podFixedKeys := dict "cpu" "cpu" "memory" "memory" "ephemeralStorage" "ephemeral-storage" -}}
{{- $value := "" -}}
{{- if $sbx.runtimeClass.create -}}
{{- $podFixed := (($sbx.runtimeClass.overhead | default dict).podFixed) | default dict -}}
{{- $value = index $podFixed (get $podFixedKeys .field) | default "" -}}
{{- end -}}
{{- toString (default "0" $value) -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the agent init container's limit for a resource
(agentInstallerContainer in kubernetes/pod.ts), as a quantity.
Usage: {{ include "sim.sandbox.agentInitLimit" "memory" }}
*/}}
{{- define "sim.sandbox.agentInitLimit" -}}
{{- get (dict "cpu" "100m" "memory" "320Mi" "ephemeralStorage" "32Mi") . -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the least quota for a resource that admits
quota.pods sandboxes, as a quantity: pods x (pod limit + pod overhead). The
quota caps limits (limits.*), and a pod's limit is the larger of its one
sandbox container's (resources.<field>) and its agent init container's.
CPU renders in whole cores or millicores, memory and storage in Gi, Mi, or bytes.
Usage: {{ include "sim.sandbox.quotaFloor" (dict "root" . "field" "memory") }}
*/}}
{{- define "sim.sandbox.quotaFloor" -}}
{{- $sbx := .root.Values.sandbox.kubernetes -}}
{{- $podLimit := float64 (include "sim.quantity" (toString (index $sbx.resources .field))) -}}
{{- $initLimit := float64 (include "sim.quantity" (include "sim.sandbox.agentInitLimit" .field)) -}}
{{- if lt $podLimit $initLimit -}}{{- $podLimit = $initLimit -}}{{- end -}}
{{- $perPod := addf $podLimit (include "sim.quantity" (include "sim.sandbox.podOverhead" .)) -}}
{{- if eq .field "cpu" -}}
{{- /* Rounded up per pod, as Kubernetes rounds a sub-millicore or fractional-byte quantity; the small tolerance keeps float error from bumping an exact value. */ -}}
{{- $millis := mul (int64 $sbx.quota.pods) (int64 (ceil (subf (mulf $perPod 1000) 0.000001))) -}}
{{- if eq (mod $millis 1000) 0 -}}{{ div $millis 1000 }}{{- else -}}{{ $millis }}m{{- end -}}
{{- else -}}
{{- $bytes := mul (int64 $sbx.quota.pods) (int64 (ceil (subf $perPod 0.001))) -}}
{{- if eq (mod $bytes 1073741824) 0 -}}{{ div $bytes 1073741824 }}Gi
{{- else if eq (mod $bytes 1048576) 0 -}}{{ div $bytes 1048576 }}Mi
{{- else -}}{{ $bytes }}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the ResourceQuota hard limit for a resource: the
explicit quota.<field>, or the derived sim.sandbox.quotaFloor when it is empty.
*/}}
{{- define "sim.sandbox.quota" -}}
{{- $explicit := toString (index .root.Values.sandbox.kubernetes.quota .field | default "") -}}
{{- if $explicit -}}{{ $explicit }}{{- else -}}{{ include "sim.sandbox.quotaFloor" . }}{{- end -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the function image the app of this chart's
appVersion runs by default, moved onto global.imageRegistry the way the app
moves it (publishedImage in kubernetes/settings.ts); empty when the chart
carries no files/sandbox-images.json. The publish jobs write that file from
the release's images.generated.json (scripts/write-chart-sandbox-images.ts); a
git checkout has none.
*/}}
{{- define "sim.sandbox.bundledFunctionImage" -}}
{{- $raw := .Files.Get "files/sandbox-images.json" -}}
{{- if $raw -}}
{{- $published := toString (get ($raw | fromJson) "function") -}}
{{- $registry := trimSuffix "/" (include "sim.sandbox.defaultImageRegistry" .) -}}
{{- if and $published $registry -}}
{{- printf "%s/%s" $registry (regexReplaceAll "^[^/]+/" $published "") -}}
{{- else -}}
{{- $published -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
Kubernetes sandbox provider: the function image the pre-pull DaemonSet holds:
an explicit images.function tag or digest, or else sim.sandbox.bundledFunctionImage.
Only the explicit one is exported to the app as SANDBOX_K8S_FUNCTION_IMAGE.
*/}}
{{- define "sim.sandbox.prePullImage" -}}
{{- $explicit := include "sim.sandbox.image" (dict "root" . "kind" "function") -}}
{{- if $explicit -}}
{{- $explicit -}}
{{- else -}}
{{- include "sim.sandbox.bundledFunctionImage" . -}}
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
- name: SANDBOX_K8S_NETWORK_GATE
  value: {{ include "sim.sandbox.networkGate" . | quote }}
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

{{/*
The `from` of the ingress-controller rules, or nothing for any source. Kubernetes rejects an empty
peer (`- {}`), the documented any-source value, so one in the list drops `from` instead.
*/}}
{{- define "sim.networkPolicy.ingressFrom" -}}
{{- $peers := default (list) .Values.networkPolicy.ingressFrom -}}
{{- if and $peers (not (has (dict) $peers)) -}}
from:
  {{- toYaml $peers | nindent 2 }}
{{- end -}}
{{- end }}

{{/*
The `except` list of a NetworkPolicy's 0.0.0.0/0 egress block: networkPolicy.egressExceptCidrs, or
the cloud metadata endpoints when it is empty.
Usage, under `except:`: {{- include "sim.networkPolicy.egressExcept" . | nindent 10 }}
*/}}
{{- define "sim.networkPolicy.egressExcept" -}}
{{- range $i, $cidr := default (list "169.254.169.254/32" "169.254.170.2/32") .Values.networkPolicy.egressExceptCidrs }}
{{- if $i }}{{ "\n" }}{{ end }}- {{ $cidr | quote }}
{{- end }}
{{- end }}

{{/*
The bundled PostgreSQL ConfigMap's data. The pod template hashes it, so a change rolls the pod.
*/}}
{{- define "sim.postgresql.configData" -}}
postgresql.conf: |
  hba_file = '/etc/postgresql/pg_hba.conf'
  listen_addresses = '0.0.0.0'
  max_connections = {{ .Values.postgresql.config.maxConnections }}
  tcp_keepalives_idle = 60
  tcp_keepalives_interval = 5
  tcp_keepalives_count = 3
  authentication_timeout = 1min
  password_encryption = scram-sha-256
  {{- if .Values.postgresql.tls.enabled }}
  ssl = on
  ssl_cert_file = '/etc/postgresql/tls/tls.crt'
  ssl_key_file = '/etc/postgresql/tls/tls.key'
  {{- else }}
  ssl = off
  {{- end }}
  shared_buffers = {{ .Values.postgresql.config.sharedBuffers }}
  dynamic_shared_memory_type = posix
  max_wal_size = {{ .Values.postgresql.config.maxWalSize }}
  min_wal_size = {{ .Values.postgresql.config.minWalSize }}
  log_timezone = 'Etc/UTC'
  idle_in_transaction_session_timeout = 50000000
  datestyle = 'iso, mdy'
  timezone = 'Etc/UTC'
  lc_messages = 'en_US.utf8'
  lc_monetary = 'en_US.utf8'
  lc_numeric = 'en_US.utf8'
  lc_time = 'en_US.utf8'
  default_text_search_config = 'pg_catalog.english'
pg_hba.conf: |
  # Secure authentication for all connections
  local all         all               scram-sha-256
  host  all         all 127.0.0.1/32  scram-sha-256
  host  all         all ::1/128       scram-sha-256
  host  all         all all           scram-sha-256
  # Replication connections also require authentication
  local replication all               scram-sha-256
  host  replication all 127.0.0.1/32  scram-sha-256
  host  replication all ::1/128       scram-sha-256
{{- end }}

{{/*
The OpenTelemetry Collector ConfigMap's data. The collector pod hashes it, so a change rolls the pod.
*/}}
{{- define "sim.telemetry.configData" -}}
otel-config.yaml: |
  receivers:
    otlp:
      protocols:
        grpc:
          endpoint: 0.0.0.0:4317
        http:
          endpoint: 0.0.0.0:4318
  processors:
    batch:
      timeout: 1s
      send_batch_size: 1024
    memory_limiter:
      check_interval: 1s
      limit_mib: 512

  exporters:
    {{- if .Values.telemetry.jaeger.enabled }}
    {{- /* The dedicated jaeger exporter was removed from collector-contrib in
         v0.86; Jaeger >=1.35 ingests OTLP natively, so export via OTLP. */}}
    otlp/jaeger:
      endpoint: {{ .Values.telemetry.jaeger.endpoint }}
      tls:
        insecure: {{ not .Values.telemetry.jaeger.tls.enabled }}
    {{- end }}
    {{- if .Values.telemetry.prometheus.enabled }}
    prometheusremotewrite:
      endpoint: {{ .Values.telemetry.prometheus.endpoint }}
      {{- with .Values.telemetry.prometheus.auth }}
      headers:
        Authorization: {{ . | quote }}
      {{- end }}
    {{- end }}
    {{- if .Values.telemetry.otlp.enabled }}
    otlp:
      endpoint: {{ .Values.telemetry.otlp.endpoint }}
      tls:
        insecure: {{ not .Values.telemetry.otlp.tls.enabled }}
    {{- end }}
    logging:
      loglevel: info

  extensions:
    health_check:
      endpoint: 0.0.0.0:13133
    pprof:
      endpoint: 0.0.0.0:1777
    zpages:
      endpoint: 0.0.0.0:55679

  service:
    extensions: [health_check, pprof, zpages]
    pipelines:
      traces:
        receivers: [otlp]
        processors: [memory_limiter, batch]
        exporters:
          - logging
          {{- if .Values.telemetry.jaeger.enabled }}
          - otlp/jaeger
          {{- end }}
          {{- if .Values.telemetry.otlp.enabled }}
          - otlp
          {{- end }}
      metrics:
        receivers: [otlp]
        processors: [memory_limiter, batch]
        exporters:
          - logging
          {{- if .Values.telemetry.prometheus.enabled }}
          - prometheusremotewrite
          {{- end }}
          {{- if .Values.telemetry.otlp.enabled }}
          - otlp
          {{- end }}
      logs:
        receivers: [otlp]
        processors: [memory_limiter, batch]
        exporters:
          - logging
          {{- if .Values.telemetry.otlp.enabled }}
          - otlp
          {{- end }}
{{- end }}

{{/*
The NVIDIA device plugin ConfigMap's data. The plugin pod hashes it, so a change rolls the pod.
*/}}
{{- define "sim.nvidiaDevicePlugin.configData" -}}
config.yaml: |
  version: v1
  flags:
    {{- if eq .Values.ollama.gpu.strategy "mig" }}
    migStrategy: "single"
    {{- else }}
    migStrategy: "none"
    {{- end }}
    failOnInitError: false
  plugin:
    passDeviceSpecs: true
    deviceListStrategy: envvar
  {{- if eq .Values.ollama.gpu.strategy "time-slicing" }}
  sharing:
    timeSlicing:
      resources:
        - name: nvidia.com/gpu
          replicas: {{ .Values.ollama.gpu.timeSlicingReplicas | default 5 }}
  {{- end }}
{{- end }}
