// Sim OTel bootstrap. Sim's half of a mothership trace carries
// `mothership.origin=sim-mothership` and the `sim-mothership:` span-name
// prefix; the worker's half is identified by service.name `mothership-worker`.

import { hostname } from 'node:os'
import type { Attributes, Context, Link, SpanKind } from '@opentelemetry/api'
import { DiagConsoleLogger, DiagLogLevel, diag, TraceFlags, trace } from '@opentelemetry/api'
import type {
  ReadableSpan,
  Sampler,
  SamplingResult,
  Span,
  SpanProcessor,
} from '@opentelemetry/sdk-trace'
import { createLogger } from '@sim/logger'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import { env } from './lib/core/config/env'
import {
  ANONYMOUS_TELEMETRY_ENDPOINT,
  isTelemetryDisabled,
  normalizeOtlpTracesUrl,
  resolveOtlpTarget,
} from './lib/monitoring/otlp'

diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.ERROR)

const logger = createLogger('OTelInstrumentation')

const MOTHERSHIP_ORIGIN = 'sim-mothership' as const
const SPAN_NAME_PREFIX = `${MOTHERSHIP_ORIGIN}: `

const SERVICE_INSTANCE_SLUG = 'sim' as const

const DEFAULT_TELEMETRY_CONFIG = {
  endpoint: ANONYMOUS_TELEMETRY_ENDPOINT,
  serviceName: 'mothership',
  serviceVersion: '0.1.0',
  serverSide: { enabled: true },
  batchSettings: {
    maxQueueSize: 2048,
    maxExportBatchSize: 512,
    scheduledDelayMillis: 5000,
    exportTimeoutMillis: 30000,
  },
}

// Allowlist of span-name prefixes exported from this process.
// Non-mothership code (workflow executor, block runtime, framework
// noise) is dropped. Broaden carefully — `http.` etc. would reopen
// the firehose.
const ALLOWED_SPAN_PREFIXES = ['gen_ai.', 'copilot.', 'sim →', 'sim.', TraceSpan.ToolExecute]

function isBusinessSpan(spanName: string): boolean {
  return ALLOWED_SPAN_PREFIXES.some((prefix) => spanName.startsWith(prefix))
}

// Metrics counterpart to `normalizeOtlpTracesUrl`. Operates on the parsed
// pathname (not a raw string suffix) so query strings and trailing slashes
// don't corrupt the result: swap a `/v1/traces` suffix for `/v1/metrics`,
// otherwise append `/v1/metrics`.
function normalizeOtlpMetricsUrl(url: string): string {
  if (!url) return url
  try {
    const u = new URL(url)
    const path = u.pathname.replace(/\/$/, '')
    if (path.endsWith('/v1/metrics')) return url
    u.pathname = path.endsWith('/v1/traces')
      ? path.replace(/\/v1\/traces$/, '/v1/metrics')
      : `${path}/v1/metrics`
    return u.toString()
  } catch {
    return url
  }
}

// Logs counterpart to `normalizeOtlpMetricsUrl` — same parsed-pathname
// handling, targeting the /v1/logs signal path.
function normalizeOtlpLogsUrl(url: string): string {
  if (!url) return url
  try {
    const u = new URL(url)
    const path = u.pathname.replace(/\/$/, '')
    if (path.endsWith('/v1/logs')) return url
    u.pathname = path.endsWith('/v1/traces')
      ? path.replace(/\/v1\/traces$/, '/v1/logs')
      : `${path}/v1/logs`
    return u.toString()
  } catch {
    return url
  }
}

// deployment.environment in the worker's value space (dev | staging | prod) without
// any new infra env var. Every deployed Sim tier already gets
// APPCONFIG_ENVIRONMENT = the infra env name (dev | staging | production), so we
// reuse it and map production -> prod to match the worker's `OTEL_DEPLOYMENT_ENVIRONMENT`
// (and thus a single Grafana $env filter spans Sim + worker). Returns undefined when
// unset (local dev) so the OTEL_/NODE_ENV fallbacks still apply.
function deploymentEnvFromAppConfig(v: string | undefined): string | undefined {
  if (!v) return undefined
  return v === 'production' ? 'prod' : v
}

// Sampling ratio from env; fallback
// is 100% everywhere. Retention caps cost, not sampling.
function resolveSamplingRatio(_isLocalEndpoint: boolean): number {
  const raw = process.env.TELEMETRY_SAMPLING_RATIO || process.env.OTEL_TRACES_SAMPLER_ARG || ''
  if (raw) {
    const parsed = Number.parseFloat(raw)
    if (Number.isFinite(parsed)) {
      if (parsed <= 0) return 0
      if (parsed >= 1) return 1
      return parsed
    }
  }
  return 1.0
}

// Tags allowed spans with `mothership.origin` and prepends
// `sim-mothership:` to the span name so backends can visually split
// the two halves even when service.name is shared.
class MothershipOriginSpanProcessor implements SpanProcessor {
  onStart(span: Span): void {
    const name = span.name
    if (!isBusinessSpan(name)) {
      return
    }
    span.setAttribute(TraceAttr.MothershipOrigin, MOTHERSHIP_ORIGIN)
    if (!name.startsWith(SPAN_NAME_PREFIX)) {
      span.updateName(`${SPAN_NAME_PREFIX}${name}`)
    }
  }
  onEnd(_span: ReadableSpan): void {}
  shutdown(): Promise<void> {
    return Promise.resolve()
  }
  forceFlush(): Promise<void> {
    return Promise.resolve()
  }
}

async function initializeOpenTelemetry() {
  try {
    if (isTelemetryDisabled()) {
      logger.info('OpenTelemetry disabled via NEXT_TELEMETRY_DISABLED')
      return
    }

    let telemetryConfig
    try {
      telemetryConfig = (await import('./telemetry.config')).default
    } catch {
      telemetryConfig = DEFAULT_TELEMETRY_CONFIG
    }

    const target = resolveOtlpTarget(telemetryConfig.endpoint)
    if (!target) {
      logger.warn(
        'OpenTelemetry disabled: OTLP headers are set but the collector is the anonymous one. Set OTEL_EXPORTER_OTLP_ENDPOINT to your collector',
        {
          headerVariables: [
            'OTEL_EXPORTER_OTLP_HEADERS',
            'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
          ].filter((name) => process.env[name]),
        }
      )
      return
    }
    telemetryConfig = {
      ...telemetryConfig,
      endpoint: target.endpoint,
      serviceName: 'mothership',
    }

    if (telemetryConfig.serverSide?.enabled === false) {
      logger.info('Server-side OpenTelemetry disabled in config')
      return
    }

    logger.info('OpenTelemetry init', {
      endpoint: telemetryConfig.endpoint,
      serviceName: telemetryConfig.serviceName,
      origin: MOTHERSHIP_ORIGIN,
    })

    const { NodeSDK } = await import('@opentelemetry/sdk-node')
    const { defaultResource, resourceFromAttributes } = await import('@opentelemetry/resources')
    const { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION, ATTR_DEPLOYMENT_ENVIRONMENT } = await import(
      '@opentelemetry/semantic-conventions/incubating'
    )
    const { otlpExporterProxyOptions } = await import('@/lib/core/network/proxy-agent.server')
    const exporterProxyOptions = otlpExporterProxyOptions()
    const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-http')
    const { OTLPMetricExporter } = await import('@opentelemetry/exporter-metrics-otlp-http')
    const { PeriodicExportingMetricReader } = await import('@opentelemetry/sdk-metrics')
    const { OTLPLogExporter } = await import('@opentelemetry/exporter-logs-otlp-http')
    const { BatchLogRecordProcessor } = await import('@opentelemetry/sdk-logs')
    const { BatchSpanProcessor, TraceIdRatioBasedSampler, SamplingDecision } = await import(
      '@opentelemetry/sdk-trace'
    )

    // Drops Next framework spans, inherits SAMPLED from business
    // parents, and re-samples business roots fresh (don't delegate to
    // ParentBased — its unsampled-parent path is AlwaysOff by default).
    const createBusinessSpanSampler = (rootRatioSampler: Sampler): Sampler => ({
      shouldSample(
        context: Context,
        traceId: string,
        spanName: string,
        spanKind: SpanKind,
        attributes: Attributes,
        links: Link[]
      ): SamplingResult {
        if (attributes['next.span_type']) {
          return { decision: SamplingDecision.NOT_RECORD }
        }

        const parentSpanContext = trace.getSpanContext(context)
        const parentIsSampled =
          !!parentSpanContext &&
          (parentSpanContext.traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED

        if (parentIsSampled) {
          return { decision: SamplingDecision.RECORD_AND_SAMPLED }
        }

        if (isBusinessSpan(spanName)) {
          return rootRatioSampler.shouldSample(
            context,
            traceId,
            spanName,
            spanKind,
            attributes,
            links
          )
        }

        return { decision: SamplingDecision.NOT_RECORD }
      },
      toString(): string {
        return `BusinessSpanSampler{rootSampler=${rootRatioSampler.toString()}}`
      },
    })

    const otlpHeaders = target.headers
    const exporterUrl = normalizeOtlpTracesUrl(telemetryConfig.endpoint)

    const exporter = new OTLPTraceExporter({
      url: exporterUrl,
      headers: otlpHeaders,
      timeoutMillis: Math.min(telemetryConfig.batchSettings.exportTimeoutMillis, 10000),
      keepAlive: false,
      ...exporterProxyOptions,
    })

    // Surface export failures (BatchSpanProcessor swallows them otherwise).
    const origExport = exporter.export.bind(exporter)
    exporter.export = (spans, resultCallback) => {
      origExport(spans, (result) => {
        if (result?.code !== 0) {
          logger.error('Exporter export failed', {
            endpoint: telemetryConfig.endpoint,
            resultCode: result?.code,
            error: result?.error?.message,
            spanCount: spans.length,
          })
        }
        resultCallback(result)
      })
    }

    const batchProcessor = new BatchSpanProcessor({
      exporter,
      maxQueueSize: telemetryConfig.batchSettings.maxQueueSize,
      maxExportBatchSize: telemetryConfig.batchSettings.maxExportBatchSize,
      scheduledDelayMillis: telemetryConfig.batchSettings.scheduledDelayMillis,
      exportTimeoutMillis: telemetryConfig.batchSettings.exportTimeoutMillis,
    })

    // Metrics (hosted-key counters/histograms) share the trace endpoint and
    // headers — only the signal path differs. Unlike spans these aren't sampled.
    // Neither metrics nor logs go to the anonymous collector, which takes traces only.
    const metricReader = target.anonymous
      ? undefined
      : new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter({
            url: normalizeOtlpMetricsUrl(telemetryConfig.endpoint),
            headers: otlpHeaders,
            timeoutMillis: Math.min(telemetryConfig.batchSettings.exportTimeoutMillis, 10000),
            keepAlive: false,
            ...exporterProxyOptions,
          }),
          exportIntervalMillis: 60000,
        })

    // Logs share the trace endpoint and headers as well (signal path
    // /v1/logs). Every @sim/logger line fans out through the global Logs API
    // (see packages/logger), which the NodeSDK wires to this processor — the
    // stdout JSON lines continue to CloudWatch unchanged.
    const logRecordProcessor = target.anonymous
      ? undefined
      : new BatchLogRecordProcessor({
          exporter: new OTLPLogExporter({
            url: normalizeOtlpLogsUrl(telemetryConfig.endpoint),
            headers: otlpHeaders,
            timeoutMillis: Math.min(telemetryConfig.batchSettings.exportTimeoutMillis, 10000),
            keepAlive: false,
            ...exporterProxyOptions,
          }),
        })

    // Must be unique per process: replicas sharing one instance id collapse
    // into a single Prometheus series, so their independent cumulative
    // counters interleave and corrupt rate()/increase(). The slug keeps Sim
    // distinct from the worker for Jaeger's clock-skew grouping; the hostname (the
    // container id under ECS) makes each replica its own series.
    const serviceInstanceId = `${telemetryConfig.serviceName}-${SERVICE_INSTANCE_SLUG}-${hostname()}`
    const resource = defaultResource().merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: telemetryConfig.serviceName,
        [ATTR_SERVICE_VERSION]: telemetryConfig.serviceVersion,
        // OTEL_ → DEPLOYMENT_ENVIRONMENT → APPCONFIG_ENVIRONMENT (mapped to the
        // worker's value space) → NODE_ENV, so a single $env spans Sim + worker. APPCONFIG_ENVIRONMENT (already set on every
        // deployed tier) is the fix that stops deployed Sim tagging everything
        // "production" via the NODE_ENV fallback — no new infra env var needed.
        [ATTR_DEPLOYMENT_ENVIRONMENT]:
          process.env.OTEL_DEPLOYMENT_ENVIRONMENT ||
          process.env.DEPLOYMENT_ENVIRONMENT ||
          deploymentEnvFromAppConfig(process.env.APPCONFIG_ENVIRONMENT) ||
          env.NODE_ENV ||
          'development',
        [TraceAttr.ServiceNamespace]: 'mothership',
        [TraceAttr.ServiceInstanceId]: serviceInstanceId,
        [TraceAttr.MothershipOrigin]: MOTHERSHIP_ORIGIN,
        [TraceAttr.TelemetrySdkName]: 'opentelemetry',
        [TraceAttr.TelemetrySdkLanguage]: 'nodejs',
        [TraceAttr.TelemetrySdkVersion]: '1.0.0',
      })
    )

    const isLocalEndpoint = /localhost|127\.0\.0\.1/i.test(telemetryConfig.endpoint)
    const samplingRatio = resolveSamplingRatio(isLocalEndpoint)
    const rootRatioSampler = new TraceIdRatioBasedSampler(samplingRatio)
    const sampler = createBusinessSpanSampler(rootRatioSampler)

    logger.info('OpenTelemetry sampler configured', {
      samplingRatio,
      endpoint: telemetryConfig.endpoint,
      origin: MOTHERSHIP_ORIGIN,
    })

    // Origin-prefix must run before batch so the rename/attr is captured.
    const spanProcessors: SpanProcessor[] = [new MothershipOriginSpanProcessor(), batchProcessor]

    const sdk = new NodeSDK({
      resource,
      spanProcessors,
      sampler,
      // Explicit empty lists: left undefined, NodeSDK builds default OTLP exporters from env.
      metricReaders: metricReader ? [metricReader] : [],
      logRecordProcessors: logRecordProcessor ? [logRecordProcessor] : [],
    })

    sdk.start()

    const shutdownOtel = async () => {
      try {
        await sdk.shutdown()
        logger.info('OpenTelemetry SDK shut down successfully')
      } catch (err) {
        logger.error('Error shutting down OpenTelemetry SDK', err)
      }
    }

    process.on('SIGTERM', shutdownOtel)
    process.on('SIGINT', shutdownOtel)

    logger.info('OpenTelemetry instrumentation initialized', {
      serviceName: telemetryConfig.serviceName,
      origin: MOTHERSHIP_ORIGIN,
      samplingRatio,
    })
  } catch (error) {
    logger.error('Failed to initialize OpenTelemetry instrumentation', error)
  }
}

export async function register() {
  // Builds the egress policies from EGRESS_ALLOWED_HOSTS and EGRESS_ALLOWED_IP_RANGES so a
  // malformed entry stops the process here, naming the setting, rather than surfacing as a
  // 500 on whichever request first happens to touch an outbound path.
  const { resolveEgressPolicy } = await import('./lib/core/security/egress/profiles')
  resolveEgressPolicy('requestTarget')

  // Redis is required. Validating REDIS_URL here stops a misconfigured server at boot, naming the
  // setting, instead of failing whichever request first needs Redis. Next.js never runs
  // `register` during `next build`, so the build still works without REDIS_URL.
  const { getConfiguredRedisUrl } = await import('@/lib/core/config/redis')
  getConfiguredRedisUrl()

  const { reportSandboxConfiguration } = await import('@/lib/core/config/env-capabilities.server')
  reportSandboxConfiguration()

  const { reportDeploymentSettings } = await import('@/lib/core/config/deployment-settings-check')
  reportDeploymentSettings(process.env)
  const { reportAllowedModelProviders } = await import('@/providers/allowlist.server')
  reportAllowedModelProviders()

  await initializeOpenTelemetry()

  const { reportAccountTokenSealing } = await import('@sim/db/sealed-text')
  reportAccountTokenSealing()
  const { reportWorkflowSecretSealing } = await import('@sim/db/sealed-json')
  reportWorkflowSecretSealing()

  const deploymentLicense = (await import('@/lib/core/config/env-flags')).getDeploymentLicense()
  if (deploymentLicense?.valid) {
    const { licensee, features, expiresAt } = deploymentLicense.claims
    const log = deploymentLicense.inGrace ? logger.warn : logger.info
    log(
      deploymentLicense.inGrace
        ? 'Sim Enterprise license expired; in grace period'
        : 'Sim Enterprise license active',
      {
        licensee,
        features,
        expiresAt,
      }
    )
  } else if (deploymentLicense) {
    logger.warn('Sim Enterprise license key rejected; licensed features stay off', {
      reason: deploymentLicense.reason,
    })
  }

  const shutdownPostHog = async () => {
    try {
      const { getPostHogClient } = await import('@/lib/posthog/server')
      await getPostHogClient()?.shutdown()
      logger.info('PostHog client shut down successfully')
    } catch (err) {
      logger.error('Error shutting down PostHog client', err)
    }
  }

  process.on('SIGTERM', shutdownPostHog)
  process.on('SIGINT', shutdownPostHog)

  const { startMemoryTelemetry } = await import('./lib/monitoring/memory-telemetry')
  startMemoryTelemetry()

  const { startEventLoopTelemetry } = await import('@/lib/monitoring/event-loop-telemetry')
  startEventLoopTelemetry()

  // Not awaited: the connection is warmed in the background so the first request
  // that needs Redis does not pay the handshake inside its own command deadline,
  // but boot never waits on Redis to serve requests that do not touch it.
  const { warmRedisConnection } = await import('@/lib/core/config/redis')
  void warmRedisConnection()

  const { startSimReceivers } = await import('./lib/mothership/transport/receiver')
  await startSimReceivers()

  const { startServiceUsageReplay } = await import('./lib/mothership/billing/service-delivery')
  startServiceUsageReplay()

  const { startAbandonedRunTakeover } = await import(
    '@/lib/mothership/request/application/abandoned-runs'
  )
  startAbandonedRunTakeover()

  const { startMemberActivityRecorder } = await import('@/lib/organizations/member-activity/record')
  startMemberActivityRecorder()

  const { startContentUseRecorder } = await import('@/lib/content-use/record')
  startContentUseRecorder()
}
