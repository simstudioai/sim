# Sim Helm chart

Deploy Sim on Kubernetes. The full installation guide is at [docs.sim.ai](https://docs.sim.ai/platform/self-hosting/kubernetes).

* **Registry:** `oci://ghcr.io/simstudioai/charts/sim`
* **Helm repository:** `https://charts.sim.ai`
* **Chart version:** see `Chart.yaml`
* **App version:** tracks the upstream Sim release
* **Kubernetes:** 1.25+
* **License:** Apache-2.0

---

## TL;DR

```bash
# Generate required secrets
export BETTER_AUTH_SECRET=$(openssl rand -hex 32)
export ENCRYPTION_KEY=$(openssl rand -hex 32)
export API_ENCRYPTION_KEY=$(openssl rand -hex 32)
export INTERNAL_API_SECRET=$(openssl rand -hex 32)
export CRON_SECRET=$(openssl rand -hex 32)
export POSTGRES_PASSWORD=$(openssl rand -hex 24)

# Pin the newest published chart version; record it for upgrades
export CHART_VERSION=$(helm show chart oci://ghcr.io/simstudioai/charts/sim | awk '/^version:/ {print $2}')

# Install from the registry
helm install sim oci://ghcr.io/simstudioai/charts/sim \
  --version "$CHART_VERSION" \
  --namespace simstudio --create-namespace \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
  --set app.env.API_ENCRYPTION_KEY="$API_ENCRYPTION_KEY" \
  --set app.env.INTERNAL_API_SECRET="$INTERNAL_API_SECRET" \
  --set app.env.CRON_SECRET="$CRON_SECRET" \
  --set postgresql.auth.password="$POSTGRES_PASSWORD"
```

After install, follow the on-screen `NOTES.txt` to reach the app. Store the secrets durably: the encryption keys cannot be recovered, and a new install with new keys cannot read an existing database.

---

## Introduction

This chart deploys the Sim platform on a Kubernetes cluster using the Helm package manager. A default install includes:

* **`app`** — the Sim Next.js web application (Deployment).
* **`realtime`** — the WebSocket service for live workflow updates (Deployment).
* **`postgresql`** — an in-cluster `pgvector/pgvector` PostgreSQL (StatefulSet, with a headless Service for stable per-pod DNS).
* **`migrations`** — an init container on the app Deployment that applies database migrations before each app pod starts.
* **`cronjobs`** — the scheduled jobs: workflow schedules, polling triggers, connector syncs, outbox processing, and cleanup. Each job's purpose is its `description` in `values.yaml`; see [Background jobs](https://docs.sim.ai/platform/self-hosting/background-jobs).
* **`serviceaccount`** — a dedicated ServiceAccount with `automountServiceAccountToken: false`.

Optional components (off by default):

* **`copilot`** — the Mothership, the backend for Chat, plus its own PostgreSQL StatefulSet.
* **`ollama`** — local LLM inference, with optional NVIDIA GPU support.
* **`pii`** — Presidio PII redaction service (analyzer + anonymizer) for the Guardrails PII block and log redaction. See [PII redaction](#pii-redaction-and-troubleshooting).
* **`telemetry`** — OpenTelemetry Collector wired to Jaeger / Prometheus / OTLP backends.
* **`ingress`** — Ingress for the app and realtime services, for an Ingress controller you run (set `ingress.className`).
* **`networkPolicy`** — east-west and egress isolation (blocks cloud metadata endpoints by default).
* **`sandbox.kubernetes`** — runs code sandboxes as pods in a dedicated namespace on this cluster instead of E2B or Daytona, with its RBAC, NetworkPolicies, quota, and Pod Security labels. Requires a VM or gVisor RuntimeClass. See [Sandboxes](https://docs.sim.ai/platform/self-hosting/sandboxes#kubernetes-no-third-party).
* **`hpa`** — HorizontalPodAutoscaler for `app` and `realtime`.
* **`podDisruptionBudget`** — auto-activates when `replicaCount > 1`.

---

## Prerequisites

| Requirement | Version / Notes |
|---|---|
| Kubernetes | **1.25+** (`Chart.yaml` enforces `kubeVersion: ">=1.25.0-0"`) |
| Helm | **3.8+** |
| StorageClass | A default StorageClass that supports `ReadWriteOnce` PVCs (for PostgreSQL, Ollama). Set `global.storageClass` to pick a non-default class. |
| Ingress controller | Only if `ingress.enabled=true` or `ingressInternal.enabled=true`. Set `ingress.className` (and `ingressInternal.className`) to yours; the default is `nginx`. |
| cert-manager | Only if you want auto-issued TLS certificates. See [cert-manager docs](https://cert-manager.io/docs/). |
| metrics-server | Only if `autoscaling.enabled=true` (HPA needs metrics). |
| External Secrets Operator | Only if `externalSecrets.enabled=true`. See [ESO docs](https://external-secrets.io/). |
| Namespace PSS labels | Recommended: `pod-security.kubernetes.io/enforce=restricted`. The chart's pod and container security contexts are PSS-restricted by default. |

---

## Installing the chart

### From the registry

The chart is published to GitHub Container Registry as an OCI artifact. This is
the supported install path — no clone, no `helm repo add`, and every version is
immutable once published.

```bash
# The newest published version, and the Sim release (appVersion) it installs
helm show chart oci://ghcr.io/simstudioai/charts/sim | grep -E '^(version|appVersion):'

# Every published version (or `helm search repo sim/sim --versions` after adding the Helm repository below)
crane ls ghcr.io/simstudioai/charts/sim
```

Always pass `--version`. Without it Helm resolves to the newest published
version at install time, which makes the same command produce different
deployments on different days. Every example in this README uses the
`$CHART_VERSION` set in the [TL;DR](#tldr).

### Air-gapped installs

Every image a chart version can render is listed in its packaged `images.yaml` (also attached to its [`helm-chart-<version>`](https://github.com/simstudioai/sim/releases?q=helm-chart&expanded=true) GitHub release). See [Air-gapped installs](https://docs.sim.ai/platform/self-hosting/kubernetes#air-gapped-installs) for the mirror commands.

### From the Helm repository or a checkout

`helm repo add sim https://charts.sim.ai` and install `sim/sim` with the same `--version` and values; chart signatures are attached to the OCI artifact only. From a checkout, install `./helm/sim` without `--version`. Run `helm template` with your values first to review what will be applied.

### Validate the install

```bash
# Reuses the secrets generated in the TL;DR
helm install sim oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" --dry-run --debug \
  --namespace simstudio \
  --values my-values.yaml \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
  --set app.env.API_ENCRYPTION_KEY="$API_ENCRYPTION_KEY" \
  --set app.env.INTERNAL_API_SECRET="$INTERNAL_API_SECRET" \
  --set app.env.CRON_SECRET="$CRON_SECRET" \
  --set postgresql.auth.password="$POSTGRES_PASSWORD"
```

### Test the install

```bash
helm test sim --namespace simstudio --logs --timeout 10m
```

See [Verify your install](https://docs.sim.ai/platform/self-hosting/verify) for what the test pods check and how to read the report.

---

## Verifying the chart

Published charts carry Sigstore keyless signatures and SLSA build-provenance attestations; verify them with cosign 3.0 or later as described in [Verify the chart](https://docs.sim.ai/platform/self-hosting/security#verify-the-chart).

## Upgrading

```bash
helm upgrade sim oci://ghcr.io/simstudioai/charts/sim --version <chart-version> --namespace simstudio --values my-values.yaml
```

Read [Upgrading to 1.25.x](#upgrading-to-125x) first; notes for older charts are in [CHANGELOG.md](CHANGELOG.md).

---

## Uninstalling

```bash
helm uninstall sim --namespace simstudio
```

**The PostgreSQL PVCs are not deleted by `helm uninstall`** (they come from StatefulSet volume claim templates). The Ollama PVC is a chart-managed resource, so `helm uninstall` deletes it along with its downloaded models. If you want to wipe the remaining data too:

```bash
# WARNING: this destroys all remaining PostgreSQL data. The second selector term
# spares shared-storage PVCs kept with helm.sh/resource-policy=keep when
# upgrading past chart 1.13; drop it to delete those too.
kubectl delete pvc --namespace simstudio \
  -l 'app.kubernetes.io/instance=sim,sim.ai/volume-type!=shared-storage'

# Or list and delete by name
kubectl get pvc --namespace simstudio
kubectl delete pvc <pvc-name> --namespace simstudio

# Then delete the namespace if you're done with it
kubectl delete namespace simstudio
```

---

## Examples

Pre-built values files for common scenarios live in [`helm/sim/examples/`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples). Each file has a header explaining when to use it and any prerequisites. They are **not** part of the packaged chart, so fetch the one you want at a release tag rather than expecting it locally.

| File | When to use |
|---|---|
| `values-development.yaml` | Local dev / `kind` / `minikube`. Minimal resources, no TLS. |
| `values-production.yaml` | Generic production: HA, network policy, autoscaling. |
| `values-aws.yaml` | EKS — EBS GP3 storage, ALB ingress, IRSA-friendly. |
| `values-aws-bedrock.yaml` | Layer on `values-aws.yaml` — every model call on AWS Bedrock with an IRSA role, GovCloud-ready. |
| `values-aws-marketplace.yaml` | EKS from the AWS Marketplace listing — Sim's images only, RDS + ElastiCache, Enterprise from the Marketplace license. |
| `values-gcp.yaml` | GKE — Persistent Disk storage, GCP managed certs, Workload Identity. |
| `values-azure.yaml` | AKS — managed-csi storage, an Ingress controller (set `ingress.className`), GPU node pools. |
| `values-external-db.yaml` | Production with a managed PostgreSQL (RDS, Cloud SQL, Azure DB). |
| `values-external-secrets.yaml` | Sync secrets from Vault / AWS SM / Azure KV / GCP SM via External Secrets Operator. |
| `values-existing-secret.yaml` | GitOps / Sealed Secrets / SOPS — reference pre-created Kubernetes Secrets. |
| `values-copilot.yaml` | Enables the Mothership + its PostgreSQL StatefulSet. |

Use one with:

```bash
# The example as of your chart version's release tag
curl -fsSLO "https://raw.githubusercontent.com/simstudioai/sim/helm-chart-${CHART_VERSION}/helm/sim/examples/values-production.yaml"

helm install sim oci://ghcr.io/simstudioai/charts/sim \
  --version "$CHART_VERSION" \
  --namespace simstudio --create-namespace \
  --values values-production.yaml \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
  --set app.env.API_ENCRYPTION_KEY="$API_ENCRYPTION_KEY" \
  --set app.env.INTERNAL_API_SECRET="$INTERNAL_API_SECRET" \
  --set app.env.CRON_SECRET="$CRON_SECRET" \
  --set postgresql.auth.password="$POSTGRES_PASSWORD"
```

### AWS Marketplace

The AWS Marketplace listing ships this chart with `values-aws-marketplace.yaml` as its defaults
and every image pointed at the AWS Marketplace registry. It needs your own Amazon RDS for
PostgreSQL 17 and Amazon ElastiCache: [`aws-marketplace-prerequisites.yaml`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples/aws-marketplace-prerequisites.yaml)
is a CloudFormation template that creates both, plus the IAM role the chart's ServiceAccount
uses to check your Marketplace license in AWS License Manager. While that license is active the
Enterprise suite is on; without it Sim runs as the open-source core.

---

## Parameters

Rather than maintain a hand-curated parameter table (which would drift), read the canonical sources:

```bash
# Print all values with comments and defaults
helm show values oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION"
```

The JSON Schema that `helm install` validates your values against ships inside
the chart as `values.schema.json`; read it in the
[repository](https://github.com/simstudioai/sim/blob/main/helm/sim/values.schema.json)
or extract it from a pulled chart with `helm pull --untar`.

`values.yaml` is heavily commented; each top-level section explains what it controls and which sub-keys are required vs optional. For per-cloud examples and idiomatic overrides, see `examples/`.

---

## Production checklist and secrets

Before production, work through the [pre-launch checklist](https://docs.sim.ai/platform/self-hosting/security#pre-launch-checklist) and choose a [secret strategy](https://docs.sim.ai/platform/self-hosting/kubernetes#secret-stores): an existing Kubernetes Secret or the External Secrets Operator. See `examples/values-existing-secret.yaml` and `examples/values-external-secrets.yaml`.

---

## Persistence

PostgreSQL and Ollama use PersistentVolumeClaims. The PostgreSQL PVCs (from StatefulSet volume claim templates) **survive `helm uninstall`**; the Ollama PVC does not, so `helm uninstall` deletes it and its downloaded models. See [Uninstalling](#uninstalling) for full cleanup.

| Component | Default size | Access mode | Storage class |
|---|---|---|---|
| `postgresql` | 10Gi | `ReadWriteOnce` | `global.storageClass` |
| `copilot.postgresql` | 10Gi | `ReadWriteOnce` | `global.storageClass` |
| `ollama` | 100Gi | `ReadWriteOnce` | `global.storageClass` |

For production, use a `StorageClass` with `reclaimPolicy: Retain` on database volumes.

---

## Security

The chart applies [Pod Security Standards `restricted`](https://kubernetes.io/docs/concepts/security/pod-security-standards/) defaults to every workload except the NVIDIA device plugin (`ollama.gpu.enabled`), which runs as root with host paths to register GPUs with the kubelet; it keeps `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, and `seccompProfile.type: RuntimeDefault`:

* `runAsNonRoot: true`
* `allowPrivilegeEscalation: false`
* `capabilities.drop: [ALL]`
* `seccompProfile.type: RuntimeDefault`

User-supplied `securityContext` values are merged with the defaults — your values win, but you don't have to repeat the defaults.

Other security features:

* `automountServiceAccountToken: false` on the ServiceAccount and every pod, except the app pod when `sandbox.kubernetes.enabled=true` (it manages sandbox pods through the Kubernetes API).
* Every value in `app.env` and `realtime.env` is written to a chart-managed Secret and mounted via `envFrom: secretRef`, not inlined on the container spec. The exception is `app.secrets.existingSecret` mode: the chart cannot write to your Secret, so a non-empty `app.env` or `realtime.env` value is inlined on the container as an override. Two categories are inlined on the container instead: chart-computed values (`DATABASE_URL`, `SOCKET_SERVER_URL`, `OLLAMA_URL`, `PII_URL`, `BETTER_AUTH_URL` from `NEXT_PUBLIC_APP_URL`, and `NEXT_PUBLIC_SOCKET_URL` for a separate realtime ingress host, each only when you have not set it) and operational defaults under `app.envDefaults` / `realtime.envDefaults` (rate limits, timeouts, IVM tunables, feature-flag defaults, the `http://localhost:3000` `NEXT_PUBLIC_APP_URL` fallback). Operational defaults are non-sensitive by design — moving them out of `app.env` keeps the Secret small and means External Secrets Operator users only have to map the keys they actually set, not every chart default. A **non-empty** value placed in `app.env` wins over the same key in `app.envDefaults` (the template skips the inline default when an override exists). An **empty** value does not — to remove a key rather than change it, see [Removing an inherited env key](#removing-an-inherited-env-key). Likewise, under External Secrets a key mapped in `externalSecrets.remoteRefs.app` wins, and in `app.secrets.existingSecret` mode no `envDefaults` are inlined (put overrides in `app.env`).
* Optional `networkPolicy.enabled=true` enforces east-west isolation and blocks cloud metadata endpoints in egress.

---

## Removing an inherited env key

To remove a key the chart (or an older values file) sets, override it with `null` — [Helm's documented way](https://helm.sh/docs/chart_template_guide/values_files/) to delete a default key:

```yaml
app:
  envDefaults:
    FREE_TABLES_LIMIT: null
    FREE_TABLE_ROWS_LIMIT: null
```

Or on the CLI: `--set app.envDefaults.FREE_TABLES_LIMIT=null`.

**Null the key in every layer that sets it.** `null` deletes the key from the map you null, not from the pod — so if a key is set in both `app.env` and `app.envDefaults`, nulling only the `app.env` entry makes the inline `envDefaults` value apply again and the variable stays on the pod. The same holds for `realtime.env` / `realtime.envDefaults`. Under ESO there is a third source: a key mapped in `externalSecrets.remoteRefs.app` keeps being synced into the Secret regardless of `app.env`, so remove that mapping too. Rendering the manifest (below) is the reliable way to confirm the key is actually gone.

**Setting the key to `""` instead does not remove it.** Every key under `app.env` in `values.yaml` ships as a `""` placeholder, so the templates have to treat an empty string as "the operator said nothing" — if they did not, the two placeholders that collide with a real `app.envDefaults` value (`NEXT_PUBLIC_APP_URL`, `EMAIL_VERIFICATION_ENABLED`) would blank themselves out on every default install. An empty entry is a silent no-op; `null` is the deletion.

With the chart-managed Secret (the default), nulling a key the application cannot start without (`BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `INTERNAL_API_SECRET`, or `CRON_SECRET` with `cronjobs.enabled=true`) fails at template time with the existing required-secret error rather than at runtime. In `existingSecret` mode the chart skips that validation entirely — those values come from your pre-created Secret, which the chart cannot read — so a null there renders successfully and the key is simply absent from `app.env`. Under ESO the key must still be mapped in `externalSecrets.remoteRefs.app`, which is validated at template time.

> **Caveats.** `null` deletion does not take effect under `helm upgrade --reuse-values` ([helm#30765](https://github.com/helm/helm/issues/30765)) — pass your full values with `-f`, or use `--reset-then-reuse-values` (Helm ≥ 3.14).
>
> On **Argo CD**, put the `null` in `spec.source.helm.valueFiles` or the `values` string. Argo CD strips nulls from the structured `valuesObject` field ([argo-cd#16312](https://github.com/argoproj/argo-cd/issues/16312), [#19781](https://github.com/argoproj/argo-cd/issues/19781)), so a null written there silently does nothing.

The common case is a free-tier cap inherited from a chart release older than the one that stopped presetting them, which shipped `FREE_TABLES_LIMIT: "3"` and `FREE_TABLE_ROWS_LIMIT: "1000"` under `app.envDefaults`. With billing disabled, Sim reads an unset limit as unlimited, so nulling these lifts the cap. Verify before rolling out:

```bash
helm template sim oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" -f values.yaml | grep -A1 FREE_TABLE   # expect no output
```

---

## Autoscaling

```yaml
autoscaling:
  enabled: true
  minReplicas: 2
  maxReplicas: 20
  targetCPUUtilizationPercentage: 70
  targetMemoryUtilizationPercentage: 80
```

When `autoscaling.enabled=true`, the chart omits `spec.replicas` from the Deployment so the HPA owns replica count. Requires `metrics-server` in the cluster. The realtime Deployment gets the same HPA unless `autoscaling.realtime.enabled=false` — realtime bridges cross-pod collaboration events through Redis, which every install has (bundled, or your `REDIS_URL`).

---

## PII redaction and troubleshooting

`pii.enabled: true` deploys the Presidio service and wires `PII_URL`; automatic redaction also needs an in-cluster `INTERNAL_API_BASE_URL`. See [PII redaction](https://docs.sim.ai/platform/self-hosting/security#pii-redaction) and [Troubleshooting](https://docs.sim.ai/platform/self-hosting/troubleshooting).

---

## Upgrading to 1.25.x

Covers 1.25.0–1.25.29; 1.24.2 is the previous published chart. Notes for older charts are in [CHANGELOG.md](CHANGELOG.md). Check the first four items; every other value from 1.24.2 keeps working, and you can delete the ones this release made redundant.

* **`app.env.ENCRYPTION_KEY` and `API_ENCRYPTION_KEY` must be exactly 64 hex characters**, or the render fails. A key in any other format never encrypted anything, because every encryption with it failed, so replace it with the output of `openssl rand -hex 32`.
* **Realtime needs the app's `ENCRYPTION_KEY`** (1.25.27): it opens workflow secrets sealed at rest (without it, realtime starts and warns, but sealed values do not open). The chart mounts the app Secret on realtime, so an `app.env.ENCRYPTION_KEY` or existingSecret already reaches it; a split deployment must pass the same key, or set `ENCRYPT_WORKFLOW_SECRETS: "false"` on the app, realtime and the migrations container to keep secrets unsealed.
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

---

## Support

* **Docs:** https://docs.sim.ai
* **GitHub:** https://github.com/simstudioai/sim
* **Issues:** https://github.com/simstudioai/sim/issues
* **Slack:** https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA

---

## License

Apache-2.0 © Sim. See [LICENSE](../../LICENSE).
