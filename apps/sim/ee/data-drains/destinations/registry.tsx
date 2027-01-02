'use client'

import type { ComponentType } from 'react'
import { ChipDropdown, ChipInput, ChipTextarea, SecretInput, Switch } from '@sim/emcn'
import { SettingsField } from '@/components/settings/settings-field'
import { SettingsRow } from '@/components/settings/settings-row'
import type { CreateDataDrainBody } from '@/lib/api/contracts/data-drains'
import type { DestinationType } from '@/ee/data-drains/lib/types'

type DestinationBranch = Pick<
  CreateDataDrainBody,
  'destinationType' | 'destinationConfig' | 'destinationCredentials'
>

interface DestinationFormSpec<TState> {
  readonly displayName: string
  readonly initialState: TState
  readonly FormFields: ComponentType<{
    state: TState
    setState: (state: TState) => void
  }>
  readonly isComplete: (state: TState) => boolean
  readonly toDestinationBranch: (state: TState) => DestinationBranch
}

interface S3State {
  bucket: string
  region: string
  prefix: string
  endpoint: string
  forcePathStyle: boolean
  accessKeyId: string
  secretAccessKey: string
}

const s3FormSpec: DestinationFormSpec<S3State> = {
  displayName: 'Amazon S3',
  initialState: {
    bucket: '',
    region: 'us-east-1',
    prefix: '',
    endpoint: '',
    forcePathStyle: false,
    accessKeyId: '',
    secretAccessKey: '',
  },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsField label='Bucket' htmlFor='drain-s3-bucket' required>
        <ChipInput
          id='drain-s3-bucket'
          aria-required
          value={state.bucket}
          onChange={(e) => setState({ ...state, bucket: e.target.value })}
          placeholder='my-logs-bucket'
        />
      </SettingsField>
      <SettingsField label='Region' htmlFor='drain-s3-region' required>
        <ChipInput
          id='drain-s3-region'
          aria-required
          value={state.region}
          onChange={(e) => setState({ ...state, region: e.target.value })}
          placeholder='us-east-1'
        />
      </SettingsField>
      <SettingsField label='Prefix' htmlFor='drain-s3-prefix'>
        <ChipInput
          id='drain-s3-prefix'
          value={state.prefix}
          onChange={(e) => setState({ ...state, prefix: e.target.value })}
          placeholder='exports/sim'
        />
      </SettingsField>
      <SettingsField label='Endpoint' htmlFor='drain-s3-endpoint' hint='For S3-compatible stores'>
        <ChipInput
          id='drain-s3-endpoint'
          value={state.endpoint}
          onChange={(e) => setState({ ...state, endpoint: e.target.value })}
          placeholder='https://s3.example.com'
        />
      </SettingsField>
      <SettingsRow
        label='Force path style'
        description='For path-style stores such as MinIO and Ceph'
        htmlFor='drain-s3-force-path-style-minio-ceph'
      >
        <Switch
          id='drain-s3-force-path-style-minio-ceph'
          checked={state.forcePathStyle}
          onCheckedChange={(v) => setState({ ...state, forcePathStyle: v })}
        />
      </SettingsRow>
      <SettingsField label='Access key ID' htmlFor='drain-s3-access-key-id' required>
        <SecretInput
          id='drain-s3-access-key-id'
          aria-required
          value={state.accessKeyId}
          onChange={(v) => setState({ ...state, accessKeyId: v })}
          placeholder='AKIA…'
        />
      </SettingsField>
      <SettingsField label='Secret access key' htmlFor='drain-s3-secret-access-key' required>
        <SecretInput
          id='drain-s3-secret-access-key'
          aria-required
          value={state.secretAccessKey}
          onChange={(v) => setState({ ...state, secretAccessKey: v })}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) =>
    s.bucket.length > 0 &&
    s.region.length > 0 &&
    s.accessKeyId.length > 0 &&
    s.secretAccessKey.length > 0,
  toDestinationBranch: (s) => ({
    destinationType: 's3',
    destinationConfig: {
      bucket: s.bucket,
      region: s.region,
      prefix: s.prefix || undefined,
      endpoint: s.endpoint || undefined,
      forcePathStyle: s.forcePathStyle,
    },
    destinationCredentials: {
      accessKeyId: s.accessKeyId,
      secretAccessKey: s.secretAccessKey,
    },
  }),
}

interface GCSState {
  bucket: string
  prefix: string
  serviceAccountJson: string
}

const gcsFormSpec: DestinationFormSpec<GCSState> = {
  displayName: 'Google Cloud Storage',
  initialState: { bucket: '', prefix: '', serviceAccountJson: '' },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsField label='Bucket' htmlFor='drain-gcs-bucket' required>
        <ChipInput
          id='drain-gcs-bucket'
          aria-required
          value={state.bucket}
          onChange={(e) => setState({ ...state, bucket: e.target.value })}
          placeholder='my-logs-bucket'
        />
      </SettingsField>
      <SettingsField label='Prefix' htmlFor='drain-gcs-prefix'>
        <ChipInput
          id='drain-gcs-prefix'
          value={state.prefix}
          onChange={(e) => setState({ ...state, prefix: e.target.value })}
          placeholder='exports/sim'
        />
      </SettingsField>
      <SettingsField
        label='Service account JSON key'
        htmlFor='drain-gcs-service-account-json-key'
        required
      >
        <ChipTextarea
          id='drain-gcs-service-account-json-key'
          aria-required
          value={state.serviceAccountJson}
          onChange={(e) => setState({ ...state, serviceAccountJson: e.target.value })}
          placeholder='{ "type": "service_account", … }'
          rows={6}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) => s.bucket.length >= 3 && s.serviceAccountJson.length > 0,
  toDestinationBranch: (s) => ({
    destinationType: 'gcs',
    destinationConfig: { bucket: s.bucket, prefix: s.prefix || undefined },
    destinationCredentials: { serviceAccountJson: s.serviceAccountJson },
  }),
}

interface AzureBlobState {
  accountName: string
  containerName: string
  prefix: string
  endpointSuffix: string
  accountKey: string
}

const azureBlobFormSpec: DestinationFormSpec<AzureBlobState> = {
  displayName: 'Azure Blob Storage',
  initialState: {
    accountName: '',
    containerName: '',
    prefix: '',
    endpointSuffix: '',
    accountKey: '',
  },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsField label='Account name' htmlFor='drain-azure-blob-account-name' required>
        <ChipInput
          id='drain-azure-blob-account-name'
          aria-required
          value={state.accountName}
          onChange={(e) => setState({ ...state, accountName: e.target.value })}
          placeholder='mystorageaccount'
        />
      </SettingsField>
      <SettingsField label='Container' htmlFor='drain-azure-blob-container' required>
        <ChipInput
          id='drain-azure-blob-container'
          aria-required
          value={state.containerName}
          onChange={(e) => setState({ ...state, containerName: e.target.value })}
          placeholder='sim-exports'
        />
      </SettingsField>
      <SettingsField label='Prefix' htmlFor='drain-azure-blob-prefix'>
        <ChipInput
          id='drain-azure-blob-prefix'
          value={state.prefix}
          onChange={(e) => setState({ ...state, prefix: e.target.value })}
          placeholder='exports/sim'
        />
      </SettingsField>
      <SettingsField label='Endpoint suffix' htmlFor='drain-azure-blob-endpoint-suffix'>
        <ChipInput
          id='drain-azure-blob-endpoint-suffix'
          value={state.endpointSuffix}
          onChange={(e) => setState({ ...state, endpointSuffix: e.target.value })}
          placeholder='blob.core.windows.net'
        />
      </SettingsField>
      <SettingsField label='Account key' htmlFor='drain-azure-blob-account-key' required>
        <SecretInput
          id='drain-azure-blob-account-key'
          aria-required
          value={state.accountKey}
          onChange={(v) => setState({ ...state, accountKey: v })}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) =>
    s.accountName.length >= 3 && s.containerName.length >= 3 && s.accountKey.length === 88,
  toDestinationBranch: (s) => ({
    destinationType: 'azure_blob',
    destinationConfig: {
      accountName: s.accountName,
      containerName: s.containerName,
      prefix: s.prefix || undefined,
      endpointSuffix: s.endpointSuffix || undefined,
    },
    destinationCredentials: { accountKey: s.accountKey },
  }),
}

const DATADOG_SITE_OPTIONS = [
  { value: 'us1', label: 'US1 (datadoghq.com)' },
  { value: 'us3', label: 'US3 (us3.datadoghq.com)' },
  { value: 'us5', label: 'US5 (us5.datadoghq.com)' },
  { value: 'eu1', label: 'EU1 (datadoghq.eu)' },
  { value: 'ap1', label: 'AP1 (ap1.datadoghq.com)' },
  { value: 'ap2', label: 'AP2 (ap2.datadoghq.com)' },
  { value: 'gov', label: 'Gov (ddog-gov.com)' },
] as const

interface DatadogState {
  site: 'us1' | 'us3' | 'us5' | 'eu1' | 'ap1' | 'ap2' | 'gov'
  service: string
  tags: string
  apiKey: string
}

interface SentinelState {
  endpoint: string
  ruleId: string
  streamName: string
  tenantId: string
  clientId: string
  clientSecret: string
}

const SENTINEL_FIELDS = [
  {
    key: 'endpoint',
    label: 'Logs ingestion endpoint',
    placeholder: 'https://my-dcr.eastus-1.ingest.monitor.azure.com',
  },
  { key: 'ruleId', label: 'DCR immutable ID', placeholder: 'dcr-0123456789abcdef0123456789abcdef' },
  { key: 'streamName', label: 'Stream name', placeholder: 'Custom-SimLogs' },
  { key: 'tenantId', label: 'Tenant ID', placeholder: '00000000-0000-0000-0000-000000000000' },
  { key: 'clientId', label: 'Client ID', placeholder: '00000000-0000-0000-0000-000000000000' },
] as const

const sentinelFormSpec: DestinationFormSpec<SentinelState> = {
  displayName: 'Microsoft Sentinel',
  initialState: {
    endpoint: '',
    ruleId: '',
    streamName: 'Custom-SimLogs',
    tenantId: '',
    clientId: '',
    clientSecret: '',
  },
  FormFields: ({ state, setState }) => (
    <>
      {SENTINEL_FIELDS.map(({ key, label, placeholder }) => (
        <SettingsField key={key} label={label} htmlFor={`drain-sentinel-${key}`} required>
          <ChipInput
            id={`drain-sentinel-${key}`}
            aria-required
            value={state[key]}
            onChange={(e) => setState({ ...state, [key]: e.target.value })}
            placeholder={placeholder}
          />
        </SettingsField>
      ))}
      <SettingsField label='Client secret' htmlFor='drain-sentinel-client-secret' required>
        <SecretInput
          id='drain-sentinel-client-secret'
          aria-required
          value={state.clientSecret}
          onChange={(clientSecret) => setState({ ...state, clientSecret })}
        />
      </SettingsField>
      <p className='text-caption text-[var(--text-muted)]'>
        Use an Azure public-cloud DCR with the Sim log schema. Test connection writes a test event
        to the configured table
      </p>
    </>
  ),
  isComplete: (state) => Object.values(state).every((value) => value.trim().length > 0),
  toDestinationBranch: ({ clientSecret, ...config }) => ({
    destinationType: 'sentinel',
    destinationConfig: {
      endpoint: config.endpoint.trim(),
      ruleId: config.ruleId.trim(),
      streamName: config.streamName.trim(),
      tenantId: config.tenantId.trim(),
      clientId: config.clientId.trim(),
    },
    destinationCredentials: { clientSecret: clientSecret.trim() },
  }),
}

const datadogFormSpec: DestinationFormSpec<DatadogState> = {
  displayName: 'Datadog',
  initialState: { site: 'us1', service: '', tags: '', apiKey: '' },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsRow label='Site'>
        <div className='w-45'>
          <ChipDropdown
            aria-label='Site'
            value={state.site}
            onChange={(v) => setState({ ...state, site: v })}
            options={DATADOG_SITE_OPTIONS}
            align='start'
            fullWidth
            matchTriggerWidth={false}
          />
        </div>
      </SettingsRow>
      <SettingsField label='Service' htmlFor='drain-datadog-service'>
        <ChipInput
          id='drain-datadog-service'
          value={state.service}
          onChange={(e) => setState({ ...state, service: e.target.value })}
          placeholder='sim'
        />
      </SettingsField>
      <SettingsField label='Tags' htmlFor='drain-datadog-tags' hint='Comma-separated'>
        <ChipInput
          id='drain-datadog-tags'
          value={state.tags}
          onChange={(e) => setState({ ...state, tags: e.target.value })}
          placeholder='env:prod,team:platform'
        />
      </SettingsField>
      <SettingsField label='API key' htmlFor='drain-datadog-api-key' required>
        <SecretInput
          id='drain-datadog-api-key'
          aria-required
          value={state.apiKey}
          onChange={(v) => setState({ ...state, apiKey: v })}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) => s.apiKey.length > 0,
  toDestinationBranch: (s) => ({
    destinationType: 'datadog',
    destinationConfig: {
      site: s.site,
      service: s.service || undefined,
      tags: s.tags || undefined,
    },
    destinationCredentials: { apiKey: s.apiKey },
  }),
}

interface SplunkState {
  url: string
  index: string
  sourcetype: string
  token: string
}

const splunkFormSpec: DestinationFormSpec<SplunkState> = {
  displayName: 'Splunk',
  initialState: { url: '', index: '', sourcetype: '', token: '' },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsField label='HEC URL' htmlFor='drain-splunk-url' required>
        <ChipInput
          id='drain-splunk-url'
          aria-required
          value={state.url}
          onChange={(e) => setState({ ...state, url: e.target.value })}
          placeholder='https://http-inputs-acme.splunkcloud.com'
        />
      </SettingsField>
      <SettingsField label='Index' htmlFor='drain-splunk-index'>
        <ChipInput
          id='drain-splunk-index'
          value={state.index}
          onChange={(e) => setState({ ...state, index: e.target.value })}
          placeholder="Token's default index"
        />
      </SettingsField>
      <SettingsField label='Source type' htmlFor='drain-splunk-sourcetype'>
        <ChipInput
          id='drain-splunk-sourcetype'
          value={state.sourcetype}
          onChange={(e) => setState({ ...state, sourcetype: e.target.value })}
          placeholder='sim:<source>'
        />
      </SettingsField>
      <SettingsField label='HEC token' htmlFor='drain-splunk-token' required>
        <SecretInput
          id='drain-splunk-token'
          aria-required
          value={state.token}
          onChange={(token) => setState({ ...state, token })}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) => s.url.trim().length > 0 && s.token.trim().length > 0,
  toDestinationBranch: (s) => ({
    destinationType: 'splunk',
    destinationConfig: {
      url: s.url.trim(),
      index: s.index.trim() || undefined,
      sourcetype: s.sourcetype.trim() || undefined,
    },
    destinationCredentials: { token: s.token.trim() },
  }),
}

interface BigQueryState {
  projectId: string
  datasetId: string
  tableId: string
  serviceAccountJson: string
}

const bigqueryFormSpec: DestinationFormSpec<BigQueryState> = {
  displayName: 'Google BigQuery',
  initialState: { projectId: '', datasetId: '', tableId: '', serviceAccountJson: '' },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsField label='Project ID' htmlFor='drain-bigquery-project-id' required>
        <ChipInput
          id='drain-bigquery-project-id'
          aria-required
          value={state.projectId}
          onChange={(e) => setState({ ...state, projectId: e.target.value })}
          placeholder='my-gcp-project'
        />
      </SettingsField>
      <SettingsField label='Dataset' htmlFor='drain-bigquery-dataset' required>
        <ChipInput
          id='drain-bigquery-dataset'
          aria-required
          value={state.datasetId}
          onChange={(e) => setState({ ...state, datasetId: e.target.value })}
          placeholder='sim_drains'
        />
      </SettingsField>
      <SettingsField label='Table' htmlFor='drain-bigquery-table' required>
        <ChipInput
          id='drain-bigquery-table'
          aria-required
          value={state.tableId}
          onChange={(e) => setState({ ...state, tableId: e.target.value })}
          placeholder='workflow_logs'
        />
      </SettingsField>
      <SettingsField
        label='Service account JSON key'
        htmlFor='drain-bigquery-service-account-json-key'
        required
      >
        <ChipTextarea
          id='drain-bigquery-service-account-json-key'
          aria-required
          value={state.serviceAccountJson}
          onChange={(e) => setState({ ...state, serviceAccountJson: e.target.value })}
          placeholder='{ "type": "service_account", … }'
          rows={6}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) =>
    s.projectId.length >= 6 &&
    s.datasetId.length > 0 &&
    s.tableId.length > 0 &&
    s.serviceAccountJson.length > 0,
  toDestinationBranch: (s) => ({
    destinationType: 'bigquery',
    destinationConfig: { projectId: s.projectId, datasetId: s.datasetId, tableId: s.tableId },
    destinationCredentials: { serviceAccountJson: s.serviceAccountJson },
  }),
}

interface SnowflakeState {
  account: string
  user: string
  warehouse: string
  database: string
  schema: string
  table: string
  column: string
  role: string
  privateKey: string
}

const snowflakeFormSpec: DestinationFormSpec<SnowflakeState> = {
  displayName: 'Snowflake',
  initialState: {
    account: '',
    user: '',
    warehouse: '',
    database: '',
    schema: '',
    table: '',
    column: '',
    role: '',
    privateKey: '',
  },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsField
        label='Account identifier'
        htmlFor='drain-snowflake-account-identifier'
        required
      >
        <ChipInput
          id='drain-snowflake-account-identifier'
          aria-required
          value={state.account}
          onChange={(e) => setState({ ...state, account: e.target.value })}
          placeholder='orgname-accountname'
        />
      </SettingsField>
      <SettingsField label='User' htmlFor='drain-snowflake-user' required>
        <ChipInput
          id='drain-snowflake-user'
          aria-required
          value={state.user}
          onChange={(e) => setState({ ...state, user: e.target.value })}
          placeholder='SIM_DRAIN_USER'
        />
      </SettingsField>
      <SettingsField label='Warehouse' htmlFor='drain-snowflake-warehouse' required>
        <ChipInput
          id='drain-snowflake-warehouse'
          aria-required
          value={state.warehouse}
          onChange={(e) => setState({ ...state, warehouse: e.target.value })}
          placeholder='COMPUTE_WH'
        />
      </SettingsField>
      <SettingsField label='Database' htmlFor='drain-snowflake-database' required>
        <ChipInput
          id='drain-snowflake-database'
          aria-required
          value={state.database}
          onChange={(e) => setState({ ...state, database: e.target.value })}
          placeholder='SIM'
        />
      </SettingsField>
      <SettingsField label='Schema' htmlFor='drain-snowflake-schema' required>
        <ChipInput
          id='drain-snowflake-schema'
          aria-required
          value={state.schema}
          onChange={(e) => setState({ ...state, schema: e.target.value })}
          placeholder='PUBLIC'
        />
      </SettingsField>
      <SettingsField label='Table' htmlFor='drain-snowflake-table' required>
        <ChipInput
          id='drain-snowflake-table'
          aria-required
          value={state.table}
          onChange={(e) => setState({ ...state, table: e.target.value })}
          placeholder='WORKFLOW_LOGS'
        />
      </SettingsField>
      <SettingsField label='Column' htmlFor='drain-snowflake-column' hint='Defaults to DATA'>
        <ChipInput
          id='drain-snowflake-column'
          value={state.column}
          onChange={(e) => setState({ ...state, column: e.target.value })}
          placeholder='DATA'
        />
      </SettingsField>
      <SettingsField label='Role' htmlFor='drain-snowflake-role'>
        <ChipInput
          id='drain-snowflake-role'
          value={state.role}
          onChange={(e) => setState({ ...state, role: e.target.value })}
          placeholder='SIM_DRAIN_ROLE'
        />
      </SettingsField>
      <SettingsField
        label='Private key (PEM, PKCS8)'
        htmlFor='drain-snowflake-private-key-pem-pkcs8'
        required
      >
        <ChipTextarea
          id='drain-snowflake-private-key-pem-pkcs8'
          aria-required
          value={state.privateKey}
          onChange={(e) => setState({ ...state, privateKey: e.target.value })}
          placeholder='-----BEGIN PRIVATE KEY-----'
          rows={6}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) =>
    s.account.length >= 3 &&
    s.user.length > 0 &&
    s.warehouse.length > 0 &&
    s.database.length > 0 &&
    s.schema.length > 0 &&
    s.table.length > 0 &&
    s.privateKey.length > 0,
  toDestinationBranch: (s) => ({
    destinationType: 'snowflake',
    destinationConfig: {
      account: s.account,
      user: s.user,
      warehouse: s.warehouse,
      database: s.database,
      schema: s.schema,
      table: s.table,
      column: s.column || undefined,
      role: s.role || undefined,
    },
    destinationCredentials: { privateKey: s.privateKey },
  }),
}

interface WebhookState {
  url: string
  signatureHeader: string
  signingSecret: string
  bearerToken: string
}

const webhookFormSpec: DestinationFormSpec<WebhookState> = {
  displayName: 'HTTPS webhook',
  initialState: { url: '', signatureHeader: '', signingSecret: '', bearerToken: '' },
  FormFields: ({ state, setState }) => (
    <>
      <SettingsField label='URL' htmlFor='drain-webhook-url' required>
        <ChipInput
          id='drain-webhook-url'
          aria-required
          value={state.url}
          onChange={(e) => setState({ ...state, url: e.target.value })}
          placeholder='https://example.com/sim-drain'
        />
      </SettingsField>
      <SettingsField label='Signature header' htmlFor='drain-webhook-signature-header'>
        <ChipInput
          id='drain-webhook-signature-header'
          value={state.signatureHeader}
          onChange={(e) => setState({ ...state, signatureHeader: e.target.value })}
          placeholder='X-Sim-Signature'
        />
      </SettingsField>
      <SettingsField label='Signing secret' htmlFor='drain-webhook-signing-secret' required>
        <SecretInput
          id='drain-webhook-signing-secret'
          aria-required
          value={state.signingSecret}
          onChange={(v) => setState({ ...state, signingSecret: v })}
          placeholder='At least 32 characters'
        />
      </SettingsField>
      <SettingsField label='Bearer token' htmlFor='drain-webhook-bearer-token'>
        <SecretInput
          id='drain-webhook-bearer-token'
          value={state.bearerToken}
          onChange={(v) => setState({ ...state, bearerToken: v })}
        />
      </SettingsField>
    </>
  ),
  isComplete: (s) => s.url.length > 0 && s.signingSecret.length >= 32,
  toDestinationBranch: (s) => ({
    destinationType: 'webhook',
    destinationConfig: {
      url: s.url,
      signatureHeader: s.signatureHeader || undefined,
    },
    destinationCredentials: {
      signingSecret: s.signingSecret,
      bearerToken: s.bearerToken || undefined,
    },
  }),
}

/**
 * Client-side mirror of `DESTINATION_REGISTRY`. The settings page selects a
 * spec by `destinationType` and never branches on the literal — adding a new
 * destination is one entry here plus one in the server-side registry.
 */
export const DESTINATION_FORM_REGISTRY: Record<DestinationType, DestinationFormSpec<unknown>> = {
  s3: s3FormSpec as DestinationFormSpec<unknown>,
  gcs: gcsFormSpec as DestinationFormSpec<unknown>,
  azure_blob: azureBlobFormSpec as DestinationFormSpec<unknown>,
  sentinel: sentinelFormSpec as DestinationFormSpec<unknown>,
  datadog: datadogFormSpec as DestinationFormSpec<unknown>,
  splunk: splunkFormSpec as DestinationFormSpec<unknown>,
  bigquery: bigqueryFormSpec as DestinationFormSpec<unknown>,
  snowflake: snowflakeFormSpec as DestinationFormSpec<unknown>,
  webhook: webhookFormSpec as DestinationFormSpec<unknown>,
}
