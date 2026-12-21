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

Follow [Upgrades and backups](https://docs.sim.ai/platform/self-hosting/upgrades) and read [CHANGELOG.md](CHANGELOG.md) for every chart version you cross.

## Uninstalling

```bash
helm uninstall sim --namespace simstudio
```

The PostgreSQL volumes (Sim's and the Mothership's) stay after uninstalling. To delete that data too, run this separately. **It permanently deletes it.** The second selector term spares shared-storage PVCs you kept with `helm.sh/resource-policy=keep`.

```bash
kubectl delete pvc --namespace simstudio -l 'app.kubernetes.io/instance=sim,sim.ai/volume-type!=shared-storage'
```

---

## Values reference

`values.yaml` is commented section by section, and the JSON Schema that `helm install` validates against ships in the chart as `values.schema.json` ([in the repository](https://github.com/simstudioai/sim/blob/main/helm/sim/values.schema.json)):

```bash
# Print all values with comments and defaults
helm show values oci://ghcr.io/simstudioai/charts/sim --version "$CHART_VERSION"
```

### Examples

[Cloud example values](https://docs.sim.ai/platform/self-hosting/kubernetes#cloud-example-values) covers the files in [`examples/`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples). `values-aws-marketplace.yaml` is the AWS Marketplace listing's defaults; [`aws-marketplace-prerequisites.yaml`](https://github.com/simstudioai/sim/tree/main/helm/sim/examples/aws-marketplace-prerequisites.yaml) creates the RDS, ElastiCache, and IAM role it needs.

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

See [Security and secrets](https://docs.sim.ai/platform/self-hosting/security#pod-security-standards).

---

## Removing an inherited env key

Override the key with `null`; an empty string does not remove it:

```yaml
app:
  envDefaults:
    SOME_KEY: null
```

**Null the key in every layer that sets it**: `app.env`, `app.envDefaults` (or `realtime.env` / `realtime.envDefaults`), and, under External Secrets, its `externalSecrets.remoteRefs.app` mapping. Check with `helm template` that it is gone.

> **Caveats.** `null` deletion does not take effect under `helm upgrade --reuse-values` ([helm#30765](https://github.com/helm/helm/issues/30765)): pass your full values with `-f`, or use `--reset-then-reuse-values` (Helm 3.14+).
>
> On **Argo CD**, put the `null` in `spec.source.helm.valueFiles` or the `values` string. Argo CD strips nulls from the structured `valuesObject` field ([argo-cd#16312](https://github.com/argoproj/argo-cd/issues/16312), [#19781](https://github.com/argoproj/argo-cd/issues/19781)), so a null written there does nothing.

---

## Support

* **Docs:** https://docs.sim.ai/platform/self-hosting
* **GitHub:** https://github.com/simstudioai/sim
* **Issues:** https://github.com/simstudioai/sim/issues
* **Slack:** https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA

---

## License

Apache-2.0 © Sim. See [LICENSE](../../LICENSE).
