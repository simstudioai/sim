# Sim Helm Chart

Deploy [Sim](https://sim.ai) — the open-source AI workspace where teams build, deploy, and manage AI agents — on Kubernetes.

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
export INTERNAL_API_SECRET=$(openssl rand -hex 32)
export CRON_SECRET=$(openssl rand -hex 32)
export POSTGRES_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=')

# Pin the newest published chart version; record it for upgrades
export CHART_VERSION=$(helm show chart oci://ghcr.io/simstudioai/charts/sim | awk '/^version:/ {print $2}')

# Install from the registry
helm install sim oci://ghcr.io/simstudioai/charts/sim \
  --version "$CHART_VERSION" \
  --namespace sim --create-namespace \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
  --set app.env.INTERNAL_API_SECRET="$INTERNAL_API_SECRET" \
  --set app.env.CRON_SECRET="$CRON_SECRET" \
  --set postgresql.auth.password="$POSTGRES_PASSWORD"
```

After install, follow the on-screen `NOTES.txt` to reach the app.

---

## Introduction

This chart deploys the Sim platform on a Kubernetes cluster using the Helm package manager. A default install includes:

* **`app`** — the Sim Next.js web application (Deployment).
* **`realtime`** — the WebSocket service for live workflow updates (Deployment).
* **`postgresql`** — an in-cluster `pgvector/pgvector` Postgres (StatefulSet, with a headless Service for stable per-pod DNS).
* **`migrations`** — an init container on the app Deployment that applies database migrations before each app pod starts.
* **`cronjobs`** — scheduled jobs for workflow schedule execution, inbox/calendar/drive polling (Gmail, Outlook, Calendar, Drive, Sheets, IMAP, RSS), workspace event and HubSpot webhook polling, outbox processing, subscription renewal, billing-seat and inbox-entitlement reconciliation, time-pause/resume polling, data drains, and connector syncs.
* **`serviceaccount`** — a dedicated ServiceAccount with `automountServiceAccountToken: false`.

Optional components (off by default):

* **`copilot`** — the Sim Copilot service plus its own Postgres StatefulSet.
* **`ollama`** — local LLM inference, with optional NVIDIA GPU support.
* **`pii`** — Presidio PII redaction service (analyzer + anonymizer) for the Guardrails PII block and log redaction. See [PII redaction](#pii-redaction).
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

## Generate required secrets

Sim will not start without these. Generate them once and feed them via `--set`, an existing Kubernetes Secret, or External Secrets Operator.

```bash
# Application secrets (32 bytes hex each)
openssl rand -hex 32   # BETTER_AUTH_SECRET    - signs auth JWTs
openssl rand -hex 32   # ENCRYPTION_KEY        - encrypts sensitive env vars
openssl rand -hex 32   # INTERNAL_API_SECRET   - service-to-service auth
openssl rand -hex 32   # CRON_SECRET           - required if cronjobs.enabled (default true)
openssl rand -hex 32   # API_ENCRYPTION_KEY    - optional; encrypts user API keys at rest

# Postgres password
openssl rand -base64 24 | tr -d '/+='
```

If you set `app.secrets.existingSecret.enabled=true` and point at a pre-created Secret, you do **not** also pass these via `--set` — pick one path.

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

# $CHART_VERSION is set in the TL;DR; to pin another version, export it as one listed above
helm install sim oci://ghcr.io/simstudioai/charts/sim \
  --version "$CHART_VERSION" \
  --namespace sim --create-namespace \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
  --set app.env.INTERNAL_API_SECRET="$INTERNAL_API_SECRET" \
  --set app.env.CRON_SECRET="$CRON_SECRET" \
  --set postgresql.auth.password="$POSTGRES_PASSWORD"
```

Always pass `--version`. Without it Helm resolves to the newest published
version at install time, which makes the same command produce different
deployments on different days. Every example in this README uses the
`$CHART_VERSION` set in the [TL;DR](#tldr).

### Air-gapped installs

To mirror the chart into an internal registry — the usual requirement for an
air-gapped or internal-only cluster:

```bash
helm pull oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION"
helm push "sim-${CHART_VERSION}.tgz" oci://registry.internal.example.com/charts
```

Every container image that version can render is listed in its `images.yaml`,
packaged inside the chart. It is also attached to the chart's GitHub release
([`helm-chart-<version>`](https://github.com/simstudioai/sim/releases?q=helm-chart&expanded=true))
for review without Helm; charts published before that asset existed carry it
only in the package. Use the copy from the version you install: the publish job
regenerates it with that chart's `appVersion`, so the first-party tags in the
checked-in [`images.yaml`](./images.yaml) may name an older release than any
published chart.

Each entry pairs the reference to pull from (`source`) with the path the chart
pulls once redirected (`mirror`). With [crane](https://github.com/google/go-containerregistry/blob/main/cmd/crane/README.md)
and [yq](https://github.com/mikefarah/yq):

```bash
REGISTRY=registry.internal.example.com
tar -xzOf "sim-${CHART_VERSION}.tgz" sim/images.yaml > images.yaml
yq -r '.images[] | .source + " " + .mirror' images.yaml |
  while read -r source mirror; do
    crane copy "$source" "${REGISTRY}/${mirror}"
  done
```

`crane copy` keeps every architecture and the original digests. Then install
with `global.imageRegistry=$REGISTRY` and `global.useRegistryForAllImages=true`,
and pin each image's `digest` to what your mirror resolved. The published
chart's `images.yaml` lists the sandbox images for its appVersion (the copy in
this repository leaves them out, since their tags change with every sandbox
image rebuild). Skip the `simstudioai/copilot*` images (enterprise) and the
`simstudioai/sandbox-*` and `pause` images (the Kubernetes sandbox provider) if
you do not use them. The
Mothership's entries carry the placeholder tag `main-REPLACE`: substitute the
`main-<commit>` tag from its release notes before copying; the header of
`images.yaml` explains both, and the one image whose mirror path differs.

### From the Helm repository

The chart is also published to a classic Helm repository, for clusters and
tooling that consume `helm repo add` rather than OCI.

```bash
helm repo add sim https://charts.sim.ai
helm repo update

helm install sim sim/sim \
  --version "$CHART_VERSION" \
  --namespace sim --create-namespace \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
  --set app.env.INTERNAL_API_SECRET="$INTERNAL_API_SECRET" \
  --set app.env.CRON_SECRET="$CRON_SECRET" \
  --set postgresql.auth.password="$POSTGRES_PASSWORD"
```

Both paths serve the same chart. Prefer OCI where you can: the signature and
provenance described in [Verifying the chart](#verifying-the-chart) are attached
to the OCI artifact, and `helm repo add` has no equivalent.

### From a checkout

```bash
helm install sim ./helm/sim \
  --namespace sim --create-namespace \
  --set app.env.BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
  --set app.env.ENCRYPTION_KEY="$ENCRYPTION_KEY" \
  --set app.env.INTERNAL_API_SECRET="$INTERNAL_API_SECRET" \
  --set app.env.CRON_SECRET="$CRON_SECRET" \
  --set postgresql.auth.password="$POSTGRES_PASSWORD"
```

The remaining examples in this README use the OCI reference. If you are working
from a checkout, substitute `./helm/sim` and drop `--version` — the commands are
otherwise identical.

### With a values file

```bash
helm install sim oci://ghcr.io/simstudioai/charts/sim \
  --version "$CHART_VERSION" \
  --namespace sim --create-namespace \
  --values my-values.yaml
```

Run `helm template oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" --values my-values.yaml | less` first to
see what will be applied.

### Validate the install

```bash
helm install sim oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" --dry-run --debug \
  --values my-values.yaml \
  --set app.env.BETTER_AUTH_SECRET=$(openssl rand -hex 16) \
  --set app.env.ENCRYPTION_KEY=$(openssl rand -hex 16) \
  --set app.env.INTERNAL_API_SECRET=$(openssl rand -hex 16) \
  --set app.env.CRON_SECRET=$(openssl rand -hex 16) \
  --set postgresql.auth.password=$(openssl rand -base64 12 | tr -d '/+=')
```

### Test the install

```bash
helm test sim --namespace sim --logs --timeout 10m
```

Two test pods run, both from the `curlimages/curl` image the cron jobs already
use. The first checks the app and realtime Services answer. The second calls
the app's `/api/cron/self-check` with `CRON_SECRET` and passes only when every
check does: the database answers, its migrations match the app image, Redis
answers, realtime is healthy (when enabled), and, with
`sandbox.kubernetes.enabled`, a sandbox runs user code confined. The sandbox
check starts two sandbox pods and proves user code runs as the sandbox user,
gets no cloud metadata credentials, gets no authorized Kubernetes API, and cannot
reach the app pod, a private database or Redis address, or the other sandbox's
agent (which the app itself just reached, so the refusal is the policy's). That
last one fails on a cluster whose network plugin does not enforce
NetworkPolicy. `--logs` prints the report: one line per check with `pass`,
`fail`, `warn`, or `skip` and a short reason. The test pods stay until the next
`helm test` replaces them, so `kubectl logs` reads them afterwards too.

The self-check passes as skipped when `CRON_SECRET` is not in the app Secret,
and when the app image predates the endpoint (`tests.selfCheck.requireEndpoint:
true` fails instead). Disable it with `tests.selfCheck.enabled=false`, or all
test pods with `tests.enabled=false`. With `networkPolicy.enabled`, the app and
realtime policies admit the test pods (label
`simstudio.ai/component-group: helm-test`) while `tests.enabled` is true.

---

## Verifying the chart

Every published version is signed with [Sigstore](https://www.sigstore.dev/)
keyless signing and carries a SLSA build-provenance attestation, both stored in
the registry next to the chart so they survive a mirror.

```bash
# The signature: proves this chart was signed by a GitHub Actions run in this repo
cosign verify "ghcr.io/simstudioai/charts/sim:$CHART_VERSION" \
  --certificate-identity-regexp '^https://github.com/simstudioai/sim/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# The provenance: proves which workflow, commit, and runner produced it
gh attestation verify "oci://ghcr.io/simstudioai/charts/sim:$CHART_VERSION" --repo simstudioai/sim
```

There is no GPG `.prov` file — signing is Sigstore-only, so there is no
long-lived private key to hold or rotate. `helm install --verify` expects the
GPG provenance format and will not work; use `cosign verify` above.

> **Requires cosign v3.0 or newer.** Signatures use the Sigstore protobuf bundle format, which cosign v3 writes by default and cosign v2 cannot read. cosign v3.1+ auto-detects both formats.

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

## Production checklist

Before installing in production, confirm each of the following:

* **High availability** — scale `app.replicaCount > 1`, which needs object storage (S3, Azure Blob, or GCS; see `STORAGE_PROVIDER`) or the `app.storage.allowLocalWithReplicas` opt-out. The chart auto-creates a `PodDisruptionBudget` with `maxUnavailable: "25%"`. Set `podDisruptionBudget.minAvailable` instead for a stricter policy.
* **Pinned images** — override `image.tag` (or `image.digest`) with an explicit version. Do not rely on the chart's default tag in production.
* **Secrets management** — provide secrets via External Secrets Operator (ESO) or pre-created Kubernetes Secrets. Never commit secrets to `values.yaml`.
* **TLS / Ingress** — set the `cert-manager.io/cluster-issuer` annotation on the ingress and tune `proxy-body-size` / `proxy-read-timeout` for your workload. See commented examples in `values.yaml`.
* **Network policy egress** — review `networkPolicy.egressExceptCidrs`. Defaults block cloud metadata endpoints (`169.254.169.254/32`, `169.254.170.2/32`); add your cluster's API server CIDR for stronger isolation. Custom egress rules go in `networkPolicy.egress` (a list).

  **Every datastore you run outside the chart needs its own egress rule.** The default policy allows HTTPS (443) plus the bundled Postgres and Redis by pod selector — nothing else on a non-443 port. So a managed Postgres, a managed Redis, or any `REDIS_URL` you supply through a Secret is reachable only if you add a rule for it. This bites hardest when the URL comes from a Secret, because the chart cannot see the host and cannot generate the rule for you:

  ```yaml
  networkPolicy:
    enabled: true
    egress:
      - to:
          - ipBlock:
              cidr: 10.0.0.0/16   # your VPC / managed-service subnet
        ports:
          - protocol: TCP
            port: 6379           # managed Redis
          - protocol: TCP
            port: 5432           # managed Postgres
  ```

  If you would rather not maintain CIDR lists, `networkPolicy.allowExternalEgress: true` drops the port restriction entirely while still blocking the cloud metadata endpoints. It defaults to `false` — this chart is deliberately stricter than the common chart default of unrestricted egress.
* **Network policy ingress** — `networkPolicy.ingressFrom` defaults to `[{}]` (an empty peer selector), which allows ingress traffic from **any pod in the cluster**, not just your ingress controller. This is a deliberate simple default, not a locked-down one. On a shared or multi-tenant cluster, scope it down, e.g. to the ingress-nginx namespace:
  ```yaml
  networkPolicy:
    ingressFrom:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: ingress-nginx
  ```
* **Namespace hardening** — label the install namespace with Pod Security Standards `restricted` enforcement (`pod-security.kubernetes.io/enforce=restricted`). All workloads set `runAsNonRoot`, drop all Linux capabilities, disable privilege escalation, and set `seccompProfile: RuntimeDefault` — the four controls the Restricted profile requires. `readOnlyRootFilesystem` is defaulted on only for the bundled Redis (Postgres/Ollama genuinely need a writable root; the stateless services — `realtime`, `pii`, `copilot` — could tolerate it but aren't pre-wired with a `/tmp` `emptyDir`). If your policy requires it, set `<component>.securityContext.readOnlyRootFilesystem: true` and mount writable `emptyDir` volumes yourself via `extraVolumes`/`extraVolumeMounts`: `/tmp` for every component, plus `/app/apps/sim/.next/cache` and `/app/apps/sim/.next/server/route-cache` for `app`.
* **Env validation** — keys under `app.env`, `realtime.env`, and `copilot.server.env` are passed through to the application and validated at startup. The JSON Schema intentionally does not enforce `additionalProperties: false` (would break custom user envs), so typos like `OPENA_API_KEY` (instead of `OPENAI_API_KEY`) surface as missing-key errors at runtime, not at `helm install` time. Review your env block carefully.
* **Set public URLs** — `app.env.NEXT_PUBLIC_APP_URL` must match your public origin (e.g. `https://sim.example.com`); `BETTER_AUTH_URL` follows it (in `app.secrets.existingSecret` mode set both in the Secret). Leaving it as `localhost` breaks sign-in.

---

## Secrets

The chart supports three ways to provide secrets, in increasing order of production-readiness:

### 1. Inline `--set` (dev / dry-run only)

```bash
helm install sim oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" --set app.env.BETTER_AUTH_SECRET=...
```

Discouraged for production — values land in `helm get values` output.

### 2. Pre-existing Kubernetes Secret

Create the Secret first, then reference it:

```bash
kubectl create secret generic sim-app-secrets --namespace sim \
  --from-literal=BETTER_AUTH_SECRET=$(openssl rand -hex 32) \
  --from-literal=ENCRYPTION_KEY=$(openssl rand -hex 32) \
  --from-literal=INTERNAL_API_SECRET=$(openssl rand -hex 32) \
  --from-literal=CRON_SECRET=$(openssl rand -hex 32)

kubectl create secret generic sim-postgres-secret --namespace sim \
  --from-literal=POSTGRES_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=')
```

```yaml
app:
  secrets:
    existingSecret:
      enabled: true
      name: sim-app-secrets

postgresql:
  auth:
    existingSecret:
      enabled: true
      name: sim-postgres-secret   # must contain the password under the key POSTGRES_PASSWORD
```

See `examples/values-existing-secret.yaml`.

### 3. External Secrets Operator (recommended)

Sync from Azure Key Vault, AWS Secrets Manager, HashiCorp Vault, or GCP Secret Manager. Install ESO once, create a `ClusterSecretStore`, then:

```yaml
externalSecrets:
  enabled: true
  refreshInterval: 1h
  secretStoreRef:
    name: my-secret-store
    kind: ClusterSecretStore
  remoteRefs:
    app:
      BETTER_AUTH_SECRET: sim/app/better-auth-secret
      ENCRYPTION_KEY: sim/app/encryption-key
      INTERNAL_API_SECRET: sim/app/internal-api-secret
    postgresql:
      password: sim/postgresql/password
    # Only needed when copilot.enabled=true and copilot.server.secret.create=true.
    # Every non-empty copilot.server.env key must have a matching entry here —
    # template rendering fails with a clear message naming the missing key otherwise.
    copilot:
      INTERNAL_API_SECRET: sim/copilot/internal-api-secret
      LICENSE_KEY: sim/copilot/license-key
      COPILOT_INBOUND_API_KEY: sim/copilot/inbound-api-key
      SIM_ENDPOINT: sim/copilot/sim-endpoint
      REDIS_URL: sim/copilot/redis-url
      OPENAI_API_KEY: sim/copilot/openai-api-key
```

See `examples/values-external-secrets.yaml`.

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

**Setting the key to `""` instead does not remove it.** Every key under `app.env` in `values.yaml` ships as a `""` placeholder, so the templates have to treat an empty string as "the operator said nothing" — if they did not, the four placeholders that collide with a real `app.envDefaults` value (`NEXT_PUBLIC_APP_URL`, `BETTER_AUTH_URL`, `VERTEX_LOCATION`, `EMAIL_VERIFICATION_ENABLED`) would blank themselves out on every default install. An empty entry is a silent no-op; `null` is the deletion.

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

## PII redaction

Sim can redact personally identifiable information using a [Presidio](https://microsoft.github.io/presidio/) service (analyzer + anonymizer combined into one image listening on port 5001). Enable it with:

```yaml
pii:
  enabled: true
```

When enabled, the chart deploys it as a standalone `<release>-pii` Deployment + Service and **auto-wires** `PII_URL` on the app to the in-cluster service. The service bundles five large spaCy models (en/es/it/pl/fi, ~2.2GB), so the first start takes ~3 minutes while models load — the `startupProbe` allows for this. Size the `pii.resources` for at least ~4Gi memory.

This powers the **Guardrails PII block**, on-demand masking, and PII policies configured under **Settings → Enterprise → Data Retention**. Automatic redaction also requires the app to reach its own masking endpoint:

```yaml
app:
  env:
    # The log-redaction path calls the app's own /api/guardrails/mask-batch,
    # which must be reachable from inside the cluster. Set this to the in-cluster
    # app Service URL (NOT the public ingress, which usually isn't hairpin-reachable).
    INTERNAL_API_BASE_URL: "http://<release>-app.<namespace>.svc.cluster.local:3000"
```

Without a cluster-reachable `INTERNAL_API_BASE_URL` (it falls back to `NEXT_PUBLIC_APP_URL`), the redaction path fails closed — it scrubs affected fields to `[REDACTION_FAILED]` rather than leaking, but redaction won't actually run.

> The PII image is published at `ghcr.io/simstudioai/pii` (multi-arch). If you mirror images into a private registry, retag it alongside the app/realtime/migrations images.

---

## Troubleshooting

### `Error: execution error at (sim/templates/...): app.env.BETTER_AUTH_SECRET is required for production deployment`

You ran `helm install` without setting required secrets. Generate them and pass with `--set`:

```bash
helm install sim oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" \
  --set app.env.BETTER_AUTH_SECRET=$(openssl rand -hex 32) \
  --set app.env.ENCRYPTION_KEY=$(openssl rand -hex 32) \
  --set app.env.INTERNAL_API_SECRET=$(openssl rand -hex 32) \
  --set postgresql.auth.password=$(openssl rand -base64 24 | tr -d '/+=')
```

### App pods stuck in `CrashLoopBackOff`

```bash
kubectl logs --namespace sim deploy/sim-app --tail 200
```

Common causes:

* `NEXT_PUBLIC_APP_URL` still set to `http://localhost:3000` in a clustered deploy → set it to your public origin.
* `DATABASE_URL` not reachable → check the Postgres pod is running and `postgresql.auth.password` matches.
* Missing migration → check `kubectl logs deploy/sim-app -c migrations` (migrations run as an init container on the app pod).

### Image pull errors (`ErrImagePull` / `ImagePullBackOff`)

* You pushed Sim to a private registry but haven't configured pull secrets. Set `global.imagePullSecrets` and `global.imageRegistry`.
* You overrode `image.tag` to a tag that doesn't exist in the registry. `helm get values sim` and verify.

### Postgres pod `Pending`

```bash
kubectl describe pvc --namespace sim
```

Almost always one of:

* No default `StorageClass` → set `global.storageClass`.
* No PV provisioner → install one (e.g. EBS CSI on EKS, `local-path-provisioner` for dev).
* StorageClass exists but doesn't support `ReadWriteOnce` → pick another class.

### Ingress not routing

```bash
kubectl get ingress --namespace sim
kubectl describe ingress --namespace sim
```

* Ingress controller not installed → install `ingress-nginx` or similar.
* `ingress.className` doesn't match your controller → set it to your installed class.
* DNS not pointed at the ingress's external IP / LoadBalancer.

### Get logs from each component

```bash
kubectl --namespace sim logs -f deployment/sim-app
kubectl --namespace sim logs -f deployment/sim-realtime
kubectl --namespace sim logs -f statefulset/sim-postgresql
kubectl --namespace sim logs deploy/sim-app -c migrations
```

---

## Upgrading to 1.22.0

* **`helm test` now proves the install works.** A second test pod calls the app's authenticated `/api/cron/self-check` (see [Test the install](#test-the-install)). Run `helm test` with `--timeout 10m` when the Kubernetes sandbox provider is on: the sandbox check starts two sandbox pods.
* **`tests.image` defaults to `curlimages/curl:8.5.0`**, the image the cron jobs use, instead of `busybox:1.36`. If you pinned `tests.image` to busybox, either drop the override or set it to an image that has `curl`.
* **With `networkPolicy.enabled` and the ingress disabled, `helm test` no longer times out.** The app and realtime policies admit the test pods while `tests.enabled` is true; before, nothing did.
* **`images.yaml` covers the Kubernetes sandbox provider.** It now lists the warm-capacity `pause` image and the Mothership's `copilot-sandbox-shell` and `copilot-sandbox-doc` (with the `main-REPLACE` placeholder), and the published chart's copy also lists the `simstudioai/sandbox-*` images at the tags its appVersion pins.

## Upgrading to 1.21.0

Covers 1.19.0–1.21.0; 1.18.0 is the previous published chart. This release refuses some values earlier charts accepted; run `helm template` with your values before upgrading.

* **Argo CD or `helm template | kubectl apply`: recreate the bundled Postgres StatefulSets once.** Their volume claim labels no longer carry the chart version (Kubernetes forbids changing them, which broke every upgrade). `helm upgrade` and Flux reuse the existing labels and need nothing; tools that render without `lookup` must orphan-delete first, which keeps the pods and PVCs:

  ```bash
  kubectl --namespace sim delete statefulset <release>-postgresql --cascade=orphan
  kubectl --namespace sim delete statefulset <release>-copilot-postgresql --cascade=orphan  # only with copilot.postgresql.enabled
  ```
* **More than one app replica needs object storage.** With `app.replicaCount > 1` or `autoscaling.enabled` and no S3, Azure Blob, or GCS configured, the render fails. Configure one in `app.env` (see `STORAGE_PROVIDER`), mount a ReadWriteMany volume at `/app/apps/sim/uploads`, or set `app.storage.allowLocalWithReplicas=true`.
* **Realtime is served on the app host under `/socket.io`.** `ingress.realtime.host` defaults to `""` (the app host). A separate host keeps working, and the chart sets `NEXT_PUBLIC_SOCKET_URL` to it unless you do (set it yourself in `app.secrets.existingSecret` mode). A `/` realtime path on the app host now fails the render; a copied `sim-ws.local` block is read as the new default.
* **`BETTER_AUTH_URL` defaults to `NEXT_PUBLIC_APP_URL`.** Delete a copied `app.envDefaults.BETTER_AUTH_URL: http://localhost:3000`. In `app.secrets.existingSecret` mode, keep `BETTER_AUTH_URL` in the Secret.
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
