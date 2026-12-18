# Sim Helm chart

Deploy Sim on Kubernetes. The full guide is [Kubernetes](https://docs.sim.ai/platform/self-hosting/kubernetes) in the self-hosting docs; this file is a short reference for the chart itself.

* **Registry:** `oci://ghcr.io/simstudioai/charts/sim`
* **Helm repository:** `https://charts.sim.ai` (`helm repo add sim https://charts.sim.ai`, then `sim/sim`)
* **Chart version:** see `Chart.yaml`. Each version installs one Sim release, its `appVersion`.
* **Kubernetes:** 1.25+, Helm 3.8+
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
helm test sim --namespace simstudio --logs --timeout 10m
```

That is an evaluation install: the secrets live only in the release. For anything you keep, follow
[Kubernetes](https://docs.sim.ai/platform/self-hosting/kubernetes) (pinning, secret stores, the database,
ingress, and air-gapped mirrors), then [Go to production](https://docs.sim.ai/platform/self-hosting/production).

Always pass `--version`: chart versions are immutable. `./helm/sim` from a git checkout carries no release,
so its images run the moving `latest` tag; install the published chart, or pin the app, realtime,
migrations, and cron image tags.

---

## What it deploys

* **`app`**, the Sim web application, with **`migrations`** as an init container that applies database migrations before each app pod starts.
* **`realtime`**, the WebSocket service, served on the app host under `/socket.io`.
* **`postgresql`**, an in-cluster `pgvector/pgvector` PostgreSQL for evaluation. Use a managed database in production (`externalDatabase`).
* **`redis`**, required by the app and realtime. Bundled unless you supply `REDIS_URL`.
* **`cron`**, one Deployment running the `simstudioai/cron` scheduler on the schedule in [`docker/crontab`](https://github.com/simstudioai/sim/blob/main/docker/crontab), as Docker Compose does. See [Background jobs](https://docs.sim.ai/platform/self-hosting/scaling#background-jobs).

Optional, off by default: `ingress` and `ingressInternal`, `networkPolicy`, `autoscaling` (HorizontalPodAutoscaler), `pii` (Presidio), `ollama`, `telemetry` (OpenTelemetry Collector), `copilot` ([your own Mothership](https://docs.sim.ai/platform/enterprise/mothership)), and `sandbox.kubernetes` ([Kubernetes sandboxes](https://docs.sim.ai/platform/self-hosting/kubernetes-sandboxes)). A PodDisruptionBudget turns on with more than one replica.

---

## Upgrading

```bash
helm upgrade sim oci://ghcr.io/simstudioai/charts/sim --version <chart-version> --namespace simstudio --values my-values.yaml
```

Read the notes for every chart version you cross in [CHANGELOG.md](CHANGELOG.md), and the procedure in
[Upgrades and backups](https://docs.sim.ai/platform/self-hosting/upgrades). Pass your full values each time.

## Uninstalling

```bash
helm uninstall sim --namespace simstudio
```

**The PostgreSQL PVCs are not deleted by `helm uninstall`** (they come from StatefulSet volume claim templates). The Ollama PVC is a chart-managed resource, so `helm uninstall` deletes it along with its downloaded models. To wipe the remaining data too:

```bash
# WARNING: this destroys all remaining PostgreSQL data. The second selector term
# spares shared-storage PVCs kept with helm.sh/resource-policy=keep when
# upgrading past chart 1.13; drop it to delete those too.
kubectl delete pvc --namespace simstudio \
  -l 'app.kubernetes.io/instance=sim,sim.ai/volume-type!=shared-storage'
kubectl delete namespace simstudio
```

---

## Values reference

`values.yaml` is commented section by section, and the JSON Schema that `helm install` validates against ships in the chart as `values.schema.json` ([in the repository](https://github.com/simstudioai/sim/blob/main/helm/sim/values.schema.json)):

```bash
# Print all values with comments and defaults
helm show values oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION"
```

### Examples

Values files for common setups live in [`helm/sim/examples/`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples); each header says when to use it. They are not in the packaged chart, so fetch the one you want at your chart's `helm-chart-<version>` tag. Secret stores and an external database are covered in the [Kubernetes guide](https://docs.sim.ai/platform/self-hosting/kubernetes); what each cloud example expects you to create is in [Reference architectures](https://docs.sim.ai/platform/self-hosting/reference-architectures).

| File | When to use |
|---|---|
| `values-development.yaml` | Local dev / `kind` / `minikube`. Minimal resources, no TLS. |
| `values-aws.yaml` | EKS — EBS GP3 storage, ALB ingress, IRSA. |
| `values-gcp.yaml` | GKE — Persistent Disk storage, GCP managed certs, Workload Identity. |
| `values-azure.yaml` | AKS — managed-csi storage, cert-manager TLS, GPU node pools. |
| `values-aws-marketplace.yaml` | EKS from the AWS Marketplace listing — Sim's images only, RDS + ElastiCache, Enterprise from the Marketplace license. |

The AWS Marketplace listing ships this chart with `values-aws-marketplace.yaml` as its defaults
and every image pointed at the AWS Marketplace registry. It needs your own Amazon RDS for
PostgreSQL 17 and Amazon ElastiCache: [`aws-marketplace-prerequisites.yaml`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples/aws-marketplace-prerequisites.yaml)
is a CloudFormation template that creates both, plus the IAM role the chart's ServiceAccount
uses to check your Marketplace license in AWS License Manager. While that license is active the
Enterprise suite is on; without it Sim runs as the open-source core.

### Persistence

| Component | Default size | Access mode | Storage class |
|---|---|---|---|
| `postgresql` | 10Gi | `ReadWriteOnce` | `global.storageClass` |
| `copilot.postgresql` | 10Gi | `ReadWriteOnce` | `global.storageClass` |
| `ollama` | 100Gi | `ReadWriteOnce` | `global.storageClass` |

For production, use a `StorageClass` with `reclaimPolicy: Retain` on database volumes.

### Where env values go

* Every value in `app.env` and `realtime.env` is written to a chart-managed Secret and mounted via `envFrom: secretRef`, not inlined on the container spec. In `app.secrets.existingSecret` mode the chart cannot write to your Secret, so a non-empty `app.env` or `realtime.env` value is inlined on the container as an override.
* Chart-computed values (`DATABASE_URL`, `SOCKET_SERVER_URL`, `OLLAMA_URL`, `PII_URL`, `BETTER_AUTH_URL` from `NEXT_PUBLIC_APP_URL`, and `NEXT_PUBLIC_SOCKET_URL` for a separate realtime ingress host) are inlined, each only when you have not set it.
* Operational defaults live under `app.envDefaults` / `realtime.envDefaults` (rate limits, timeouts, IVM tunables, feature-flag defaults, and the `NEXT_PUBLIC_APP_URL` fallback: derived from the ingress, else `http://localhost:3000`). They are non-sensitive, so External Secrets users map only the keys they set. A **non-empty** value in `app.env` wins over the same key in `app.envDefaults`; an **empty** one does not (see below). Under External Secrets a key mapped in `externalSecrets.remoteRefs.app` wins, and in existingSecret mode no `envDefaults` are inlined.

### Security defaults

Every workload except the NVIDIA device plugin (`ollama.gpu.enabled`) runs with [Pod Security Standards `restricted`](https://kubernetes.io/docs/concepts/security/pod-security-standards/) settings: `runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, and `seccompProfile.type: RuntimeDefault`. Your `securityContext` values are merged with these. `automountServiceAccountToken` is `false` on the ServiceAccount and every pod, except the app pod when `sandbox.kubernetes.enabled=true`. See [Security and secrets](https://docs.sim.ai/platform/self-hosting/security), including how to [verify the chart's signature](https://docs.sim.ai/platform/self-hosting/security#verify-the-chart).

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

## Support

* **Docs:** https://docs.sim.ai/platform/self-hosting
* **GitHub:** https://github.com/simstudioai/sim
* **Issues:** https://github.com/simstudioai/sim/issues
* **Slack:** https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA

---

## License

Apache-2.0 © Sim. See [LICENSE](../../LICENSE).
