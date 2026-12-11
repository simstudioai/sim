# Sim Helm Chart Changelog

Upgrade notes for chart versions before 1.25, newest first. Notes for the current release
are in [README.md](README.md#upgrading-to-1259).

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

* **`helm test` runs the authenticated self-check, and `tests.image` is now `curlimages/curl:8.5.0`.** Drop a `busybox` override of `tests.image`, and always run `helm test` with `--timeout 10m`: the self-check can outlast helm's 5-minute default. See [Test the install](README.md#test-the-install).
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
