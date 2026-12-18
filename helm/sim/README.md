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
CHART_VERSION=$(helm show chart oci://ghcr.io/simstudioai/charts/sim | awk '/^version:/ {print $2}')
helm install sim oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION" \
  --namespace simstudio --create-namespace \
  --set app.env.BETTER_AUTH_SECRET="$(openssl rand -hex 32)" \
  --set app.env.ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  --set app.env.API_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  --set app.env.INTERNAL_API_SECRET="$(openssl rand -hex 32)" \
  --set app.env.CRON_SECRET="$(openssl rand -hex 32)" \
  --set postgresql.auth.password="$(openssl rand -hex 24)"
```

That is an evaluation install: the secrets live only in the release. For anything you keep, follow
[Install on Kubernetes](https://docs.sim.ai/platform/self-hosting/kubernetes), which covers pinning,
secret stores, the database, ingress, and air-gapped mirrors. Run
`helm test sim --namespace simstudio --logs --timeout 10m` to [verify the install](https://docs.sim.ai/platform/self-hosting/verify).

Always pass `--version`: chart versions are immutable, and each installs one Sim release (its
`appVersion`). `./helm/sim` from a git checkout carries no release, so its images run the moving
`latest` tag; install the published chart, or pin the app, realtime, and migrations image tags (cron follows the app's).
The same chart is also served as `sim/sim` from `helm repo add sim https://charts.sim.ai`.

---

## Introduction

This chart deploys the Sim platform on a Kubernetes cluster using the Helm package manager. A default install includes:

* **`app`** — the Sim Next.js web application (Deployment).
* **`realtime`** — the WebSocket service for live workflow updates (Deployment).
* **`postgresql`** — an in-cluster `pgvector/pgvector` PostgreSQL (StatefulSet, with a headless Service for stable per-pod DNS).
* **`migrations`** — an init container on the app Deployment that applies database migrations before each app pod starts.
* **`cron`** — one Deployment running the `simstudioai/cron` scheduler, which calls the app's job endpoints (workflow schedules, polling triggers, connector syncs, outbox processing, cleanup) on the schedule in [`docker/crontab`](https://github.com/simstudioai/sim/blob/main/docker/crontab), as Docker Compose does. See [Background jobs](https://docs.sim.ai/platform/self-hosting/background-jobs).
* **`serviceaccount`** — a dedicated ServiceAccount with `automountServiceAccountToken: false`.

Optional components (off by default):

* **`copilot`** — the Mothership, the backend for Chat, plus its own PostgreSQL StatefulSet.
* **`ollama`** — local LLM inference, with optional NVIDIA GPU support.
* **`pii`** — Presidio PII redaction service (analyzer + anonymizer) for the Guardrails PII block and log redaction. See [PII redaction](#pii-redaction-and-troubleshooting).
* **`telemetry`** — OpenTelemetry Collector wired to Jaeger / Prometheus / OTLP backends.
* **`ingress`** — Ingress for the app and realtime services, for an Ingress controller you run (`ingress.className`, or the cluster's default IngressClass).
* **`networkPolicy`** — east-west and egress isolation (blocks cloud metadata endpoints by default).
* **`sandbox.kubernetes`** — runs code sandboxes as pods in a dedicated namespace on this cluster instead of E2B or Daytona, with its RBAC, NetworkPolicies, quota, and Pod Security labels. Requires a VM or gVisor RuntimeClass. See [Sandboxes](https://docs.sim.ai/platform/self-hosting/sandboxes#kubernetes-no-third-party).
* **`hpa`** — HorizontalPodAutoscaler for `app` and `realtime`.
* **`podDisruptionBudget`** — auto-activates when `replicaCount > 1`.

Prerequisites: Kubernetes 1.25+, Helm 3.8+, a default StorageClass with `ReadWriteOnce` for PostgreSQL, and an Ingress controller for public access; see [Install on Kubernetes](https://docs.sim.ai/platform/self-hosting/kubernetes#prerequisites).

---

## Test the install

`helm test sim --namespace simstudio --logs --timeout 10m` runs a connectivity probe and the authenticated self-check. See [Verify your install](https://docs.sim.ai/platform/self-hosting/verify) for what the test pods check and how to read the report.

---

## Verifying the chart

Published charts carry Sigstore keyless signatures and SLSA build-provenance attestations; verify them with cosign 3.0 or later as described in [Verify the chart](https://docs.sim.ai/platform/self-hosting/security#verify-the-chart).

## Upgrading

```bash
helm upgrade sim oci://ghcr.io/simstudioai/charts/sim --version <chart-version> --namespace simstudio --values my-values.yaml
```

Read [Upgrading to 1.26.0](#upgrading-to-1260) first; notes for older charts are in [CHANGELOG.md](CHANGELOG.md).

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

Values files for common setups live in [`helm/sim/examples/`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples); each header says when to use it. They are not in the packaged chart, so fetch the one you want at your chart's `helm-chart-<version>` tag. Secret stores, an external database, and the Mothership are covered by snippets in [Install on Kubernetes](https://docs.sim.ai/platform/self-hosting/kubernetes) and [Chat service](https://docs.sim.ai/platform/self-hosting/chat).

| File | When to use |
|---|---|
| `values-development.yaml` | Local dev / `kind` / `minikube`. Minimal resources, no TLS. |
| `values-aws.yaml` | EKS — EBS GP3 storage, ALB ingress, IRSA. |
| `values-gcp.yaml` | GKE — Persistent Disk storage, GCP managed certs, Workload Identity. |
| `values-azure.yaml` | AKS — managed-csi storage, cert-manager TLS, GPU node pools. |
| `values-aws-marketplace.yaml` | EKS from the AWS Marketplace listing — Sim's images only, RDS + ElastiCache, Enterprise from the Marketplace license. |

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

`values.yaml` is heavily commented; each top-level section explains what it controls and which sub-keys are required vs optional. For per-cloud examples, see `examples/`.

---

## Production checklist and secrets

Before production, work through the [pre-launch checklist](https://docs.sim.ai/platform/self-hosting/security#pre-launch-checklist) and choose a [secret strategy](https://docs.sim.ai/platform/self-hosting/kubernetes#secret-stores): an existing Kubernetes Secret or the External Secrets Operator.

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
* Every value in `app.env` and `realtime.env` is written to a chart-managed Secret and mounted via `envFrom: secretRef`, not inlined on the container spec. The exception is `app.secrets.existingSecret` mode: the chart cannot write to your Secret, so a non-empty `app.env` or `realtime.env` value is inlined on the container as an override. Two categories are inlined on the container instead: chart-computed values (`DATABASE_URL`, `SOCKET_SERVER_URL`, `OLLAMA_URL`, `PII_URL`, `BETTER_AUTH_URL` from `NEXT_PUBLIC_APP_URL`, and `NEXT_PUBLIC_SOCKET_URL` for a separate realtime ingress host, each only when you have not set it) and operational defaults under `app.envDefaults` / `realtime.envDefaults` (rate limits, timeouts, IVM tunables, feature-flag defaults, the `NEXT_PUBLIC_APP_URL` fallback: derived from the ingress, else `http://localhost:3000`). Operational defaults are non-sensitive by design — moving them out of `app.env` keeps the Secret small and means External Secrets Operator users only have to map the keys they actually set, not every chart default. A **non-empty** value placed in `app.env` wins over the same key in `app.envDefaults` (the template skips the inline default when an override exists). An **empty** value does not — to remove a key rather than change it, see [Removing an inherited env key](#removing-an-inherited-env-key). Likewise, under External Secrets a key mapped in `externalSecrets.remoteRefs.app` wins, and in `app.secrets.existingSecret` mode no `envDefaults` are inlined (put overrides in `app.env`).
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

With the chart-managed Secret (the default), nulling a key the application cannot start without (`BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `INTERNAL_API_SECRET`, `API_ENCRYPTION_KEY`, or `CRON_SECRET` with `cron.enabled=true`) fails at template time with the existing required-secret error rather than at runtime. In `existingSecret` mode the chart skips that validation entirely — those values come from your pre-created Secret, which the chart cannot read — so a null there renders successfully and the key is simply absent from `app.env`. Under ESO the key must still be mapped in `externalSecrets.remoteRefs.app`, which is validated at template time.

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

## Upgrading to 1.26.0

Changes since 1.25.29; read the notes of every chart version you cross, the older ones in [CHANGELOG.md](CHANGELOG.md). Run `helm template` with your values first: a values file this release no longer accepts fails there with a message naming what to change, and every other value keeps working.

* **Background jobs run in one Deployment instead of 43 CronJobs.** `<release>-cron` runs the `simstudioai/cron` image (`cron.image`, tagged with the chart's appVersion like the app), which calls the same endpoints on the same schedules as before, from [`docker/crontab`](https://github.com/simstudioai/sim/blob/main/docker/crontab), as Docker Compose does. It no longer starts about 23,000 pods a day. The upgrade deletes the CronJobs and their finished Jobs. A job no longer retries a failed request within the same run; every-minute jobs run again a minute later, and daily ones the next day, as on Compose.
* **`app.env.API_ENCRYPTION_KEY` is required**, as `CRON_SECRET` already is while background jobs run (the default). Without it Sim stores API keys in plain text; without `CRON_SECRET` no background job runs, and the app logs an error at start for either. A release missing one fails the render with `app.env.API_ENCRYPTION_KEY is required` (or the `CRON_SECRET` message): set it to the output of `openssl rand -hex 32`, or under External Secrets map `externalSecrets.remoteRefs.app.API_ENCRYPTION_KEY`. Setting it on an existing install is safe: API keys stored in plain text before keep working, and new ones are encrypted. With `app.secrets.existingSecret`, add the key to your Secret; the chart cannot check it there.
* **Any `cronjobs` value now fails the render.** Delete the block. `cronjobs.enabled: false` becomes `cron.enabled: false`, and `resources`, `podSecurityContext` and `securityContext` move under `cron`. Per-job settings (`cronjobs.jobs.<name>`) are gone: to add, drop or reschedule jobs, paste `docker/crontab` from your release into the new `cron.crontab` and edit it. The cron image follows `app.image.tag`, so a pinned older app gets that release's schedule and no jobs it lacks; set `cron.image.tag` only to pin the scheduler apart from the app. A mirror needs `simstudioai/cron` (listed in `images.yaml`); `curlimages/curl` is now used only by `helm test`.
* **`ingress.className` and `ingressInternal.className` default to empty, and `ingress.annotations` to none.** The Ingress then uses the cluster's default IngressClass and no longer carries `nginx.ingress.kubernetes.io/force-ssl-redirect`. If you relied on the old defaults, set `ingress.className: nginx` and that annotation yourself; drop a `force-ssl-redirect: null` you added to remove it.
* **`NEXT_PUBLIC_APP_URL` follows the ingress when you leave it unset**: `https://<ingress.app.host>` with `ingress.tls.enabled`, `http://` without, instead of failing the render. Set `app.env.NEXT_PUBLIC_APP_URL` yourself when TLS terminates in front of the ingress. Realtime now takes the app's `NEXT_PUBLIC_APP_URL` default, so under External Secrets you can delete `realtime.envDefaults.NEXT_PUBLIC_APP_URL`; a value you keep there still wins.
* **The bundled PostgreSQL defaults to `max_connections` 200 and `shared_buffers` 512MB** (were 1000 and 1280MB, more than its 2Gi memory limit can hold under load). Its pod restarts once. If you raised `postgresql.resources`, raise `postgresql.config` with it.
* **The Mothership's migrations Job is gone.** Each Mothership server start applies pending migrations first, so the Job only repeated that work. `copilot.migrations` values are ignored.
* **Misspelled keys fail the render.** `values.schema.json` now rejects keys it does not know inside the chart's own settings (`app.replicaCont`, `ingress.tls.enable`); environment maps (`app.env`, `app.envDefaults`, `realtime.env`, `copilot.server.env`, ...), `global`, and Kubernetes objects such as probes and security contexts still take anything. Fix or delete the key the error names.
* **An external database password with URL-reserved characters can be used.** Store the full connection URL (password percent-encoded) and set `externalDatabase.existingSecret.urlKey` to its key, or map `externalSecrets.remoteRefs.externalDatabase.url`; the chart then uses it as `DATABASE_URL`. Nothing changes otherwise.
* **The Mothership's PostgreSQL can take its password from a Secret** you create: `copilot.postgresql.auth.existingSecret` (key `POSTGRES_PASSWORD`; letters, digits, `- _ . ~` only, since it goes into `DATABASE_URL` as is).
* **Examples:** `values-production.yaml`, `values-external-db.yaml`, `values-existing-secret.yaml`, `values-external-secrets.yaml`, `values-copilot.yaml`, and `values-aws-bedrock.yaml` were removed in favor of the snippets in the [Kubernetes guide](https://docs.sim.ai/platform/self-hosting/kubernetes); copies you keep still render. The cloud examples serve realtime on the app host under `/socket.io` and set no `NEXT_PUBLIC_SOCKET_URL`.
* **A chart from a git checkout runs the `latest` images** (its committed appVersion), not an old release, and `helm install` warns about it. Published charts are unchanged.

---

## Support

* **Docs:** https://docs.sim.ai
* **GitHub:** https://github.com/simstudioai/sim
* **Issues:** https://github.com/simstudioai/sim/issues
* **Slack:** https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA

---

## License

Apache-2.0 © Sim. See [LICENSE](../../LICENSE).
