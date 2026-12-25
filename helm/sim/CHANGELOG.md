# Sim Helm chart changelog

Upgrade notes for every chart version, newest first. Read the notes of every version you cross
before running `helm upgrade`. Changes to the Sim app's own configuration are in
[Upgrades and backups](https://docs.sim.ai/platform/self-hosting/upgrades#configuration-changes).

## Upgrading to 1.26.9

* **`app.env.WAND_OPENAI_MODEL_NAME` is gone**, along with the AI field generation it configured. A value you still set is ignored, so you can delete it.

## Upgrading to 1.26.8

* **The PII service limits how long one request may spend on analysis**, through `pii.env.PII_ANALYSIS_BUDGET_SECONDS` (default `"240"`). A request that runs longer, including time spent waiting for a busy worker, fails, and its strings are scrubbed to `[REDACTION_FAILED]` instead of being masked. Raise it if your deployment masks very large log values and has no proxy timeout below it.
* **`PII_MAX_REQUESTS` and `PII_MAX_REQUESTS_JITTER` no longer apply.** The PII service now runs one web process that schedules masking on its `PII_WORKERS` worker processes, and replaces each worker after a randomized share of work. Set that share with `PII_WORKER_MAX_UNITS` (default `8000`), which counts pieces of work rather than requests. A deployment with one worker never replaces it.

## Upgrading to 1.26.6

* **`copilot.server.env.ANTHROPIC_API_KEY_1` is now listed as `ANTHROPIC_API_KEY`**, the name the Mothership documents. A value under the old name still works and wins when both are set, so move it to the new name (and its `externalSecrets.remoteRefs.copilot` mapping).

## Upgrading to 1.26.5

Covers 1.26.0–1.26.5; only 1.26.5 was published, and 1.25.29 is the previous published chart. Run `helm template` with your values first: a values file this release no longer accepts fails there with a message naming what to change, and every other value keeps working.

* **Background jobs run in one Deployment instead of 43 CronJobs.** `<release>-cron` runs the `simstudioai/cron` image (`cron.image`, tagged with the chart's appVersion like the app), which calls the same endpoints on the same schedules as before, from [`docker/crontab`](https://github.com/simstudioai/sim/blob/main/docker/crontab), as Docker Compose does. It no longer starts about 23,000 pods a day. The upgrade deletes the CronJobs and their finished Jobs. The scheduler reads `CRON_SECRET` at start, like the app, rather than on every run: after rotating it in a pre-created or External Secrets-synced Secret, run `kubectl rollout restart deploy/<release>-cron` along with the app. A job no longer retries a failed request within the same run; every-minute jobs run again a minute later, and daily ones the next day, as on Compose.
* **`app.env.API_ENCRYPTION_KEY` is required**, as `CRON_SECRET` already is while background jobs run (the default). Without it Sim stores API keys in plain text; without `CRON_SECRET` no background job runs, and the app logs an error at start for either. A release missing one fails the render with `app.env.API_ENCRYPTION_KEY is required` (or the `CRON_SECRET` message): set it to the output of `openssl rand -hex 32`, or under External Secrets map `externalSecrets.remoteRefs.app.API_ENCRYPTION_KEY`. Setting it on an existing install is safe: API keys stored in plain text before keep working, and new ones are encrypted. With `app.secrets.existingSecret`, add the key to your Secret; the chart cannot check it there.
* **Any `cronjobs` value now fails the render.** Delete the block. With `helm upgrade --reuse-values`, the old chart's `cronjobs` defaults are carried over and fail it too: use `--reset-then-reuse-values` (Helm 3.14+) or pass your values file with `-f`. `cronjobs.enabled: false` becomes `cron.enabled: false`, and `resources`, `podSecurityContext` and `securityContext` move under `cron`. Per-job settings (`cronjobs.jobs.<name>`) are gone: to add, drop or reschedule jobs, paste `docker/crontab` from your release into the new `cron.crontab` and edit it. If you pin an app image older than the chart, set `cron.image.tag` to the same release so the scheduler calls only endpoints that app has. A mirror needs `simstudioai/cron` (listed in `images.yaml`); `curlimages/curl` is now used only by `helm test`.
* **`NEXT_PUBLIC_APP_URL` follows the ingress when you leave it unset**: `https://<ingress.app.host>` with `ingress.tls.enabled`, `http://` without, instead of failing the render. Set `app.env.NEXT_PUBLIC_APP_URL` yourself when TLS terminates in front of the ingress. Realtime now takes the app's `NEXT_PUBLIC_APP_URL` default, so under External Secrets you can delete `realtime.envDefaults.NEXT_PUBLIC_APP_URL`; a value you keep there still wins.
* **The bundled PostgreSQL defaults to `max_connections` 200 and `shared_buffers` 512MB** (were 1000 and 1280MB, more than its 2Gi memory limit can hold under load). Its pod restarts once. If you raised `postgresql.resources`, raise `postgresql.config` with it.
* **Each app pod can open up to 40 database connections** (was 37): directory (SCIM) provisioning writes now use a pool of their own, capped at 3. `helm install` and `helm upgrade` warn once app pods alone could reach the bundled PostgreSQL's `max_connections`, which leaves none for realtime, migrations or administration; at the default 200 that is five pods. Nothing to change unless the warning appears.
* **`ENCRYPT_ACCOUNT_TOKENS` and `ENCRYPT_WORKFLOW_SECRETS` are gone**: the app no longer reads them, and sealing is always on with a 64-hex `ENCRYPTION_KEY`. The migrations init container now gets only `ENCRYPTION_KEY` from the app's settings, and realtime no longer inherits the app's `ENCRYPT_WORKFLOW_SECRETS`. If you set either to `"false"`, new writes are sealed after the upgrade and `migrate` seals what was stored unsealed; both forms stay readable. Delete them from `app.env`, `app.envDefaults`, `realtime.envDefaults`, `extraEnvVars`, your Secret, or `externalSecrets.remoteRefs.app`; one left in place is ignored.
* **The Mothership's migrations Job is gone.** Each Mothership server start applies pending migrations first, so the Job only repeated that work. `copilot.migrations` values are ignored.
* **Misspelled keys fail the render.** `values.schema.json` now rejects keys it does not know inside the chart's own settings (`app.replicaCont`, `ingress.tls.enable`); environment maps (`app.env`, `app.envDefaults`, `realtime.env`, `copilot.server.env`, ...), `global`, and Kubernetes objects such as probes and security contexts still take anything. Fix or delete the key the error names.
* **An external database password with URL-reserved characters can be used.** Store the full connection URL (password percent-encoded) and set `externalDatabase.existingSecret.urlKey` to its key, or map `externalSecrets.remoteRefs.externalDatabase.url`; the chart then uses it as `DATABASE_URL`. Nothing changes otherwise.
* **The Mothership's PostgreSQL can take its password from a Secret** you create: `copilot.postgresql.auth.existingSecret` (key `POSTGRES_PASSWORD`; letters, digits, `- _ . ~` only, since it goes into `DATABASE_URL` as is).
* **Examples:** `values-production.yaml`, `values-external-db.yaml`, `values-existing-secret.yaml`, `values-external-secrets.yaml`, `values-copilot.yaml`, and `values-aws-bedrock.yaml` were removed in favor of the snippets in the [Kubernetes guide](https://docs.sim.ai/platform/self-hosting/kubernetes); copies you keep still render. The cloud examples serve realtime on the app host under `/socket.io` and set no `NEXT_PUBLIC_SOCKET_URL`.
* **`sandbox.kubernetes.resources.memory` must be at least 320Mi** (was 128Mi): the agent init container's memory limit rose to 320Mi so copying the agent binary is not OOM-killed, and the render fails below it, since the sandbox LimitRange would refuse every pod. With the LimitRange disabled, smaller pods still render, but each now counts 320Mi against the quota, so an explicit `quota.memory` sized for the old 128Mi floor can fail the render: raise it or leave it empty to derive it. Pods sized at 320Mi or more count the same against the quota as before.
* **A chart from a git checkout runs the `latest` images** (its committed appVersion), not an old release, and `helm install` warns about it. Published charts are unchanged.

## Upgrading to 1.25.29

Covers 1.25.0–1.25.29; 1.24.2 is the previous published chart. Check the first four items; every other value from 1.24.2 keeps working, and you can delete the ones this release made redundant.

* **`app.env.ENCRYPTION_KEY` and `API_ENCRYPTION_KEY` must be exactly 64 hex characters**, or the render fails. A key in any other format never encrypted anything, because every encryption with it failed, so replace it with the output of `openssl rand -hex 32`.
* **Realtime needs the app's `ENCRYPTION_KEY`** (1.25.27): it opens workflow secrets sealed at rest (without it, realtime starts and warns, but sealed values do not open). The chart mounts the app Secret on realtime, so an `app.env.ENCRYPTION_KEY` or existingSecret already reaches it; a split deployment must pass the same key, or (until 1.26.4 removed it) set `ENCRYPT_WORKFLOW_SECRETS: "false"` on the app, realtime and the migrations container to keep secrets unsealed.
* **Two incomplete setups now fail the render** (1.25.28). `ingress.enabled` needs `app.env.NEXT_PUBLIC_APP_URL`, which otherwise stayed `http://localhost:3000`. S3 storage needs `app.env.S3_EXECUTION_FILES_BUCKET_NAME`. Under External Secrets, set them in `app.envDefaults`, and the URL in `realtime.envDefaults` too. On S3-compatible storage where you created the old default bucket, set the bucket to `sim-execution-files`. Values the chart cannot read, in a Secret you created, are not checked.
* **`app.env.INTERNAL_API_SECRET` must be at least 32 characters when realtime is enabled**, or the render fails. Realtime already refused to start with a shorter one.
* **On/off settings now also read `yes`, `on`, `no`, and `off`**, in any case and trimmed. A value one of these settings used to ignore now takes effect: `EMAIL_PASSWORD_SIGNUP_ENABLED: "no"` turns email/password and OTP sign-in off, `DISABLE_REGISTRATION: "yes"` closes sign-up, and `DISABLE_AUTH: "yes"` turns authentication off. Before upgrading, search your values and Secrets for those words and set what you mean as `true` or `false`.
* **`OLLAMA_URL` is no longer set to `http://localhost:11434` when you leave it empty.** Nothing answers there inside the pod; it only made the app treat unknown model names as Ollama models. `ollama.enabled` and an explicit `app.env.OLLAMA_URL` are unchanged.
* **Storage needs two buckets on S3, and on Azure two containers.** Knowledge base, deployed chat, Chat attachment, profile picture, OpenGraph image, and workspace logo files now use `S3_BUCKET_NAME` or `AZURE_STORAGE_CONTAINER_NAME` when their own is unset, instead of failing to store. Only execution files still need their own: `S3_EXECUTION_FILES_BUCKET_NAME`, or on Azure the container `sim-execution-files` unless `AZURE_STORAGE_EXECUTION_FILES_CONTAINER_NAME` names another. GCS uses one bucket for everything. Buckets you already set keep being used. The fallback is in the app release this chart installs: if you pin an older app image, keep its per-type bucket settings.
* **`BETTER_AUTH_URL` is no longer read, and realtime's `ALLOWED_ORIGINS` is redundant.** Auth and realtime use `NEXT_PUBLIC_APP_URL`, and realtime trusts `app.env.TRUSTED_ORIGINS` like the app. `ALLOWED_ORIGINS` is still read. If you pin a realtime image older than this chart with `app.secrets.existingSecret`, keep `BETTER_AUTH_URL` in that Secret: older realtime images refuse to start without it, and the chart sets it only when it manages the Secret.
* **`app.env.ANTHROPIC_API_KEY_1`–`_3` are gone from `values.yaml`** and, in 1.25.19, from the schema. Only sim.ai reads them; a self-hosted app never did.
* **GovCloud: Bedrock follows `AWS_REGION`** when `AWS_BEDROCK_REGION` is unset, instead of `us-east-1`.
* **The bundled PostgreSQL pod restarts once on this upgrade**, and from now on whenever its rendered `postgresql.conf` changes (a `postgresql.config` value, or turning `postgresql.tls.enabled` on or off), so the new settings take effect. Before, a config change waited for a manual restart. A new or renewed TLS certificate is still loaded on the pod's next restart.
* **Cron job containers run with a read-only root filesystem.** They only run `curl`; set `cronjobs.securityContext.readOnlyRootFilesystem: false` to opt out.
* **`helm test` pods fall back to `global.imagePullSecrets`** when `tests.image.pullSecrets` is empty.
* **Default probes target the container port named `http`**, so they follow `<component>.service.targetPort` (app, realtime, pii, ollama, copilot). Before, moving `targetPort` left the probes on the old port. A probe port you set yourself is unchanged.
* **`resources` quantities accept plain numbers**, so `--set app.resources.limits.cpu=2` no longer fails schema validation.
* **Ollama no longer runs with `OLLAMA_DEBUG=1`.** Set `ollama.env.OLLAMA_DEBUG: "1"` for debug logs.
* **`OTEL_EXPORTER_OTLP_ENDPOINT` moved from `copilot.server.env` to `copilot.server.envDefaults`**, so External Secrets installs set it without a `remoteRefs.copilot` mapping. A value in `copilot.server.env` still works, and under External Secrets still needs that mapping.
* **Two scheduled jobs are new: `meetingsWatchdog` (every minute) and `cleanupMeetings` (daily).** If you pin an app image older than this chart's appVersion, set `cronjobs.jobs.<name>.enabled: false` until you upgrade it.
* **`cleanupDetachedConnectors` is new (hourly)** (1.25.26). It deletes the documents of knowledge base sources disconnected under a restore window once the window passes. If you pin an app image older than this chart's appVersion, set `cronjobs.jobs.cleanupDetachedConnectors.enabled: false` until you upgrade it.
* **`ollama.gpu.count` was removed**; it was never read. A leftover value is ignored.
* **App probes call `/api/health` instead of `/`** (1.25.14). It answers without rendering a page; the Compose health checks already use it. A probe `path` you set yourself is unchanged.
* **`copilot.server.podDisruptionBudget` defaults to `maxUnavailable: 1`** (1.25.14). The old `minAvailable: 1` blocked every node drain at one replica, and also overrode a `maxUnavailable` you set. Set `minAvailable` yourself to keep the old budget.
* **More values fail at render instead of at pod start** (1.25.14): `externalSecrets.enabled` with the bundled PostgreSQL or `externalDatabase` but no `externalSecrets.remoteRefs.postgresql.password` / `externalDatabase.password` and no `existingSecret`. If you created the `<release>-postgresql-secret` or `<release>-external-db-secret` Secret yourself under External Secrets, point `postgresql.auth.existingSecret` or `externalDatabase.existingSecret` at it.
* **`copilot.postgresql.auth.password` may contain any character** (1.25.24). The chart percent-encodes it in the Mothership's `DATABASE_URL`; 1.25.14–1.25.23 refused `@ / : ? # % [ ]` and whitespace. A password made only of letters, digits and `- _ . ~` renders exactly as before.
* **A new `unusedDocumentReview` CronJob** (1.25.25) calls `/api/cron/unused-document-review` daily. It changes nothing until an organization turns on the unused document review in its data retention settings.
* **NetworkPolicy admits the Ingress controller when only `ingressInternal` is enabled** (1.25.14). Before, the internal Ingress could not reach the app or realtime with `networkPolicy.enabled`.
* **Twelve scheduled jobs wait as long as their Compose counterparts** (1.25.14): connector syncs, `cleanup-oauth-tokens`, `cleanup-activity-history`, `renew-subscriptions`, `billing-cycle-close`, `reconcile-inbox-entitlement`, and `reconcile-billing-seats` 120 seconds; `run-data-drains`, `scim-reconcile`, and `cleanup-sandbox-images` 300 seconds. They were cut off at 60.
* **The Mothership's PostgreSQL and migrations Job honor the top-level `tolerations` and `affinity`** (1.25.14), like the other workloads. If you set them, its PostgreSQL pod restarts once; make sure the affinity still admits the zone of its `ReadWriteOnce` volume, or the pod stays Pending.
* **Ollama updates with `Recreate`** (1.25.14): the old pod stops before the new one starts, since both need the GPU and the `ReadWriteOnce` model volume. The OpenTelemetry Collector and NVIDIA device plugin pods now restart when their config changes, and once on this upgrade.
* **The OpenTelemetry Collector's NetworkPolicy appends `networkPolicy.egress`** (1.25.15), like the app and realtime policies, so in-cluster exporters such as Prometheus or Jaeger are reachable with `networkPolicy.enabled`. Before, it allowed only DNS and HTTPS. Those rules also apply to the app and realtime pods, so scope them to your monitoring namespace.
* **A custom `copilot.database.secretKey` reaches the Mothership as `DATABASE_URL`** (1.25.15). Before, only a key named `DATABASE_URL` worked.
* **A daily `archiveRetiredWorkspaces` job is new** (1.25.17). If you pin an app image older than this chart's appVersion, set `cronjobs.jobs.archiveRetiredWorkspaces.enabled: false` until you upgrade it.
* **`app.envDefaults` no longer presets `VERTEX_LOCATION` or the Sim Cloud plan limits** (1.25.19): `BILLING_CONCURRENCY_LIMIT_*`, the Pro, Team and Enterprise `EXECUTION_TIMEOUT_*` and `EXECUTION_TIMEOUT_ASYNC_*`, and `*_TABLES_LIMIT` / `*_TABLE_ROWS_LIMIT`. Without billing the app never read the plan limits. Unset, Vertex uses `global` for Gemini 3 and later and `us-central1` for other models; set `app.env.VERTEX_LOCATION` to keep `us-central1` for every model, and set any other key you relied on in `app.env`.
* **`helm test` checks the Microsoft app** when `MICROSOFT_CLIENT_ID` or `MICROSOFT_CLIENT_SECRET` is set (1.25.19, with the app release it installs). It fails if only one is set, `MICROSOFT_CLOUD` or `MICROSOFT_TENANT_ID` is invalid, Microsoft sign-in or Graph is unreachable, or, with `MICROSOFT_TENANT_ID` set, the app cannot sign in to its tenant. `values.yaml` now lists the `MICROSOFT_*` settings next to Google's and GitHub's.
* **`helm test` pods honor `app.nodeSelector` and the top-level `tolerations` and `affinity`** (1.25.19), like the cron pods.
* **The app gets the in-cluster Mothership's address with `app.secrets.existingSecret` too** (1.25.28). With `copilot.enabled`, `SIM_AGENT_API_URL` and `MOTHERSHIP_SIM_TRANSPORT` come from a ConfigMap that your Secret and `app.env` override. `COPILOT_API_KEY` still has to be in that Secret.
* **`LOG_LEVEL` defaults to `INFO` on the app and realtime** (1.25.28), instead of logging only errors. With `app.secrets.existingSecret` the chart sets no defaults, so add `LOG_LEVEL` to `app.env` or that Secret. Set `app.envDefaults.LOG_LEVEL` and `realtime.envDefaults.LOG_LEVEL` to `ERROR` to keep the old behavior.
* **`app.enabled: false` skips the cron jobs and the self-check test pod, and the connection test probes only realtime** (1.25.19). They called the app Service, which that setting does not render. `CRON_SECRET` is no longer required then.

## Upgrading to 1.24.2

Covers 1.23.0–1.24.2; 1.22.3 is the previous published chart.

* **`networkPolicy.enabled` with `ingress.enabled` installs again.** The default `networkPolicy.ingressFrom` (`- {}`, any source) rendered an empty peer, which Kubernetes rejects. It now renders a rule with no `from`. Earlier charts need an explicit `ingressFrom` peer.
* **The Mothership (`copilot`) needs fewer values.** When empty, `copilot.server.env.SIM_ENDPOINT` defaults to the app's in-cluster Service, `REDIS_URL` to the bundled Redis, and `INTERNAL_API_SECRET` to the app's. Values you set still win. The bundled Redis's NetworkPolicy now admits the copilot pods.
* **Chat's code-tool and document images moved to the private `docker.io/simstudioai/copilot` repository**, so the registry token for the Mothership image pulls them too. If you set `sandbox.kubernetes.images.mothership` or `.doc`, use the `sandbox-shell-main-<commit>` and `sandbox-doc-main-<commit>` tags from the Mothership release notes, or set `registry: ghcr.io` and the old `repository` to keep your pin. `global.imageRegistry` alone no longer moves these two images: set their `registry` to your mirror. The sandbox namespace's pull Secret must cover the registry they use.
* **`helm test` also checks the Mothership** when `copilot.enabled` is true. Upgrade the app image with the chart: an older app rejects the new check.
* **Kubernetes sandboxes refuse to run where NetworkPolicy is not enforced.** Each new sandbox is held until the app sees its policy working, which adds about a second to a start. If your CNI does not enforce NetworkPolicy, turn enforcement on before upgrading. If sandboxes are refused because your egress rules allow the pod network, add the pod CIDRs to `sandbox.kubernetes.egress.clusterCidrs`, or set `sandbox.kubernetes.networkGate: ingress` if that is intended. `networkGate: off` skips the check.
* **A NetworkPolicy of your own on the app pods must allow TCP 19984 to and from the sandbox namespace.** The chart's does. Otherwise your policy blocks the check's probes, and an unenforced sandbox policy passes.
* **Upgrade the app image with the chart.** A `sandbox.kubernetes.images.agent` pin must move to the new release's agent image, and a mirror needs that image first.
* **Set `clusterCidrs` first if your pod addresses are public or global IPv6** (dual-stack clusters, for example). Sandboxes can reach those addresses today, so every sandbox is refused until `sandbox.kubernetes.egress.clusterCidrs` lists them.
* **Set `SANDBOX_K8S_NETWORK_GATE` first if Sim uses a kubeconfig.** Without it, Sim stops creating, stopping, and cleaning up sandboxes.
* **Session sandboxes started before the upgrade are not reused**, so files left only in a chat's workbench are lost. Upgrade while workbenches are idle.
* **Kubernetes sandboxes on the self-managed VPC CNI: upgrade before using them.** The sandbox policy's IPv6 exceptions made that CNI's agent fail on IPv4 clusters and leave the policy half applied: sandboxes lost the internet or stopped starting, and blocked ranges could be missing. IPv6 egress now allows `2000::/3`, with no exceptions unless `clusterCidrs` or `blockedCidrs` name global IPv6 ranges. If sandboxes are already stuck, restart the `aws-node` pods on their nodes after upgrading.

## Upgrading to 1.22.3

Covers 1.22.0–1.22.3; 1.21.0 is the previous published chart.

* **`helm test` runs the authenticated self-check, and `tests.image` is now `curlimages/curl:8.5.0`.** Drop a `busybox` override of `tests.image`, and always run `helm test` with `--timeout 10m`: the self-check can outlast helm's 5-minute default. See [Test the install](https://docs.sim.ai/platform/self-hosting/production#infrastructure-checks).
* **Air-gapped mirrors: `images.yaml` adds `pause` and the `copilot-sandbox-*` images, and `busybox` is gone.** Mirror from the published chart's copy, which also lists the sandbox images its appVersion runs.
* **`tests.selfCheck.timeoutSeconds` defaults to 330 (was 240)**, to cover two cold sandbox starts. Raise a lower override; keep `helm test --timeout 10m`.
* **The `prePull` DaemonSet now selects the nodes its RuntimeClass schedules onto** (a chart-created class's `runtimeClass.scheduling`, or the platform label for the `isolated-sandbox`, `gvisor`, and `kata` presets), so its pods no longer sit Pending on other nodes and block `helm --wait`. A `custom` class the chart does not create, or a preset with an overridden `runtimeClass.name`, needs `sandbox.kubernetes.nodeSelector`, and a `nodeSelector` key that conflicts with the RuntimeClass's is refused. On VM runtimes each pre-pull pod occupies one sandbox slot per node.
* **Both `helm test` pods carry `karpenter.sh/do-not-disrupt: "true"`**, as sandbox pods now do, so Karpenter and EKS Auto Mode consolidation does not evict them mid-run. No action.

## Upgrading to 1.21.0

Covers 1.19.0–1.21.0; 1.18.0 is the previous published chart. This release refuses some values earlier charts accepted; run `helm template` with your values before upgrading.

* **Argo CD or `helm template | kubectl apply`: recreate the bundled Postgres StatefulSets once.** Their volume claim labels no longer carry the chart version (Kubernetes forbids changing them, which broke every upgrade). `helm upgrade` and Flux reuse the existing labels and need nothing; tools that render without `lookup` must orphan-delete first, which keeps the pods and PVCs:

  ```bash
  kubectl --namespace sim delete statefulset <release>-postgresql --cascade=orphan
  kubectl --namespace sim delete statefulset <release>-copilot-postgresql --cascade=orphan  # only with copilot.postgresql.enabled
  ```
* **More than one app replica needs object storage.** With `app.replicaCount > 1` or `autoscaling.enabled` and no S3, Azure Blob, or GCS configured, the render fails. Configure one in `app.env` (see `STORAGE_PROVIDER`), mount a ReadWriteMany volume at `/app/apps/sim/uploads`, or set `app.storage.allowLocalWithReplicas=true`.
* **Realtime is served on the app host under `/socket.io`.** `ingress.realtime.host` defaults to `""` (the app host). A separate host keeps working, and the chart sets `NEXT_PUBLIC_SOCKET_URL` to it unless you do (set it yourself in `app.secrets.existingSecret` mode). A `/` realtime path on the app host now fails the render; a copied `sim-ws.local` block is read as the new default.
* **`BETTER_AUTH_URL` defaults to `NEXT_PUBLIC_APP_URL`.** Delete a copied `app.envDefaults.BETTER_AUTH_URL: http://localhost:3000`.
* **External Secrets: synced keys win over `envDefaults`.** A key mapped in `externalSecrets.remoteRefs.app` is no longer masked by the chart default. No action.
* **existingSecret mode applies no `envDefaults`.** Put overrides in `app.env`, which is inlined in that mode.
* **New render checks.** An enabled `existingSecret` with an empty `name` (`app.secrets`, `postgresql.auth`, `externalDatabase`) fails, as does enabling both `postgresql` and `externalDatabase`, and `TRIGGER_DEV_ENABLED=true` with `sandbox.kubernetes.enabled` (unset it; Trigger.dev workers cannot reach sandbox pods).
* **Kubernetes sandboxes only:**
  * **The quota is derived.** Empty `sandbox.kubernetes.quota.cpu`/`memory`/`ephemeralStorage` (the new default) become `quota.pods` x (resources + RuntimeClass overhead); an explicit value below that floor fails. With a RuntimeClass the chart does not create, add its `overhead.podFixed` when you set quotas.
  * **`prePull` no longer needs `images.function.tag` on a published chart.** It defaults to the image the chart's appVersion runs; unset `images.function.tag` if you set it only for `prePull`.
  * **The restricted egress profile's default DNS allows the node-local caches** (169.254.20.10 on GKE, 169.254.10.10 and .11 on AKS). No action.

## Upgrading to 1.16.0

* **The `copilot` service runs the TypeScript Mothership image.** Its settings follow that image, and the chart fails to render with an old name, naming the new one:

  | Old (Go service) | New |
  |---|---|
  | `copilot.server.env.SIM_AGENT_API_KEY` | `copilot.server.env.COPILOT_INBOUND_API_KEY` |
  | `copilot.server.env.SIM_BASE_URL` | `copilot.server.env.SIM_ENDPOINT` |
  | `copilot.server.env.OPENAI_API_KEY_1` | `copilot.server.env.OPENAI_API_KEY` |

  The same renames apply to `externalSecrets.remoteRefs.copilot`. Required keys are now `INTERNAL_API_SECRET`, `LICENSE_KEY`, `COPILOT_INBOUND_API_KEY`, `SIM_ENDPOINT` and `REDIS_URL`. `AGENT_API_DB_ENCRYPTION_KEY` is optional, and no provider key is required by the chart: Claude on Bedrock signs with the pod's AWS identity, and the worker itself refuses to start when a configured model has no credential. `CORS_ALLOWED_ORIGINS`, `SERVICE_NAME`, `ENVIRONMENT` and `LOG_LEVEL` are not read by the image and were removed; `envDefaults` now carries `PORT` and `NODE_ENV`.
* **`copilot.server.image.tag` (or `digest`) is required.** The copilot image is versioned separately from the chart: pin the `main-<commit>` tag from the Mothership release notes. It now defaults to `docker.io/simstudioai/copilot` through the new per-image `registry` field, which wins over `global.imageRegistry`; to pull from your own mirror, set `copilot.server.image.registry` or `global.useRegistryForAllImages=true`. The repository is private: add a `docker.io` pull Secret (username `simstudioai`, the Sim-issued registry token) to the new `copilot.server.imagePullSecrets`, which applies to the copilot pods only and adds to `global.imagePullSecrets`. The migrations Job runs the image's `--migrate` entrypoint and uses the server image unless `copilot.migrations.image` is pinned.
* **The app is wired to the in-cluster copilot.** With `copilot.enabled`, the app gets `SIM_AGENT_API_URL` (the copilot Service), `MOTHERSHIP_SIM_TRANSPORT=direct` and `COPILOT_API_KEY` (from the copilot Secret's `COPILOT_INBOUND_API_KEY`). Setting any of them in `app.env` keeps your value.
* **Copilot pods get `terminationGracePeriodSeconds: 120`**, so a stopping replica can hand its in-flight chats to the others within the worker's 75-second handoff window.

## Upgrading to 1.15.0

* **Redis is required.** The application no longer falls back to PostgreSQL or in-memory state for rate limiting, OTPs, pub/sub, or realtime coordination, and refuses to start without `REDIS_URL`. Installs that keep the bundled Redis (`redis.enabled: true`, the default) or already supply `REDIS_URL` need no action.

  With `redis.enabled: false`, the chart now fails to render unless `REDIS_URL` reaches every enabled app and realtime pod. Accepted sources:

  * `app.env.REDIS_URL` or `realtime.env.REDIS_URL`, written into the app Secret both pods load.
  * A top-level `extraEnvVars` entry named `REDIS_URL` (for example with `valueFrom.secretKeyRef`), set inline on both pods.
  * A pre-created `app.secrets.existingSecret`, which the chart trusts since it cannot read it.
  * `externalSecrets.remoteRefs.app.REDIS_URL` when External Secrets is enabled, now also checked for a realtime-only release.
  * `app.envDefaults.REDIS_URL` covers only the app pod and `realtime.envDefaults.REDIS_URL` only the realtime pod, so set both when both components are enabled.

  The app Secret (chart-managed or External Secrets) now also renders for a realtime-only release (`app.enabled: false`), since the realtime pod loads it. If you previously ran with Redis disabled, either re-enable the bundled Redis or point `REDIS_URL` at a managed instance before upgrading.

## Upgrading to 1.14.0

* **`REGISTRATION_MODE` replaces the registration toggles.** Set `app.env.REGISTRATION_MODE` to `open` (default), `no-email-signup`, `closed`, `no-email`, or `closed-no-email`; the `no-email` modes also disable email/password sign-in. `DISABLE_REGISTRATION`, `EMAIL_PASSWORD_SIGNUP_ENABLED`, and `NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED` are gone from `app.env`, but the application still honors them (and `DISABLE_EMAIL_SIGNUP`) as deprecated aliases, and the most restrictive setting wins. `NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED: "false"` now also disables email/password sign-in on the server.

* **Enterprise flags are server variables only.** The browser reads the server-resolved state, so these `NEXT_PUBLIC_*` keys were removed and the application no longer reads them:

  * from `app.env`: `NEXT_PUBLIC_ENTERPRISE_ENABLED`, `NEXT_PUBLIC_ACCESS_CONTROL_ENABLED`, `NEXT_PUBLIC_ORGANIZATIONS_ENABLED`, `NEXT_PUBLIC_SSO_ENABLED`, `NEXT_PUBLIC_INBOX_ENABLED`, `NEXT_PUBLIC_AUDIT_LOGS_ENABLED`, `NEXT_PUBLIC_CUSTOM_BLOCKS_ENABLED`, `NEXT_PUBLIC_DATA_DRAINS_ENABLED`
  * from `app.envDefaults`: `NEXT_PUBLIC_ACCESS_CONTROL_ENABLED`, `NEXT_PUBLIC_ORGANIZATIONS_ENABLED`

  Leaving them in a values file is harmless. Set the matching server key instead (`ENTERPRISE_ENABLED`, `ACCESS_CONTROL_ENABLED`, `SSO_ENABLED`, …). New per-feature server keys: `SCIM_ENABLED`, `SESSION_POLICIES_ENABLED`, `DATA_RETENTION_ENABLED`, `USAGE_MONITORING_ENABLED`, `FORKING_ENABLED`, `CREDENTIAL_GROUPS`, and `SANDBOXES_ENABLED` (which also needs a remote sandbox provider).

## Upgrading to 1.13.0

* **`monitoring.serviceMonitor` was removed.** The chart no longer renders a Prometheus Operator `ServiceMonitor`. The `monitoring` key is still accepted and ignored, so older values files validate; manage scraping outside the chart.

* **`sharedStorage` was removed.** The chart created its PVCs but never mounted them. The key is still accepted, but `sharedStorage.enabled: true` with `volumes` now fails the render, because upgrading would delete those PVCs. If you mount them through `extraVolumes`, keep them first, then set `sharedStorage.enabled: false`:

  ```bash
  kubectl annotate pvc -n <namespace> -l app.kubernetes.io/instance=<release>,sim.ai/volume-type=shared-storage helm.sh/resource-policy=keep
  ```

## Upgrading to 1.12.0

* **White-labeling was removed.** The `branding` key (and its ConfigMap) and the `NEXT_PUBLIC_BRAND_*`, `NEXT_PUBLIC_CUSTOM_CSS_URL`, `NEXT_PUBLIC_SUPPORT_EMAIL`, `NEXT_PUBLIC_DOCUMENTATION_URL`, `NEXT_PUBLIC_TERMS_URL`, `NEXT_PUBLIC_PRIVACY_URL`, `WHITELABELING_ENABLED`, and `NEXT_PUBLIC_WHITELABELING_ENABLED` env keys no longer have any effect. `branding` is still accepted and ignored, so older values files validate.

## Upgrading to 1.6.4

* `appVersion` — the default image tag for every first-party image (`app`, `realtime`, `migrations`, `pii`, `copilot`) when `image.tag` is unset — moves from `v0.7.44` to `v0.8.18`. It had not been bumped since chart 1.2.0, so an unpinned install deployed an application dozens of releases behind the chart it shipped with, and values keys added by newer charts had no effect because the running image did not read them. **An unpinned release rolls every first-party pod on upgrade.** Installs that pin `image.tag` or `image.digest` are unaffected; pinning explicitly remains the recommendation for production.

## Upgrading to 1.5.0

Two changes alter behavior on an existing release. Neither requires action, but read both.

* **Free-tier plan limits are no longer preset.** `app.envDefaults` previously shipped `RATE_LIMIT_FREE_SYNC`, `RATE_LIMIT_FREE_ASYNC`, `EXECUTION_TIMEOUT_FREE`, `EXECUTION_TIMEOUT_ASYNC_FREE`, `FREE_TABLES_LIMIT: 3`, and `FREE_TABLE_ROWS_LIMIT: 1000`. With billing disabled the application treats these as **opt-in** — unset means unlimited — so presetting them imposed hosted-plan caps on self-hosted deployments and diverged from Docker Compose, which presets nothing. They are now commented out. **On upgrade, these limits stop being enforced.** To keep them, set the keys explicitly under `app.env`. An explicitly set value has always taken precedence and is unaffected.

* **Redis is now bundled** (`redis.enabled: true`), matching the Docker Compose stack. Redis backs pub/sub and the Socket.IO adapter, and multi-replica deployments silently drop cross-pod events without it.

  **An existing `REDIS_URL` always wins, wherever it comes from — no action needed on upgrade.** The bundled URL ships as a ConfigMap listed *before* the app Secret in `envFrom`. Kubernetes resolves duplicate keys by letting the last source win, so a `REDIS_URL` in your chart-managed Secret, a pre-created `existingSecret`, or one synced by External Secrets overrides the bundled value — the chart never has to read it. The bundled Redis simply fills the gap when nothing else provides a URL.

  Set `app.env.REDIS_URL` to skip the bundled Deployment entirely (no unused pod). (Since 1.15.0, `redis.enabled: false` also requires a `REDIS_URL` from one of those sources.)

## Upgrading to 1.2.0

* `appVersion` (the default image tag when `image.tag` is unset) is now `v0.7.44` — the previous `0.6.73` referenced a tag that does not exist on GHCR, so an unpinned default install could not pull images. Production installs should still pin `image.tag` explicitly.
* `externalSecrets.apiVersion` now defaults to `"v1"` — current External Secrets Operator releases no longer serve `v1beta1` (removed upstream in 2026). Set `externalSecrets.apiVersion: "v1beta1"` only if you still run ESO < 0.17.
* `values.schema.json` now declares every top-level key and rejects unknown top-level keys, so a typo like `networkPolciy:` fails fast at install time instead of being silently ignored. If an upgrade suddenly fails schema validation, check your values file for stray top-level keys.
* The opt-in telemetry collector no longer ships a Prometheus scrape config for the app/realtime services (they expose no `/metrics` endpoint); OTLP ingestion is unchanged.

## Upgrading to 1.1.0

No action is required for working configurations. Notes:

* Pods for `app` and `realtime` roll once on upgrade (their rollout checksum now also covers the ExternalSecret manifest, fixing missed rollouts in ESO mode).
* Two values keys that were never consumed by any template were removed: `app.secrets.existingSecret.keys` and `*.existingSecret.passwordKey`. Existing secrets must use the standard key names (`BETTER_AUTH_SECRET`, ..., `POSTGRES_PASSWORD`, `EXTERNAL_DB_PASSWORD`); leftover keys in your values file are ignored, not rejected.
* `telemetry.jaeger` now exports over OTLP (`otlp/jaeger`) — point `telemetry.jaeger.endpoint` at Jaeger's OTLP gRPC port (4317). The previous `jaeger` exporter did not exist in the pinned collector image, so any prior jaeger-enabled config was already failing at collector startup.
