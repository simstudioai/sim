# Sim Helm Chart

Deploy [Sim](https://sim.ai) — the open-source AI workspace where teams build, deploy, and manage AI agents — on Kubernetes. The full installation guide is at [docs.sim.ai](https://docs.sim.ai/platform/self-hosting/kubernetes).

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
  --namespace sim --create-namespace \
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
* **`postgresql`** — an in-cluster `pgvector/pgvector` Postgres (StatefulSet, with a headless Service for stable per-pod DNS).
* **`migrations`** — an init container on the app Deployment that applies database migrations before each app pod starts.
* **`cronjobs`** — the scheduled jobs: workflow schedules, polling triggers, connector syncs, outbox processing, and cleanup. Each job's purpose is its `description` in `values.yaml`; see [Background jobs](https://docs.sim.ai/platform/self-hosting/background-jobs).
* **`serviceaccount`** — a dedicated ServiceAccount with `automountServiceAccountToken: false`.

Optional components (off by default):

* **`copilot`** — the Sim Copilot service plus its own Postgres StatefulSet.
* **`ollama`** — local LLM inference, with optional NVIDIA GPU support.
* **`pii`** — Presidio PII redaction service (analyzer + anonymizer) for the Guardrails PII block and log redaction. See [PII redaction](#pii-redaction-and-troubleshooting).
* **`telemetry`** — OpenTelemetry Collector wired to Jaeger / Prometheus / OTLP backends.
* **`ingress`** — NGINX-style Ingress for the app and realtime services.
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
| StorageClass | A default StorageClass that supports `ReadWriteOnce` PVCs (for Postgres, Ollama). Set `global.storageClass` to pick a non-default class. |
| Ingress controller | Only if `ingress.enabled=true`. The chart's defaults assume `nginx`. |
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
helm install sim oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" --dry-run --debug \
  --values my-values.yaml \
  --set app.env.BETTER_AUTH_SECRET=$(openssl rand -hex 16) \
  --set app.env.ENCRYPTION_KEY=$(openssl rand -hex 32) \
  --set app.env.INTERNAL_API_SECRET=$(openssl rand -hex 16) \
  --set app.env.CRON_SECRET=$(openssl rand -hex 16) \
  --set postgresql.auth.password=$(openssl rand -base64 12 | tr -d '/+=')
```

### Test the install

```bash
helm test sim --namespace sim --logs --timeout 10m
```

Two test pods run. One checks the app and realtime Services answer. The other
calls the app's `/api/cron/self-check` with `CRON_SECRET` and passes only when
the database answers and is migrated, Redis answers, realtime is healthy (when
enabled), and, with `sandbox.kubernetes.enabled`, a sandbox runs user code
confined: as the sandbox user, with no cloud metadata credentials or Kubernetes
API, and no reach into the app, its data stores, or another sandbox. The reach
checks fail where the network plugin does not enforce NetworkPolicy. `--logs`
prints the JSON report (each check with pass, fail, warn, or skip); the pods stay
until the next `helm test`. Keep `--timeout 10m`: the self-check retries for up
to a minute and its request can take five and a half (`tests.selfCheck.timeoutSeconds`,
330), past helm's 5-minute default. On a cold cluster where each sandbox needs a
new node, such as EKS Auto Mode with Nitro Sandboxes, expect several minutes.

The self-check skips, and passes, when `CRON_SECRET` is not in the app Secret or
the app image has no self-check endpoint. Disable it with
`tests.selfCheck.enabled=false`, or all test pods with `tests.enabled=false`.

---

## Verifying the chart

Published charts carry Sigstore keyless signatures and SLSA build-provenance attestations; verify them with cosign 3.0 or later as described in [Verify the chart](https://docs.sim.ai/platform/self-hosting/security#verify-the-chart).

## Upgrading

```bash
helm upgrade sim oci://ghcr.io/simstudioai/charts/sim --version <chart-version> --namespace sim --values my-values.yaml
```

---

## Uninstalling

```bash
helm uninstall sim --namespace sim
```

**The Postgres PVCs are not deleted by `helm uninstall`** (they come from StatefulSet volume claim templates). The Ollama PVC is a chart-managed resource, so `helm uninstall` deletes it along with its downloaded models. If you want to wipe the remaining data too:

```bash
# WARNING: this destroys all remaining Postgres data. The second selector term
# spares shared-storage PVCs kept with helm.sh/resource-policy=keep when
# upgrading past chart 1.13; drop it to delete those too.
kubectl delete pvc --namespace sim \
  -l 'app.kubernetes.io/instance=sim,sim.ai/volume-type!=shared-storage'

# Or list and delete by name
kubectl get pvc --namespace sim
kubectl delete pvc <pvc-name> --namespace sim

# Then delete the namespace if you're done with it
kubectl delete namespace sim
```

---

## Examples

Pre-built values files for common scenarios live in [`helm/sim/examples/`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples). Each file has a header explaining when to use it and any prerequisites. They are **not** part of the packaged chart, so fetch the one you want at a release tag rather than expecting it locally.

| File | When to use |
|---|---|
| `values-development.yaml` | Local dev / `kind` / `minikube`. Minimal resources, no TLS. |
| `values-production.yaml` | Generic production: HA, network policy, autoscaling. |
| `values-aws.yaml` | EKS — EBS GP3 storage, ALB ingress, IRSA-friendly. |
| `values-aws-marketplace.yaml` | EKS from the AWS Marketplace listing — Sim's images only, RDS + ElastiCache, Enterprise from the Marketplace license. |
| `values-gcp.yaml` | GKE — Persistent Disk storage, GCP managed certs, Workload Identity. |
| `values-azure.yaml` | AKS — managed-csi storage, NGINX ingress, GPU node pools. |
| `values-external-db.yaml` | Production with a managed Postgres (RDS, Cloud SQL, Azure DB). |
| `values-external-secrets.yaml` | Sync secrets from Vault / AWS SM / Azure KV / GCP SM via External Secrets Operator. |
| `values-existing-secret.yaml` | GitOps / Sealed Secrets / SOPS — reference pre-created Kubernetes Secrets. |
| `values-copilot.yaml` | Enables the Copilot service + its Postgres StatefulSet. |

Use one with:

```bash
# The example as of your chart version's release tag
curl -fsSLO "https://raw.githubusercontent.com/simstudioai/sim/helm-chart-${CHART_VERSION}/helm/sim/examples/values-production.yaml"

helm install sim oci://ghcr.io/simstudioai/charts/sim \
  --version "$CHART_VERSION" \
  --namespace sim --create-namespace \
  --values values-production.yaml \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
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

This chart is intentionally configurable. Rather than maintain a hand-curated parameter table (which would drift), read the canonical sources:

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

Postgres and Ollama use PersistentVolumeClaims. The Postgres PVCs (from StatefulSet volume claim templates) **survive `helm uninstall`**; the Ollama PVC does not, so `helm uninstall` deletes it and its downloaded models. See [Uninstalling](#uninstalling) for full cleanup.

| Component | Default size | Access mode | Storage class |
|---|---|---|---|
| `postgresql` | 10Gi | `ReadWriteOnce` | `global.storageClass` |
| `copilot.postgresql` | 10Gi | `ReadWriteOnce` | `global.storageClass` |
| `ollama` | 100Gi | `ReadWriteOnce` | `global.storageClass` |

For production, use a `StorageClass` with `reclaimPolicy: Retain` on database volumes.

---

## Security

The chart applies [Pod Security Standards `restricted`](https://kubernetes.io/docs/concepts/security/pod-security-standards/) defaults to every workload:

* `runAsNonRoot: true`
* `allowPrivilegeEscalation: false`
* `capabilities.drop: [ALL]`
* `seccompProfile.type: RuntimeDefault`

User-supplied `securityContext` values are merged with the defaults — your values win, but you don't have to repeat the defaults.

Other security features:

* `automountServiceAccountToken: false` on the ServiceAccount **and** every pod.
* Every value in `app.env` and `realtime.env` is written to a chart-managed Secret and mounted via `envFrom: secretRef` — no values are inlined on the container spec. This eliminates a sensitivity classifier (no static list of "secret" keys to maintain) and ensures new provider keys can never accidentally leak into pod manifests. Two categories are inlined on the container instead: chart-computed values (`DATABASE_URL`, `SOCKET_SERVER_URL`, `OLLAMA_URL`, `PII_URL`, `BETTER_AUTH_URL` from `NEXT_PUBLIC_APP_URL`, and `NEXT_PUBLIC_SOCKET_URL` for a separate realtime ingress host, each only when you have not set it) and operational defaults under `app.envDefaults` / `realtime.envDefaults` (rate limits, timeouts, IVM tunables, feature-flag defaults, the `http://localhost:3000` `NEXT_PUBLIC_APP_URL` fallback). Operational defaults are non-sensitive by design — moving them out of `app.env` keeps the Secret small and means External Secrets Operator users only have to map the keys they actually set, not every chart default. A **non-empty** value placed in `app.env` wins over the same key in `app.envDefaults` (the template skips the inline default when an override exists). An **empty** value does not — to remove a key rather than change it, see [Removing an inherited env key](#removing-an-inherited-env-key). Likewise, under External Secrets a key mapped in `externalSecrets.remoteRefs.app` wins, and in `app.secrets.existingSecret` mode no `envDefaults` are inlined (put overrides in `app.env`).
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

**Setting the key to `""` instead does not remove it.** Every key under `app.env` in `values.yaml` ships as a `""` placeholder, so the templates have to treat an empty string as "the operator said nothing" — if they did not, the three placeholders that collide with a real `app.envDefaults` value (`NEXT_PUBLIC_APP_URL`, `VERTEX_LOCATION`, `EMAIL_VERIFICATION_ENABLED`) would blank themselves out on every default install. An empty entry is a silent no-op; `null` is the deletion.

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

## Upgrading to 1.25.7

Covers 1.25.0–1.25.7; 1.24.2 is the previous published chart. Check the first three items; every other value from 1.24.2 keeps working, and you can delete the ones this release made redundant.

* **`app.env.ENCRYPTION_KEY` and `API_ENCRYPTION_KEY` must be exactly 64 hex characters**, or the render fails. A key in any other format never encrypted anything, because every encryption with it failed, so replace it with the output of `openssl rand -hex 32`.
* **`app.env.INTERNAL_API_SECRET` must be at least 32 characters when realtime is enabled**, or the render fails. Realtime already refused to start with a shorter one.
* **On/off settings now also read `yes`, `on`, `no`, and `off`**, in any case and trimmed. A value one of these settings used to ignore now takes effect: `EMAIL_PASSWORD_SIGNUP_ENABLED: "no"` turns email/password and OTP sign-in off, `DISABLE_REGISTRATION: "yes"` closes sign-up, and `DISABLE_AUTH: "yes"` turns authentication off. Before upgrading, search your values and Secrets for those words and set what you mean as `true` or `false`.
* **`OLLAMA_URL` is no longer set to `http://localhost:11434` when you leave it empty.** Nothing answers there inside the pod; it only made the app treat unknown model names as Ollama models. `ollama.enabled` and an explicit `app.env.OLLAMA_URL` are unchanged.
* **Storage needs two buckets on S3, and on Azure two containers.** Knowledge base, deployed chat, Chat attachment, profile picture, OpenGraph image, and workspace logo files now use `S3_BUCKET_NAME` or `AZURE_STORAGE_CONTAINER_NAME` when their own is unset, instead of failing to store. Only execution files still need their own: `S3_EXECUTION_FILES_BUCKET_NAME`, or on Azure the container `sim-execution-files` unless `AZURE_STORAGE_EXECUTION_FILES_CONTAINER_NAME` names another. GCS uses one bucket for everything. Buckets you already set keep being used. The fallback is in the app release this chart installs: if you pin an older app image, keep its per-type bucket settings.
* **`BETTER_AUTH_URL` is no longer read, and realtime's `ALLOWED_ORIGINS` is redundant.** Auth and realtime use `NEXT_PUBLIC_APP_URL`, and realtime trusts `app.env.TRUSTED_ORIGINS` like the app. `ALLOWED_ORIGINS` is still read. If you pin a realtime image older than this chart with `app.secrets.existingSecret`, keep `BETTER_AUTH_URL` in that Secret: older realtime images refuse to start without it, and the chart sets it only when it manages the Secret.
* **`app.env.ANTHROPIC_API_KEY_1`–`_3` are gone from `values.yaml`.** Only sim.ai reads them; a self-hosted app never did.
* **GovCloud: Bedrock follows `AWS_REGION`** when `AWS_BEDROCK_REGION` is unset, instead of `us-east-1`.
* **The bundled PostgreSQL pod restarts once on this upgrade**, and from now on whenever its rendered `postgresql.conf` changes (a `postgresql.config` value, or turning `postgresql.tls.enabled` on or off), so the new settings take effect. Before, a config change waited for a manual restart. A new or renewed TLS certificate is still loaded on the pod's next restart.
* **Cron job containers run with a read-only root filesystem.** They only run `curl`; set `cronjobs.securityContext.readOnlyRootFilesystem: false` to opt out.
* **`helm test` pods fall back to `global.imagePullSecrets`** when `tests.image.pullSecrets` is empty.

---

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

* **`helm test` runs the authenticated self-check, and `tests.image` is now `curlimages/curl:8.5.0`.** Drop a `busybox` override of `tests.image`, and always run `helm test` with `--timeout 10m`: the self-check can outlast helm's 5-minute default. See [Test the install](#test-the-install).
* **Air-gapped mirrors: `images.yaml` adds `pause` and the `copilot-sandbox-*` images, and `busybox` is gone.** Mirror from the published chart's copy, which also lists the sandbox images its appVersion runs.
* **Each scheduled job has a `description` in `values.yaml`.** No action.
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

## Support

* **Docs:** https://docs.sim.ai
* **GitHub:** https://github.com/simstudioai/sim
* **Issues:** https://github.com/simstudioai/sim/issues
* **Slack:** https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA

---

## License

Apache-2.0 © Sim. See [LICENSE](../../LICENSE).
