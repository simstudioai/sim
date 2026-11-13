/**
 * Canonical runtime deployment-capability definitions. Keep this module free of application
 * runtime dependencies so setup and diagnostics can consume the rules the app enforces.
 *
 * @packageDocumentation
 */

import { isTruthyEnv } from '@sim/utils/coerce'
import {
  IMMUTABLE_BOXD_SNAPSHOT_REF_ERROR,
  IMMUTABLE_DAYTONA_SNAPSHOT_REF_ERROR,
  IMMUTABLE_E2B_TEMPLATE_REF_ERROR,
  isImmutableBoxdSnapshotRef,
  isImmutableDaytonaSnapshotRef,
  isImmutableE2BTemplateRef,
  isValidSandboxReleaseGeneration,
  type SANDBOX_PROVIDER_IDS,
  SANDBOX_RELEASE_GENERATION_ERROR,
} from '@sim/utils/sandbox-references'
import { DEPLOYMENT_SETTINGS } from './deployment-settings'
import { isMicrosoftCloudId, MICROSOFT_CLOUD_IDS } from './microsoft-clouds'

export type EnvCapabilityValue = string | number | boolean | null | undefined

export type EnvCapabilityValues =
  | ReadonlyMap<string, EnvCapabilityValue>
  | Readonly<Record<string, EnvCapabilityValue>>

type EnvValueValidation =
  | {
      kind: 'integer'
      min?: number
      max?: number
      message: string
    }
  | {
      kind: 'json-object'
      /** `object-array` accepts a JSON array whose every entry is such an object. */
      shape?: 'object' | 'object-array'
      requiredStringFields?: readonly string[]
      message: string
    }
  | {
      kind: 'pattern'
      pattern: RegExp
      message: string
    }
  | {
      kind: 'immutable-e2b-template-ref'
      message: string
    }
  | {
      kind: 'immutable-daytona-snapshot-ref'
      message: string
    }
  | {
      kind: 'immutable-boxd-snapshot-ref'
      message: string
    }
  | {
      kind: 'sandbox-release-generation'
      message: string
    }
  | {
      /** An on value by the shared flag rule, {@link isTruthyEnv}. */
      kind: 'truthy'
      message: string
    }
  | {
      kind: 'url'
      protocols?: readonly string[]
      message: string
    }

export interface EnvFieldRequirement {
  type: 'field'
  key: string
  validation?: EnvValueValidation
}

export interface AllOfRequirement {
  type: 'allOf'
  requirements: readonly EnvRequirement[]
}

export interface AnyOfRequirement {
  type: 'anyOf'
  requirements: readonly EnvRequirement[]
}

type EnvRequirement = EnvFieldRequirement | AllOfRequirement | AnyOfRequirement

type EnvProviderActivation =
  | { mode: 'any-present'; keys: readonly string[] }
  | { mode: 'enabled'; key: string }

interface EnvProviderValidationIssue {
  kind: 'missing' | 'invalid'
  fields: readonly string[]
  message: string
}

export interface EnvProviderDefinition<TId extends string = string> {
  id: TId
  label: string
  activation: EnvProviderActivation
  /**
   * Narrows {@link activation} for a capability whose providers are chosen by
   * something a key-presence check cannot express — knowledge embeddings pick a
   * family from the *value* of `KB_EMBEDDING_MODEL`, so credentials for the
   * other families must not read as configured. Applied on top of activation,
   * never instead of it: a provider still needs its own keys present.
   */
  activeWhen?: (values: EnvCapabilityValues) => boolean
  requires: EnvRequirement
  pairedFields?: readonly (readonly [string, string])[]
  optionalFields?: readonly EnvFieldRequirement[]
  validate?: (values: EnvCapabilityValues) => readonly EnvProviderValidationIssue[]
}

export interface FallbackCapabilityDefinition<
  TId extends string = string,
  TProvider extends EnvProviderDefinition = EnvProviderDefinition,
> {
  strategy: 'fallback'
  id: TId
  label: string
  providers: readonly TProvider[]
}

type EnvDefaultProviderDefinition =
  | { id: string; kind: 'built-in'; label: string }
  | { id: string; kind: 'provider' }

export interface SelectedCapabilityDefinition<
  TId extends string = string,
  TProvider extends EnvProviderDefinition = EnvProviderDefinition,
> {
  strategy: 'selected'
  id: TId
  label: string
  selectorKey?: string
  whenUnset: 'default' | 'first-ready'
  defaultProvider: EnvDefaultProviderDefinition
  providers: readonly TProvider[]
}

export type CapabilityDefinition = FallbackCapabilityDefinition | SelectedCapabilityDefinition

export type DeclaredProviderId<TDefinition extends CapabilityDefinition> =
  TDefinition['providers'][number]['id']

export type ProviderId<TDefinition extends CapabilityDefinition> =
  TDefinition extends SelectedCapabilityDefinition
    ? DeclaredProviderId<TDefinition> | TDefinition['defaultProvider']['id']
    : DeclaredProviderId<TDefinition>

export type FallbackFactories<TDefinition extends FallbackCapabilityDefinition, TProvider> = {
  [TId in DeclaredProviderId<TDefinition>]: () => TProvider | null
}

export type ProviderConfigurationState = 'absent' | 'partial' | 'ready' | 'invalid'

export interface ProviderInspection<TId extends string = string> {
  id: TId
  label: string
  active: boolean
  state: ProviderConfigurationState
  missingFields: readonly string[]
  invalidFields: readonly string[]
  invalidDetails: readonly string[]
}

export interface FallbackCapabilityInspection<TId extends string = string> {
  strategy: 'fallback'
  configured: boolean
  providerIds: readonly TId[]
  providers: readonly ProviderInspection<TId>[]
  error: EnvCapabilityConfigurationError | null
}

export interface SelectedCapabilityInspection<
  TProviderId extends string = string,
  TDeclaredProviderId extends string = TProviderId,
> {
  strategy: 'selected'
  providerId: TProviderId | null
  providers: readonly ProviderInspection<TDeclaredProviderId>[]
  error: EnvCapabilityConfigurationError | null
}

export class EnvCapabilityConfigurationError extends Error {
  constructor(
    readonly capabilityId: string,
    message: string
  ) {
    super(message)
    this.name = 'EnvCapabilityConfigurationError'
  }
}

function readValue(values: EnvCapabilityValues, key: string): EnvCapabilityValue {
  if (values instanceof Map) return values.get(key)
  return (values as Readonly<Record<string, EnvCapabilityValue>>)[key]
}

function hasValue(values: EnvCapabilityValues, key: string): boolean {
  const value = readValue(values, key)
  if (value === undefined || value === null || value === false) return false
  if (typeof value !== 'string') return true
  const normalized = value.trim().toLowerCase()
  return normalized !== '' && normalized !== 'placeholder'
}

function isTruthyValue(values: EnvCapabilityValues, key: string): boolean {
  return isTruthyEnv(readValue(values, key))
}

/** Returns whether an environment field contains a usable configuration value. */
export function hasEnvCapabilityValue(values: EnvCapabilityValues, key: string): boolean {
  return hasValue(values, key)
}

/** Resolves the boolean semantics shared by capability selectors and status reporting. */
export function isTruthyEnvCapabilityValue(values: EnvCapabilityValues, key: string): boolean {
  return isTruthyValue(values, key)
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

export function envField(
  key: string,
  options: Pick<EnvFieldRequirement, 'validation'> = {}
): EnvFieldRequirement {
  return { type: 'field', key, ...options }
}

function allOf(...requirements: readonly EnvRequirement[]): AllOfRequirement {
  return { type: 'allOf', requirements }
}

function anyOf(...requirements: readonly EnvRequirement[]): AnyOfRequirement {
  return { type: 'anyOf', requirements }
}

function requirementKeys(requirement: EnvRequirement): string[] {
  return requirement.type === 'field'
    ? [requirement.key]
    : requirement.requirements.flatMap(requirementKeys)
}

function activationKeys(activation: EnvProviderActivation): readonly string[] {
  return activation.mode === 'enabled' ? [activation.key] : activation.keys
}

function providerKeys(provider: EnvProviderDefinition): string[] {
  return [
    ...activationKeys(provider.activation),
    ...requirementKeys(provider.requires),
    ...(provider.pairedFields ?? []).flat(),
    ...(provider.optionalFields ?? []).map((field) => field.key),
  ]
}

/** Returns every environment field that can affect one provider at runtime. */
export function getProviderFields(provider: EnvProviderDefinition): readonly string[] {
  return unique(providerKeys(provider))
}

function providerIsActive(provider: EnvProviderDefinition, values: EnvCapabilityValues): boolean {
  const activated =
    provider.activation.mode === 'enabled'
      ? isTruthyValue(values, provider.activation.key)
      : provider.activation.keys.some((key) => hasValue(values, key))
  return activated && (provider.activeWhen?.(values) ?? true)
}

function capabilityKeys(definition: CapabilityDefinition): string[] {
  return [
    ...(definition.strategy === 'selected' && definition.selectorKey
      ? [definition.selectorKey]
      : []),
    ...definition.providers.flatMap(providerKeys),
  ]
}

/** Returns every environment field that can affect a capability at runtime. */
export function getCapabilityFields(definition: CapabilityDefinition): readonly string[] {
  return unique(capabilityKeys(definition))
}

function assertRequirementDefinition(
  capabilityId: string,
  providerId: string,
  requirement: EnvRequirement
): void {
  if (requirement.type === 'field') {
    if (!requirement.key) {
      throw new Error(`Capability ${capabilityId} provider ${providerId} has an empty field key`)
    }
    return
  }
  if (requirement.requirements.length === 0) {
    throw new Error(
      `Capability ${capabilityId} provider ${providerId} has an empty ${requirement.type}`
    )
  }
  for (const child of requirement.requirements) {
    assertRequirementDefinition(capabilityId, providerId, child)
  }
}

function assertCapabilityDefinition(definition: CapabilityDefinition): void {
  if (definition.providers.length === 0) {
    throw new Error(`Capability ${definition.id} must declare at least one provider`)
  }

  const providerIds = definition.providers.map((provider) => provider.id)
  if (new Set(providerIds).size !== providerIds.length) {
    throw new Error(`Capability ${definition.id} has duplicate provider ids`)
  }

  if (definition.strategy === 'selected') {
    const defaultIsDeclared = providerIds.includes(definition.defaultProvider.id)
    if (definition.defaultProvider.kind === 'provider' && !defaultIsDeclared) {
      throw new Error(
        `Capability ${definition.id} default provider ${definition.defaultProvider.id} is not declared`
      )
    }
    if (definition.defaultProvider.kind === 'built-in' && defaultIsDeclared) {
      throw new Error(
        `Capability ${definition.id} built-in default ${definition.defaultProvider.id} also appears in providers`
      )
    }
  }

  for (const provider of definition.providers) {
    if (provider.activation.mode === 'any-present' && provider.activation.keys.length === 0) {
      throw new Error(`Capability ${definition.id} provider ${provider.id} has no activation keys`)
    }
    assertRequirementDefinition(definition.id, provider.id, provider.requires)
  }
}

export function defineCapability<const TDefinition extends CapabilityDefinition>(
  definition: TDefinition
): TDefinition {
  assertCapabilityDefinition(definition)
  return definition
}

/** Returns the canonical command for configuring a runtime capability. */
function getCapabilitySetupCommand(definition: CapabilityDefinition): string {
  return `npx sim-setup add ${definition.id}`
}

interface RequirementInspection {
  ready: boolean
  missingFields: readonly string[]
  invalidFields: readonly string[]
  invalidDetails: readonly string[]
}

function isValidEnvCapabilityFieldValue(
  validation: EnvValueValidation,
  value: EnvCapabilityValue
): boolean {
  const serialized = String(value)
  if (validation.kind === 'integer') {
    const number = Number(serialized)
    return (
      Number.isInteger(number) &&
      (validation.min === undefined || number >= validation.min) &&
      (validation.max === undefined || number <= validation.max)
    )
  }
  if (validation.kind === 'json-object') {
    try {
      const parsed: unknown = JSON.parse(serialized)
      const entries = validation.shape === 'object-array' ? parsed : [parsed]
      if (!Array.isArray(entries)) return false
      return entries.every((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
        return (validation.requiredStringFields ?? []).every(
          (field) =>
            field in entry &&
            typeof (entry as Record<string, unknown>)[field] === 'string' &&
            ((entry as Record<string, unknown>)[field] as string).length > 0
        )
      })
    } catch {
      return false
    }
  }
  if (validation.kind === 'pattern') {
    validation.pattern.lastIndex = 0
    return validation.pattern.test(serialized)
  }
  if (validation.kind === 'immutable-e2b-template-ref') {
    return isImmutableE2BTemplateRef(serialized)
  }
  if (validation.kind === 'immutable-daytona-snapshot-ref') {
    return isImmutableDaytonaSnapshotRef(serialized)
  }
  if (validation.kind === 'immutable-boxd-snapshot-ref') {
    return isImmutableBoxdSnapshotRef(serialized)
  }
  if (validation.kind === 'sandbox-release-generation') {
    return isValidSandboxReleaseGeneration(serialized)
  }
  if (validation.kind === 'truthy') {
    return isTruthyEnv(serialized)
  }
  try {
    const parsed = new URL(serialized)
    return !validation.protocols || validation.protocols.includes(parsed.protocol)
  } catch {
    return false
  }
}

function inspectField(
  requirement: EnvFieldRequirement,
  values: EnvCapabilityValues
): RequirementInspection {
  if (!hasValue(values, requirement.key)) {
    return {
      ready: false,
      missingFields: [requirement.key],
      invalidFields: [],
      invalidDetails: [],
    }
  }

  const value = readValue(values, requirement.key)
  const valid = requirement.validation
    ? isValidEnvCapabilityFieldValue(requirement.validation, value)
    : true

  return valid
    ? { ready: true, missingFields: [], invalidFields: [], invalidDetails: [] }
    : {
        ready: false,
        missingFields: [],
        invalidFields: [requirement.key],
        invalidDetails: [`${requirement.key} ${requirement.validation?.message ?? 'is invalid'}`],
      }
}

function inspectRequirement(
  requirement: EnvRequirement,
  values: EnvCapabilityValues
): RequirementInspection {
  if (requirement.type === 'field') return inspectField(requirement, values)

  const inspections = requirement.requirements.map((child) => inspectRequirement(child, values))
  if (requirement.type === 'anyOf') {
    const ready = inspections.find((inspection) => inspection.ready)
    if (ready) return ready
    return inspections.reduce((best, candidate) => {
      const bestIssueCount = best.missingFields.length + best.invalidFields.length
      const candidateIssueCount = candidate.missingFields.length + candidate.invalidFields.length
      return candidateIssueCount < bestIssueCount ? candidate : best
    })
  }

  return {
    ready: inspections.every((inspection) => inspection.ready),
    missingFields: unique(inspections.flatMap((inspection) => inspection.missingFields)),
    invalidFields: unique(inspections.flatMap((inspection) => inspection.invalidFields)),
    invalidDetails: unique(inspections.flatMap((inspection) => inspection.invalidDetails)),
  }
}

function inspectProviderRequirements<const TProvider extends EnvProviderDefinition>(
  provider: TProvider,
  values: EnvCapabilityValues,
  active = true
): ProviderInspection<TProvider['id']> {
  const inspection = inspectRequirement(provider.requires, values)
  const invalidOptionalFields = (provider.optionalFields ?? []).flatMap((field) => {
    if (!hasValue(values, field.key)) return []
    return inspectField(field, values).invalidFields
  })
  const invalidPairs = (provider.pairedFields ?? []).flatMap(([left, right]) =>
    hasValue(values, left) === hasValue(values, right) ? [] : [left, right]
  )
  const customIssues = provider.validate?.(values) ?? []
  const missingFields = unique([
    ...inspection.missingFields,
    ...customIssues
      .filter((customIssue) => customIssue.kind === 'missing')
      .flatMap((customIssue) => customIssue.fields),
  ])
  const invalidFields = unique([
    ...inspection.invalidFields,
    ...invalidOptionalFields,
    ...invalidPairs,
    ...customIssues
      .filter((customIssue) => customIssue.kind === 'invalid')
      .flatMap((customIssue) => customIssue.fields),
  ])
  const invalidDetails = unique([
    ...inspection.invalidDetails,
    ...(provider.optionalFields ?? []).flatMap((field) => {
      if (!hasValue(values, field.key)) return []
      return inspectField(field, values).invalidDetails
    }),
    ...(provider.pairedFields ?? []).flatMap(([left, right]) =>
      hasValue(values, left) === hasValue(values, right)
        ? []
        : [`${left} and ${right} must be set together`]
    ),
    ...customIssues.map((customIssue) => customIssue.message),
  ])
  return {
    id: provider.id,
    label: provider.label,
    active,
    state:
      invalidFields.length > 0
        ? 'invalid'
        : missingFields.length > 0 || !inspection.ready
          ? 'partial'
          : 'ready',
    missingFields,
    invalidFields,
    invalidDetails,
  }
}

function inspectRequiredProvider<const TProvider extends EnvProviderDefinition>(
  provider: TProvider,
  values: EnvCapabilityValues
): ProviderInspection<TProvider['id']> {
  const active = providerIsActive(provider, values)
  const inspection = inspectProviderRequirements(provider, values, active)
  if (active || provider.activation.mode !== 'enabled') return inspection

  return {
    ...inspection,
    state: 'invalid',
    invalidFields: unique([...inspection.invalidFields, provider.activation.key]),
    invalidDetails: unique([
      ...inspection.invalidDetails,
      `${provider.activation.key} must be enabled`,
    ]),
  }
}

function inspectProvider<const TProvider extends EnvProviderDefinition>(
  provider: TProvider,
  values: EnvCapabilityValues
): ProviderInspection<TProvider['id']> {
  const active = providerIsActive(provider, values)
  return active
    ? inspectProviderRequirements(provider, values, true)
    : {
        id: provider.id,
        label: provider.label,
        active: false,
        state: 'absent',
        missingFields: [],
        invalidFields: [],
        invalidDetails: [],
      }
}

function providerProblems(inspection: ProviderInspection): string {
  return [
    inspection.missingFields.length > 0 ? `missing ${inspection.missingFields.join(', ')}` : null,
    inspection.invalidDetails.length > 0
      ? inspection.invalidDetails.join(', ')
      : inspection.invalidFields.length > 0
        ? `invalid ${inspection.invalidFields.join(', ')}`
        : null,
  ]
    .filter(Boolean)
    .join('; ')
}

export function getCapabilityConfigurationError(
  definition: CapabilityDefinition,
  inspections: readonly ProviderInspection[]
): EnvCapabilityConfigurationError | null {
  const broken = inspections.filter(
    (inspection) => inspection.state === 'partial' || inspection.state === 'invalid'
  )
  if (broken.length === 0) return null

  const details = broken.map((inspection) => `${inspection.label}: ${providerProblems(inspection)}`)

  return new EnvCapabilityConfigurationError(
    definition.id,
    `${definition.label} is partially or incorrectly configured (${details.join(' | ')}). Run ${getCapabilitySetupCommand(definition)}.`
  )
}

function replaceProviderInspection<TId extends string>(
  providers: readonly ProviderInspection<TId>[],
  replacement: ProviderInspection<TId>
): ProviderInspection<TId>[] {
  return providers.map((provider) => (provider.id === replacement.id ? replacement : provider))
}

function inspectSelectedCapability<const TDefinition extends SelectedCapabilityDefinition>(
  definition: TDefinition,
  values: EnvCapabilityValues
): SelectedCapabilityInspection<ProviderId<TDefinition>, DeclaredProviderId<TDefinition>> {
  const rawSelector = definition.selectorKey ? readValue(values, definition.selectorKey) : undefined
  const selector =
    definition.selectorKey && hasValue(values, definition.selectorKey)
      ? String(rawSelector).trim().toLowerCase()
      : null
  let providers = definition.providers.map((provider) => inspectProvider(provider, values))
  const known = new Set([
    definition.defaultProvider.id,
    ...definition.providers.map((provider) => provider.id),
  ])

  if (selector && !known.has(selector)) {
    const error = new EnvCapabilityConfigurationError(
      definition.id,
      `Unknown ${definition.selectorKey} "${rawSelector}". Expected one of: ${[...known].join(', ')}`
    )
    return { strategy: 'selected', providerId: null, providers, error }
  }

  if (selector) {
    const selectedDefinition = definition.providers.find((provider) => provider.id === selector)
    if (!selectedDefinition) {
      return {
        strategy: 'selected',
        providerId: definition.defaultProvider.id as ProviderId<TDefinition>,
        providers,
        error: null,
      }
    }
    const active = providerIsActive(selectedDefinition, values)
    const selected =
      !active && selectedDefinition.activation.mode === 'enabled'
        ? inspectProvider(selectedDefinition, values)
        : inspectProviderRequirements(selectedDefinition, values, active)
    providers = replaceProviderInspection(providers, selected)
    const error =
      selected.state === 'ready' ||
      (selected.state === 'absent' && selectedDefinition.activation.mode === 'enabled')
        ? null
        : new EnvCapabilityConfigurationError(
            definition.id,
            `${definition.label} selects ${selector}, but that provider is not configured (${providerProblems(selected)}). Run ${getCapabilitySetupCommand(definition)}.`
          )
    return {
      strategy: 'selected',
      providerId: selector as ProviderId<TDefinition>,
      providers,
      error,
    }
  }

  if (definition.whenUnset === 'default') {
    const defaultDefinition = definition.providers.find(
      (provider) => provider.id === definition.defaultProvider.id
    )
    if (!defaultDefinition) {
      return {
        strategy: 'selected',
        providerId: definition.defaultProvider.id as ProviderId<TDefinition>,
        providers,
        error: null,
      }
    }
    const selected = providers.find((provider) => provider.id === definition.defaultProvider.id)
    return {
      strategy: 'selected',
      providerId: definition.defaultProvider.id as ProviderId<TDefinition>,
      providers,
      error:
        !selected || selected.state === 'ready' || selected.state === 'absent'
          ? null
          : new EnvCapabilityConfigurationError(
              definition.id,
              `${definition.label} selects ${definition.defaultProvider.id}, but that provider is not configured (${providerProblems(selected)}). Run ${getCapabilitySetupCommand(definition)}.`
            ),
    }
  }

  const candidates = providers.filter((provider) => provider.id !== definition.defaultProvider.id)
  for (const candidate of candidates) {
    if (candidate.state === 'ready') {
      return {
        strategy: 'selected',
        providerId: candidate.id as ProviderId<TDefinition>,
        providers,
        error: null,
      }
    }
    if (
      candidate.state === 'invalid' &&
      candidate.missingFields.length === 0 &&
      candidate.invalidFields.length > 0
    ) {
      return {
        strategy: 'selected',
        providerId: candidate.id as ProviderId<TDefinition>,
        providers,
        error: new EnvCapabilityConfigurationError(
          definition.id,
          `${candidate.label} is incorrectly configured (${providerProblems(candidate)}). Run ${getCapabilitySetupCommand(definition)}.`
        ),
      }
    }
  }

  const error = getCapabilityConfigurationError(definition, candidates)
  const broken = candidates.find(
    (provider) => provider.state === 'partial' || provider.state === 'invalid'
  )

  return {
    strategy: 'selected',
    providerId: (broken?.id ?? definition.defaultProvider.id) as ProviderId<TDefinition>,
    providers,
    error,
  }
}

function inspectFallbackCapability<const TDefinition extends FallbackCapabilityDefinition>(
  definition: TDefinition,
  values: EnvCapabilityValues
): FallbackCapabilityInspection<DeclaredProviderId<TDefinition>> {
  const providers = definition.providers.map((provider) => inspectProvider(provider, values))
  const providerIds = providers
    .filter((provider) => provider.state === 'ready')
    .map((provider) => provider.id) as DeclaredProviderId<TDefinition>[]
  const configurationError = getCapabilityConfigurationError(definition, providers)

  return {
    strategy: 'fallback',
    configured: providerIds.length > 0,
    providerIds,
    providers,
    error: providerIds.length === 0 ? configurationError : null,
  }
}

export function inspectCapability<const TDefinition extends SelectedCapabilityDefinition>(
  definition: TDefinition,
  values: EnvCapabilityValues
): SelectedCapabilityInspection<ProviderId<TDefinition>, DeclaredProviderId<TDefinition>>
export function inspectCapability<const TDefinition extends FallbackCapabilityDefinition>(
  definition: TDefinition,
  values: EnvCapabilityValues
): FallbackCapabilityInspection<DeclaredProviderId<TDefinition>>
export function inspectCapability(
  definition: CapabilityDefinition,
  values: EnvCapabilityValues
): SelectedCapabilityInspection | FallbackCapabilityInspection
export function inspectCapability(
  definition: CapabilityDefinition,
  values: EnvCapabilityValues
): SelectedCapabilityInspection | FallbackCapabilityInspection {
  return definition.strategy === 'selected'
    ? inspectSelectedCapability(definition, values)
    : inspectFallbackCapability(definition, values)
}

export function requireCapability<const TDefinition extends SelectedCapabilityDefinition>(
  definition: TDefinition,
  values: EnvCapabilityValues
): Omit<
  SelectedCapabilityInspection<ProviderId<TDefinition>, DeclaredProviderId<TDefinition>>,
  'error' | 'providerId'
> & {
  providerId: ProviderId<TDefinition>
}
export function requireCapability<const TDefinition extends FallbackCapabilityDefinition>(
  definition: TDefinition,
  values: EnvCapabilityValues
): Omit<FallbackCapabilityInspection<DeclaredProviderId<TDefinition>>, 'error'>
export function requireCapability(
  definition: CapabilityDefinition,
  values: EnvCapabilityValues
):
  | (Omit<SelectedCapabilityInspection, 'error' | 'providerId'> & {
      providerId: string
    })
  | Omit<FallbackCapabilityInspection, 'error'> {
  const inspection =
    definition.strategy === 'selected'
      ? inspectSelectedCapability(definition, values)
      : inspectFallbackCapability(definition, values)
  if (inspection.error) throw inspection.error
  if (inspection.strategy === 'selected') {
    const providerId = inspection.providerId
    if (providerId === null) {
      throw new EnvCapabilityConfigurationError(
        definition.id,
        `${definition.label} has no selected provider. Run ${getCapabilitySetupCommand(definition)}.`
      )
    }
    const selected = inspection.providers.find((provider) => provider.id === providerId)
    if (selected && selected.state !== 'ready') {
      const selectedDefinition = definition.providers.find((provider) => provider.id === providerId)
      const strictInspection =
        selected.state === 'absent' && selectedDefinition
          ? inspectRequiredProvider(selectedDefinition, values)
          : selected
      throw new EnvCapabilityConfigurationError(
        definition.id,
        `${definition.label} selects ${providerId}, but that provider is not configured (${providerProblems(strictInspection)}). Run ${getCapabilitySetupCommand(definition)}.`
      )
    }
    return {
      strategy: 'selected',
      providerId,
      providers: inspection.providers,
    }
  }
  if (!inspection.configured) {
    throw new EnvCapabilityConfigurationError(
      definition.id,
      `${definition.label} is not configured. Run ${getCapabilitySetupCommand(definition)}.`
    )
  }
  const { error: _, ...resolution } = inspection
  return resolution
}

function findFieldRequirement(
  requirement: EnvRequirement,
  key: string
): EnvFieldRequirement | null {
  if (requirement.type === 'field') return requirement.key === key ? requirement : null
  for (const child of requirement.requirements) {
    const field = findFieldRequirement(child, key)
    if (field) return field
  }
  return null
}

/** Validates a candidate environment value with the runtime field rule. */
/**
 * Validates one field's input against the provider being configured.
 *
 * `providerId` matters whenever two providers declare the same key with
 * different rules — knowledge embeddings accept different vector widths per
 * family — because without it the first provider declaring the key wins and
 * rejects values that are valid for the one the operator actually chose.
 */
export function validateCapabilityFieldInput(
  definition: CapabilityDefinition,
  key: string,
  value: string,
  providerId?: string
): string | undefined {
  if (!value) return 'required'
  const providers = providerId
    ? definition.providers.filter((provider) => provider.id === providerId)
    : definition.providers
  for (const provider of providers) {
    const field =
      findFieldRequirement(provider.requires, key) ??
      provider.optionalFields?.find((candidate) => candidate.key === key)
    if (!field) continue
    if (!field.validation || isValidEnvCapabilityFieldValue(field.validation, value)) {
      return undefined
    }
    return field.validation.message
  }
  /**
   * A named provider that does not declare the key has nothing to say about it;
   * only a capability that declares it nowhere is a definition error.
   */
  if (providerId) return undefined
  throw new Error(`${definition.label} has no validation definition for ${key}`)
}

export interface WireFallbackOptions<TDefinition extends FallbackCapabilityDefinition, TProvider> {
  definition: TDefinition
  values: EnvCapabilityValues
  factories: FallbackFactories<TDefinition, TProvider>
  shouldFallback?: (error: unknown, providerId: DeclaredProviderId<TDefinition>) => boolean
  onFailure?: (providerId: DeclaredProviderId<TDefinition>, error: unknown) => void
}

export function wireFallback<const TDefinition extends FallbackCapabilityDefinition, TProvider>({
  definition,
  values,
  factories,
  shouldFallback,
  onFailure,
}: WireFallbackOptions<TDefinition, TProvider>) {
  const resolution = inspectCapability(definition, values)
  if (resolution.error) throw resolution.error
  const providers = resolution.providerIds.map((providerId) => {
    const provider = factories[providerId]()
    if (!provider) {
      throw new EnvCapabilityConfigurationError(
        definition.id,
        `${definition.label} provider ${providerId} resolved as ready but its factory returned null`
      )
    }
    return { id: providerId, provider }
  })

  return {
    configured: resolution.configured,
    providerIds: resolution.providerIds,
    providers: providers.map(({ provider }) => provider),
    async execute<TResult>(
      operation: (
        provider: TProvider,
        providerId: DeclaredProviderId<TDefinition>
      ) => Promise<TResult>
    ): Promise<TResult> {
      if (resolution.providerIds.length === 0) {
        throw new EnvCapabilityConfigurationError(
          definition.id,
          `${definition.label} is not configured. Run ${getCapabilitySetupCommand(definition)}.`
        )
      }

      const failures: unknown[] = []
      for (const { id: providerId, provider } of providers) {
        try {
          return await operation(provider, providerId)
        } catch (error) {
          if (shouldFallback && !shouldFallback(error, providerId)) throw error
          failures.push(error)
          onFailure?.(providerId, error)
        }
      }

      throw new AggregateError(
        failures,
        `All ${definition.label} providers failed: ${resolution.providerIds.join(', ')}`
      )
    },
  }
}

export const EMAIL_CAPABILITY = defineCapability({
  strategy: 'fallback',
  id: 'email',
  label: 'Email',
  providers: [
    {
      id: 'resend',
      label: 'Resend',
      activation: { mode: 'any-present', keys: ['RESEND_API_KEY'] },
      requires: envField('RESEND_API_KEY'),
    },
    {
      id: 'ses',
      label: 'Amazon SES',
      activation: { mode: 'any-present', keys: ['AWS_SES_REGION'] },
      requires: envField('AWS_SES_REGION'),
    },
    {
      id: 'smtp',
      label: 'SMTP',
      activation: {
        mode: 'any-present',
        keys: ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS'],
      },
      requires: allOf(
        envField('SMTP_HOST'),
        envField('SMTP_PORT', {
          validation: {
            kind: 'integer',
            min: 1,
            max: 65535,
            message: 'must be a valid port between 1 and 65535',
          },
        })
      ),
      optionalFields: [envField('SMTP_USER'), envField('SMTP_PASS')],
    },
    {
      id: 'azure',
      label: 'Azure Communication Services',
      activation: {
        mode: 'any-present',
        keys: ['AZURE_ACS_CONNECTION_STRING'],
      },
      requires: envField('AZURE_ACS_CONNECTION_STRING'),
    },
    {
      id: 'gmail',
      label: 'Gmail',
      activation: {
        mode: 'any-present',
        keys: ['GMAIL_CREDENTIALS_JSON', 'GMAIL_SENDER'],
      },
      requires: allOf(
        envField('GMAIL_CREDENTIALS_JSON', {
          validation: {
            kind: 'json-object',
            requiredStringFields: ['client_email', 'private_key'],
            message: 'must be service account JSON with client_email and private_key',
          },
        }),
        envField('GMAIL_SENDER')
      ),
    },
  ],
} as const)

export const STORAGE_CAPABILITY = defineCapability({
  strategy: 'selected',
  id: 'storage',
  label: 'File storage',
  selectorKey: 'STORAGE_PROVIDER',
  whenUnset: 'first-ready',
  defaultProvider: { id: 'local', kind: 'built-in', label: 'Local disk' },
  providers: [
    {
      id: 'azure',
      label: 'Azure Blob Storage',
      activation: {
        mode: 'any-present',
        keys: [
          'AZURE_CONNECTION_STRING',
          'AZURE_ACCOUNT_NAME',
          'AZURE_ACCOUNT_KEY',
          'AZURE_STORAGE_CONTAINER_NAME',
        ],
      },
      requires: allOf(
        envField('AZURE_STORAGE_CONTAINER_NAME'),
        anyOf(
          envField('AZURE_CONNECTION_STRING'),
          allOf(envField('AZURE_ACCOUNT_NAME'), envField('AZURE_ACCOUNT_KEY'))
        )
      ),
    },
    {
      id: 's3',
      label: 'S3',
      activation: {
        mode: 'any-present',
        keys: [
          'S3_BUCKET_NAME',
          'S3_KB_BUCKET_NAME',
          'S3_EXECUTION_FILES_BUCKET_NAME',
          'S3_CHAT_BUCKET_NAME',
          'S3_COPILOT_BUCKET_NAME',
          'S3_PROFILE_PICTURES_BUCKET_NAME',
          'S3_OG_IMAGES_BUCKET_NAME',
          'S3_WORKSPACE_LOGOS_BUCKET_NAME',
          'S3_ENDPOINT',
        ],
      },
      requires: allOf(envField('AWS_REGION'), envField('S3_BUCKET_NAME')),
      pairedFields: [['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']],
      optionalFields: [
        envField('S3_EXECUTION_FILES_BUCKET_NAME'),
        envField('S3_ENDPOINT', {
          validation: {
            kind: 'url',
            protocols: ['http:', 'https:'],
            message: 'must be a valid http:// or https:// URL',
          },
        }),
        envField('S3_FORCE_PATH_STYLE'),
      ],
    },
    {
      id: 'gcs',
      label: 'Google Cloud Storage',
      activation: { mode: 'any-present', keys: ['GCS_BUCKET_NAME'] },
      requires: envField('GCS_BUCKET_NAME'),
      optionalFields: [
        envField('GCS_CREDENTIALS_JSON', {
          validation: {
            kind: 'json-object',
            requiredStringFields: ['client_email', 'private_key'],
            message: 'must be service account JSON with client_email and private_key',
          },
        }),
        envField('GCS_PROJECT_ID'),
      ],
    },
  ],
} as const)

/**
 * A Kubernetes resource quantity (`resource.Quantity`): a signed decimal (`1`, `0.5`, `.5`, `5.`)
 * with an optional binary suffix (`Ki` to `Ei`), decimal SI suffix (`n` to `E`), or decimal
 * exponent (`1e3`).
 */
const KUBERNETES_QUANTITY_PATTERN =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:([eE][+-]?\d+)|(Ki|Mi|Gi|Ti|Pi|Ei|n|u|m|k|M|G|T|P|E))?$/

const KUBERNETES_QUANTITY_SUFFIXES: Readonly<Record<string, number>> = {
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
  Pi: 2 ** 50,
  Ei: 2 ** 60,
}

/** A Kubernetes quantity's value in its base unit (cores or bytes), or null when it is not one. */
export function kubernetesQuantityValue(quantity: string): number | null {
  const match = KUBERNETES_QUANTITY_PATTERN.exec(quantity)
  if (!match) return null
  const [, mantissa, exponent = '', suffix] = match
  const value =
    Number(`${mantissa}${exponent}`) * (suffix ? KUBERNETES_QUANTITY_SUFFIXES[suffix] : 1)
  return Number.isFinite(value) ? value : null
}

/** A namespace name as Kubernetes accepts it: a DNS-1123 label of at most 63 characters. */
export const KUBERNETES_NAMESPACE_PATTERN = /^(?=.{1,63}$)[a-z0-9]([-a-z0-9]*[a-z0-9])?$/
/** Values of `SANDBOX_K8S_NETWORK_GATE`; `enforce` is the default inside the cluster. */
export const KUBERNETES_NETWORK_GATE_MODES = ['enforce', 'ingress', 'off'] as const
/** A RuntimeClass name: a DNS-1123 subdomain, as the API server requires. */
export const KUBERNETES_RUNTIME_CLASS_PATTERN =
  /^(?=.{1,253}$)[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/

const KUBERNETES_QUANTITY_KEYS = [
  'SANDBOX_K8S_CPU',
  'SANDBOX_K8S_MEMORY',
  'SANDBOX_K8S_EPHEMERAL_STORAGE',
] as const
const TOLERATION_OPERATORS = new Set(['Exists', 'Equal'])
const TOLERATION_EFFECTS = new Set(['NoSchedule', 'PreferNoSchedule', 'NoExecute'])

function parsedJson(values: EnvCapabilityValues, key: string): unknown {
  try {
    return JSON.parse(String(readValue(values, key)))
  } catch {
    return undefined
  }
}

/** A toleration the provider accepts: each field it reads has the type and value it expects. */
function isValidToleration(entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
  const { key, operator, value, effect, tolerationSeconds } = entry as Record<string, unknown>
  return (
    (key === undefined || typeof key === 'string') &&
    (value === undefined || typeof value === 'string') &&
    (operator === undefined || TOLERATION_OPERATORS.has(String(operator))) &&
    (effect === undefined || TOLERATION_EFFECTS.has(String(effect))) &&
    (tolerationSeconds === undefined || Number.isInteger(tolerationSeconds))
  )
}

/**
 * The Kubernetes settings the provider would refuse at its first sandbox request, reported up
 * front: a Trigger.dev deployment (its workers cannot reach sandbox pods or the cluster API), a
 * non-positive or malformed resource quantity, and a node selector or toleration of the wrong
 * shape.
 */
/**
 * The RuntimeClass, one way to satisfy the provider's isolation requirement. It is also checked
 * on its own in {@link kubernetesSandboxIssues}: with `SANDBOX_K8S_ALLOW_UNISOLATED` the other
 * branch satisfies the requirement, yet the provider still puts a set RuntimeClass on its pods.
 */
const KUBERNETES_RUNTIME_CLASS_FIELD = envField('SANDBOX_K8S_RUNTIME_CLASS', {
  validation: {
    kind: 'pattern',
    pattern: KUBERNETES_RUNTIME_CLASS_PATTERN,
    message:
      'must be a DNS-1123 subdomain: at most 253 lowercase letters, digits, hyphens, or dots, starting and ending with a letter or digit',
  },
})

function kubernetesSandboxIssues(
  values: EnvCapabilityValues
): readonly EnvProviderValidationIssue[] {
  const issues: EnvProviderValidationIssue[] = inspectField(
    KUBERNETES_RUNTIME_CLASS_FIELD,
    values
  ).invalidDetails.map((message) => ({
    kind: 'invalid',
    fields: [KUBERNETES_RUNTIME_CLASS_FIELD.key],
    message,
  }))
  if (isTruthyValue(values, 'TRIGGER_DEV_ENABLED')) {
    issues.push({
      kind: 'invalid',
      fields: ['TRIGGER_DEV_ENABLED'],
      message:
        'Kubernetes sandboxes run only in the Sim app, which Trigger.dev workers cannot reach them from; unset TRIGGER_DEV_ENABLED so executions run on the database-backed job queue',
    })
  }
  for (const key of KUBERNETES_QUANTITY_KEYS) {
    if (!hasValue(values, key)) continue
    const quantity = kubernetesQuantityValue(String(readValue(values, key)).trim())
    if (quantity === null || quantity <= 0) {
      issues.push({
        kind: 'invalid',
        fields: [key],
        message: `${key} must be a positive Kubernetes quantity, such as 1, 500m, or 2Gi`,
      })
    }
  }
  if (hasValue(values, 'SANDBOX_K8S_NODE_SELECTOR')) {
    const selector = parsedJson(values, 'SANDBOX_K8S_NODE_SELECTOR')
    if (
      typeof selector === 'object' &&
      selector !== null &&
      Object.values(selector).some((label) => typeof label !== 'string')
    ) {
      issues.push({
        kind: 'invalid',
        fields: ['SANDBOX_K8S_NODE_SELECTOR'],
        message: 'SANDBOX_K8S_NODE_SELECTOR must map each node label key to a string value',
      })
    }
  }
  if (hasValue(values, 'SANDBOX_K8S_TOLERATIONS')) {
    const tolerations = parsedJson(values, 'SANDBOX_K8S_TOLERATIONS')
    if (Array.isArray(tolerations) && !tolerations.every(isValidToleration)) {
      issues.push({
        kind: 'invalid',
        fields: ['SANDBOX_K8S_TOLERATIONS'],
        message:
          'SANDBOX_K8S_TOLERATIONS entries need string key and value, operator Exists or Equal, effect NoSchedule, PreferNoSchedule, or NoExecute, and integer tolerationSeconds',
      })
    }
  }
  return issues
}

export const SANDBOX_CAPABILITY = defineCapability({
  strategy: 'selected',
  id: 'sandbox',
  label: 'Remote sandbox',
  selectorKey: 'SANDBOX_PROVIDER',
  whenUnset: 'default',
  defaultProvider: { id: 'e2b', kind: 'provider' },
  providers: [
    {
      id: 'e2b',
      label: 'E2B',
      activation: { mode: 'enabled', key: 'E2B_ENABLED' },
      requires: allOf(
        envField('E2B_API_KEY'),
        envField('E2B_FUNCTION_TEMPLATE_ID', {
          validation: {
            kind: 'immutable-e2b-template-ref',
            message: IMMUTABLE_E2B_TEMPLATE_REF_ERROR,
          },
        }),
        envField('E2B_FUNCTION_TEMPLATE_GENERATION', {
          validation: {
            kind: 'sandbox-release-generation',
            message: SANDBOX_RELEASE_GENERATION_ERROR,
          },
        })
      ),
    },
    {
      id: 'daytona',
      label: 'Daytona',
      activation: {
        mode: 'any-present',
        keys: ['DAYTONA_API_KEY', 'DAYTONA_FUNCTION_SNAPSHOT_ID'],
      },
      requires: allOf(
        envField('DAYTONA_API_KEY'),
        envField('DAYTONA_FUNCTION_SNAPSHOT_ID', {
          validation: {
            kind: 'immutable-daytona-snapshot-ref',
            message: IMMUTABLE_DAYTONA_SNAPSHOT_REF_ERROR,
          },
        })
      ),
    },
    {
      id: 'kubernetes',
      label: 'Kubernetes',
      activation: {
        mode: 'any-present',
        keys: ['SANDBOX_K8S_RUNTIME_CLASS', 'SANDBOX_K8S_ALLOW_UNISOLATED'],
      },
      // Fails closed on isolation: a sandbox pod needs an isolating RuntimeClass (gVisor, Kata,
      // a microVM) unless the operator explicitly accepts sharing the node kernel. Every image
      // the Function and Pi kinds need defaults to the release's published refs.
      requires: anyOf(
        KUBERNETES_RUNTIME_CLASS_FIELD,
        envField('SANDBOX_K8S_ALLOW_UNISOLATED', {
          validation: {
            kind: 'truthy',
            message: 'must be true to run sandboxes without SANDBOX_K8S_RUNTIME_CLASS',
          },
        })
      ),
      optionalFields: [
        envField('SANDBOX_K8S_NAMESPACE', {
          validation: {
            kind: 'pattern',
            pattern: KUBERNETES_NAMESPACE_PATTERN,
            message:
              'must be a DNS-1123 label: at most 63 lowercase letters, digits, or hyphens, starting and ending with a letter or digit',
          },
        }),
        envField('SANDBOX_K8S_NETWORK_GATE', {
          validation: {
            kind: 'pattern',
            pattern: new RegExp(`^(?:${KUBERNETES_NETWORK_GATE_MODES.join('|')})$`),
            message: `must be one of ${KUBERNETES_NETWORK_GATE_MODES.join(', ')}`,
          },
        }),
        envField('SANDBOX_K8S_AGENT_IMAGE'),
        envField('SANDBOX_K8S_FUNCTION_IMAGE'),
        envField('SANDBOX_K8S_PI_IMAGE'),
        envField('SANDBOX_K8S_IMAGE_REGISTRY'),
        envField('SANDBOX_K8S_CPU'),
        envField('SANDBOX_K8S_MEMORY'),
        envField('SANDBOX_K8S_EPHEMERAL_STORAGE'),
        envField('SANDBOX_K8S_NODE_SELECTOR', {
          validation: {
            kind: 'json-object',
            message: 'must be a JSON object of node label keys to values',
          },
        }),
        envField('SANDBOX_K8S_TOLERATIONS', {
          validation: {
            kind: 'json-object',
            shape: 'object-array',
            message: 'must be a JSON array of toleration objects',
          },
        }),
        envField('SANDBOX_K8S_IMAGE_PULL_SECRET'),
        envField('SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS'),
      ],
      validate: kubernetesSandboxIssues,
    },
    {
      id: 'boxd',
      label: 'boxd',
      activation: {
        mode: 'any-present',
        keys: ['BOXD_API_KEY', 'BOXD_FUNCTION_SNAPSHOT'],
      },
      requires: allOf(
        envField('BOXD_API_KEY'),
        envField('BOXD_FUNCTION_SNAPSHOT', {
          validation: {
            kind: 'immutable-boxd-snapshot-ref',
            message: IMMUTABLE_BOXD_SNAPSHOT_REF_ERROR,
          },
        })
      ),
    },
  ],
} as const)

/** The inspection of the provider a selected capability resolved to, if it declares one. */
export function selectedProviderInspection<TDeclaredId extends string>(
  inspection: SelectedCapabilityInspection<string, TDeclaredId>
): ProviderInspection<TDeclaredId> | undefined {
  return inspection.providers.find((provider) => provider.id === inspection.providerId)
}

/**
 * Sandbox kinds that run on a dedicated image beyond the Function base. Each is
 * optional: a deployment configures its image separately, and the feature that
 * needs it stays off until it does.
 */
type DedicatedSandboxImageKind = 'mothership' | 'doc' | 'pi'

/**
 * `unknown` when `SANDBOX_PROVIDER_IDS` (which validates `SANDBOX_PROVIDER` and types the
 * adapters) and {@link SANDBOX_CAPABILITY} declare the same providers; otherwise a type with
 * an unsatisfiable property, so adding an id to only one list fails the table below.
 */
type SandboxProviderListsMatch = [(typeof SANDBOX_PROVIDER_IDS)[number]] extends [
  DeclaredProviderId<typeof SANDBOX_CAPABILITY>,
]
  ? [DeclaredProviderId<typeof SANDBOX_CAPABILITY>] extends [(typeof SANDBOX_PROVIDER_IDS)[number]]
    ? unknown
    : { sandboxCapabilityProviderMissingFromSandboxProviderIds: never }
  : { sandboxProviderIdMissingFromSandboxCapability: never }

/**
 * What each provider needs, on top of its own activation, to serve each
 * dedicated image kind. Keyed by every declared {@link SANDBOX_CAPABILITY}
 * provider, so a new provider does not type-check until it states what it
 * can run.
 *
 * E2B's Pi entry is empty on purpose: Pi cloud has always shown whenever E2B is
 * enabled, and the adapter reports a missing `E2B_PI_TEMPLATE_ID` when the
 * sandbox is created. Kubernetes's is empty because its Pi image defaults to the
 * release's published ref; Mothership and doc images are private, so they have
 * no default.
 */
const SANDBOX_IMAGE_KIND_REQUIREMENTS = {
  e2b: {
    mothership: allOf(envField('E2B_API_KEY'), envField('MOTHERSHIP_E2B_TEMPLATE_ID')),
    doc: allOf(envField('E2B_API_KEY'), envField('MOTHERSHIP_E2B_DOC_TEMPLATE_ID')),
    pi: allOf(),
  },
  daytona: {
    mothership: allOf(envField('DAYTONA_API_KEY'), envField('DAYTONA_SHELL_SNAPSHOT_ID')),
    doc: allOf(envField('DAYTONA_API_KEY'), envField('DAYTONA_DOC_SNAPSHOT_ID')),
    pi: allOf(envField('DAYTONA_API_KEY'), envField('DAYTONA_PI_SNAPSHOT_ID')),
  },
  kubernetes: {
    mothership: envField('SANDBOX_K8S_MOTHERSHIP_IMAGE'),
    doc: envField('SANDBOX_K8S_DOC_IMAGE'),
    pi: allOf(),
  },
  boxd: {
    mothership: allOf(envField('BOXD_API_KEY'), envField('BOXD_SHELL_SNAPSHOT')),
    doc: allOf(envField('BOXD_API_KEY'), envField('BOXD_DOC_SNAPSHOT')),
    pi: allOf(envField('BOXD_API_KEY'), envField('BOXD_PI_SNAPSHOT')),
  },
} as const satisfies Record<
  DeclaredProviderId<typeof SANDBOX_CAPABILITY>,
  Record<DedicatedSandboxImageKind, EnvRequirement>
> &
  SandboxProviderListsMatch

/**
 * Each provider's settings that only the Function image reads. An invalid one
 * leaves the provider's dedicated images usable; any other invalid setting (a
 * Kubernetes resource quantity, node selector, or isolation choice, which every
 * pod uses) makes the provider unusable for every kind.
 */
const SANDBOX_FUNCTION_IMAGE_FIELDS = {
  e2b: ['E2B_FUNCTION_TEMPLATE_ID', 'E2B_FUNCTION_TEMPLATE_GENERATION'],
  daytona: ['DAYTONA_FUNCTION_SNAPSHOT_ID'],
  kubernetes: [],
  boxd: ['BOXD_FUNCTION_SNAPSHOT'],
} as const satisfies Record<DeclaredProviderId<typeof SANDBOX_CAPABILITY>, readonly string[]>

/**
 * Whether the selected sandbox provider can serve `kind` with this environment.
 *
 * `function` is the selected provider being fully configured, credential and
 * immutable Function base included. A dedicated image kind needs the selected
 * provider to be active with no invalid setting beyond its Function-image ones
 * ({@link SANDBOX_FUNCTION_IMAGE_FIELDS}), plus that kind's own requirements,
 * because the Function and dedicated images have separate release and rollout
 * lifecycles.
 */
export function isSandboxKindAvailable(
  values: EnvCapabilityValues,
  kind: 'function' | DedicatedSandboxImageKind
): boolean {
  const selected = selectedProviderInspection(inspectCapability(SANDBOX_CAPABILITY, values))
  if (!selected) return false
  if (kind === 'function') return selected.state === 'ready'
  return (
    selected.active &&
    selected.invalidFields.every((field) =>
      (SANDBOX_FUNCTION_IMAGE_FIELDS[selected.id] as readonly string[]).includes(field)
    ) &&
    inspectRequirement(SANDBOX_IMAGE_KIND_REQUIREMENTS[selected.id][kind], values).ready
  )
}

export const ASYNC_JOBS_CAPABILITY = defineCapability({
  strategy: 'selected',
  id: 'jobs',
  label: 'Async jobs',
  whenUnset: 'first-ready',
  defaultProvider: {
    id: 'database',
    kind: 'built-in',
    label: 'Database queue',
  },
  providers: [
    {
      id: 'trigger-dev',
      label: 'Trigger.dev',
      activation: { mode: 'enabled', key: 'TRIGGER_DEV_ENABLED' },
      requires: allOf(envField('TRIGGER_PROJECT_ID'), envField('TRIGGER_SECRET_KEY')),
    },
  ],
} as const)

const REDIS_URL_PROTOCOLS = ['redis:', 'rediss:'] as const

/**
 * Whether `url` reaches Redis over `rediss://` at a bare IPv4 address. Certificate hostname
 * verification cannot match an IP, so such a client must send `REDIS_TLS_SERVERNAME` as its
 * TLS server name.
 */
export function redisUrlNeedsTlsServername(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'rediss:' && /^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname)
  } catch {
    return false
  }
}

/**
 * Validates the required Redis configuration: REDIS_URL must be a `redis://` or
 * `rediss://` URL, and a `rediss://` URL targeting a bare IPv4 address needs
 * REDIS_TLS_SERVERNAME, because certificate hostname verification cannot match
 * an IP. Returns the first problem, or `null` when the configuration is usable.
 */
export function getRedisConfigurationError(values: EnvCapabilityValues): string | null {
  if (!hasValue(values, 'REDIS_URL')) return 'REDIS_URL is required'
  let redisUrl: URL
  try {
    redisUrl = new URL(String(readValue(values, 'REDIS_URL')))
  } catch {
    return 'REDIS_URL must be a valid redis:// or rediss:// URL'
  }
  if (!(REDIS_URL_PROTOCOLS as readonly string[]).includes(redisUrl.protocol)) {
    return 'REDIS_URL must be a valid redis:// or rediss:// URL'
  }
  if (redisUrlNeedsTlsServername(redisUrl.href) && !hasValue(values, 'REDIS_TLS_SERVERNAME')) {
    return 'REDIS_TLS_SERVERNAME is required for rediss:// IP addresses'
  }
  return null
}

export const OCR_CAPABILITY = defineCapability({
  strategy: 'selected',
  id: 'knowledge',
  label: 'PDF OCR',
  selectorKey: 'OCR_PROVIDER',
  whenUnset: 'first-ready',
  defaultProvider: { id: 'local', kind: 'built-in', label: 'Local parser' },
  providers: [
    {
      id: 'azure-mistral',
      label: 'Azure Mistral OCR',
      activation: {
        mode: 'any-present',
        keys: ['OCR_AZURE_API_KEY', 'OCR_AZURE_ENDPOINT', 'OCR_AZURE_MODEL_NAME'],
      },
      requires: allOf(
        envField('OCR_AZURE_API_KEY'),
        envField('OCR_AZURE_ENDPOINT', {
          validation: {
            kind: 'url',
            protocols: ['http:', 'https:'],
            message: 'must be a valid HTTP(S) URL',
          },
        }),
        envField('OCR_AZURE_MODEL_NAME')
      ),
    },
    {
      id: 'mistral',
      label: 'Mistral OCR',
      activation: { mode: 'any-present', keys: ['MISTRAL_API_KEY'] },
      requires: envField('MISTRAL_API_KEY'),
    },
  ],
} as const)

/**
 * `ALLOWED_MODEL_PROVIDERS`: the model provider ids (`bedrock`, `azure-openai`, …) a deployment
 * limits itself to, trimmed and lowercased, or `null` when the setting is unset or lists no id,
 * which allows every provider. An id that names no provider stays in the list and matches
 * nothing, so a list of unknown ids allows no provider at all rather than every one.
 */
export function parseAllowedModelProviders(raw: EnvCapabilityValue): string[] | null {
  if (typeof raw !== 'string') return null
  const ids = raw
    .split(',')
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean)
  return ids.length > 0 ? ids : null
}

/**
 * The model provider id `ALLOWED_MODEL_PROVIDERS` names each embedding provider by. Gemini
 * embeddings use the `google` provider's key; Cohere serves only embeddings, so `cohere` is an
 * id the allowlist takes for them alone.
 */
export const EMBEDDING_PROVIDER_ALLOWLIST_IDS = {
  openai: 'openai',
  'azure-openai': 'azure-openai',
  openrouter: 'openrouter',
  gemini: 'google',
  cohere: 'cohere',
  mistral: 'mistral',
  ollama: 'ollama',
  bedrock: 'bedrock',
} as const

type AllowlistedEmbeddingProvider = keyof typeof EMBEDDING_PROVIDER_ALLOWLIST_IDS

/** Whether a parsed `ALLOWED_MODEL_PROVIDERS` lets `provider` serve embeddings. */
export function isEmbeddingProviderAllowed(
  provider: AllowlistedEmbeddingProvider,
  allowed: readonly string[] | null
): boolean {
  return allowed === null || allowed.includes(EMBEDDING_PROVIDER_ALLOWLIST_IDS[provider])
}

/**
 * Reports a knowledge-embedding provider `ALLOWED_MODEL_PROVIDERS` leaves out, so setup status
 * shows the same refusal the runtime gives rather than a provider that reads as ready.
 */
function validateEmbeddingProviderAllowed(
  provider: AllowlistedEmbeddingProvider,
  values: EnvCapabilityValues
): readonly EnvProviderValidationIssue[] {
  const allowed = parseAllowedModelProviders(readValue(values, 'ALLOWED_MODEL_PROVIDERS'))
  if (isEmbeddingProviderAllowed(provider, allowed)) return []
  return [
    {
      kind: 'invalid',
      fields: ['ALLOWED_MODEL_PROVIDERS'],
      message: `ALLOWED_MODEL_PROVIDERS does not include ${EMBEDDING_PROVIDER_ALLOWLIST_IDS[provider]}`,
    },
  ]
}

/**
 * Model families a knowledge base can be indexed with.
 *
 * `KB_EMBEDDING_MODEL` names a model rather than a provider, so the family is
 * read off the id. The match has to be exactly as strict as the runtime's,
 * which keeps the configured id only when it is one a knowledge base can
 * actually use and otherwise falls back to `text-embedding-3-small`: a looser
 * rule here reports a family as configured that the runtime will not use, so a
 * deployment holding only that family's credentials passes its status check and
 * then fails every embedding call. So no prefix matching for the catalogued
 * families and no case folding — `Gemini-Embedding-001` is not a model the
 * runtime accepts, and neither is `gemini-embedding-999`.
 *
 * Ollama is the one open-ended family: its models are whatever the operator
 * pulled, so any id under the exact `ollama/` prefix counts, matching
 * `isOllamaEmbeddingModel`.
 *
 * This mirrors `apps/sim/lib/embeddings/catalog.ts`, which packages cannot
 * import. `apps/sim/lib/embeddings/knowledge-embedding-family.test.ts` pins the
 * two together, including for ids the runtime rejects.
 */
export type KnowledgeEmbeddingFamily = 'openai' | 'gemini' | 'ollama' | 'bedrock'

const OLLAMA_EMBEDDING_MODEL_PREFIX = 'ollama/'

/**
 * Widths each knowledge-base-eligible model can be indexed at, as the app
 * catalog defines them. Duplicated here because packages cannot import the
 * catalog; the parity test pins both halves, widths included.
 */
const KB_EMBEDDING_MODEL_WIDTHS: Readonly<Record<string, readonly number[]>> = {
  'text-embedding-3-small': [1536, 1024, 768],
  'text-embedding-3-large': [3072, 1536, 1024, 768],
  'gemini-embedding-001': [3072, 1536, 768],
  'amazon.titan-embed-text-v2:0': [1024],
}

/** Knowledge-base-eligible Gemini model ids, as the app catalog defines them. */
const GEMINI_KB_EMBEDDING_MODELS: readonly string[] = ['gemini-embedding-001']

/** Knowledge-base-eligible Bedrock model ids, as the app catalog defines them. */
const BEDROCK_KB_EMBEDDING_MODELS: readonly string[] = ['amazon.titan-embed-text-v2:0']

/**
 * Rejects a width the *selected model* cannot emit, which the per-field pattern
 * cannot: that pattern is the union across a family, so `text-embedding-3-small`
 * at 3,072 satisfies it while the runtime falls back to 1,536 with a warning.
 * A validation that passes for a configuration the runtime silently overrides is
 * worse than none, so the two are checked together here.
 */
function validateEmbeddingModelWidth(
  values: EnvCapabilityValues
): readonly EnvProviderValidationIssue[] {
  const model = String(readValue(values, 'KB_EMBEDDING_MODEL') ?? '')
  const widths = Object.hasOwn(KB_EMBEDDING_MODEL_WIDTHS, model)
    ? KB_EMBEDDING_MODEL_WIDTHS[model]
    : undefined
  /** The runtime refuses to create a base on an id it does not know, so it is reported here too. */
  if (hasValue(values, 'KB_EMBEDDING_MODEL') && !widths) {
    return [
      {
        kind: 'invalid',
        fields: ['KB_EMBEDDING_MODEL'],
        message: `KB_EMBEDDING_MODEL must be one of ${Object.keys(KB_EMBEDDING_MODEL_WIDTHS).join(', ')}, or ollama/<model>`,
      },
    ]
  }
  const rawWidth = readValue(values, 'EMBEDDING_OUTPUT_DIMS')
  if (!hasValue(values, 'EMBEDDING_OUTPUT_DIMS') || !widths) return []
  if (widths.includes(Number(String(rawWidth).trim()))) return []
  return [
    {
      kind: 'invalid',
      fields: ['EMBEDDING_OUTPUT_DIMS'],
      message: `EMBEDDING_OUTPUT_DIMS must be one of ${widths.join(', ')} for ${model}`,
    },
  ]
}

export function knowledgeEmbeddingFamily(values: EnvCapabilityValues): KnowledgeEmbeddingFamily {
  /**
   * Read raw, not trimmed: the runtime looks the value up exactly as configured,
   * so ` gemini-embedding-001 ` is a model it rejects. Trimming here would
   * report Gemini as configured for a value that routes to OpenAI's default.
   */
  const model = String(readValue(values, 'KB_EMBEDDING_MODEL') ?? '')
  if (model.startsWith(OLLAMA_EMBEDDING_MODEL_PREFIX)) {
    return model.length > OLLAMA_EMBEDDING_MODEL_PREFIX.length ? 'ollama' : 'openai'
  }
  if (GEMINI_KB_EMBEDDING_MODELS.includes(model)) return 'gemini'
  if (BEDROCK_KB_EMBEDDING_MODELS.includes(model)) return 'bedrock'
  return 'openai'
}

const embeddingFamilyIs =
  (family: KnowledgeEmbeddingFamily) =>
  (values: EnvCapabilityValues): boolean =>
    knowledgeEmbeddingFamily(values) === family

/**
 * `EMBEDDING_OUTPUT_DIMS` must name a width the `embedding` table has a column
 * for *and* one the selected family can emit — a value that fails either test
 * falls back at runtime with only a log line, so it is caught here instead.
 *
 * The accepted set is therefore per family: OpenAI's models reduce to 768 and
 * up, Gemini's to 768, 1536, or 3072, and an Ollama model can be any of the
 * five (384 is only reachable through a local model such as all-minilm).
 */
function embeddingOutputDimsField(widths: readonly number[]) {
  return envField('EMBEDDING_OUTPUT_DIMS', {
    validation: {
      kind: 'pattern',
      pattern: new RegExp(`^(${widths.join('|')})$`),
      message: `must be one of ${widths.join(', ')}`,
    },
  })
}

const OPENAI_EMBEDDING_WIDTHS = [768, 1024, 1536, 3072] as const
const GEMINI_EMBEDDING_WIDTHS = [768, 1536, 3072] as const
const OLLAMA_EMBEDDING_WIDTHS = [384, 768, 1024, 1536, 3072] as const
const BEDROCK_EMBEDDING_WIDTHS = [1024] as const

/**
 * Which credential serves knowledge-base embeddings.
 *
 * `KB_EMBEDDING_MODEL` picks the family and the family's transports are tried in
 * order, so the providers below are gated on the selected family as well as on
 * their own keys: a Gemini key does not make Gemini a fallback for an OpenAI
 * model, and it does not become one just because it is present. Only the OpenAI
 * family has more than one transport, and it is the only one `wireFallback`
 * ever chains — the others are reached directly by `embed()`.
 */
export const KNOWLEDGE_EMBEDDINGS_CAPABILITY = defineCapability({
  strategy: 'fallback',
  id: 'knowledge-embeddings',
  label: 'Knowledge embeddings',
  providers: [
    {
      id: 'azure-openai',
      label: 'Azure OpenAI',
      activation: {
        mode: 'any-present',
        keys: ['AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_API_VERSION'],
      },
      activeWhen: embeddingFamilyIs('openai'),
      requires: allOf(
        envField('AZURE_OPENAI_API_KEY'),
        envField('AZURE_OPENAI_ENDPOINT', {
          validation: {
            kind: 'url',
            protocols: ['http:', 'https:'],
            message: 'must be a valid HTTP(S) URL',
          },
        }),
        envField('AZURE_OPENAI_API_VERSION')
      ),
      optionalFields: [
        envField('KB_OPENAI_MODEL_NAME'),
        envField('KB_EMBEDDING_MODEL'),
        embeddingOutputDimsField(OPENAI_EMBEDDING_WIDTHS),
      ],
      validate: (values) => [
        ...validateEmbeddingModelWidth(values),
        ...validateEmbeddingProviderAllowed('azure-openai', values),
      ],
    },
    {
      id: 'openai',
      label: 'OpenAI',
      activation: {
        mode: 'any-present',
        keys: ['OPENAI_API_KEY', 'OPENAI_API_KEY_1', 'OPENAI_API_KEY_2', 'OPENAI_API_KEY_3'],
      },
      activeWhen: embeddingFamilyIs('openai'),
      requires: anyOf(
        envField('OPENAI_API_KEY'),
        envField('OPENAI_API_KEY_1'),
        envField('OPENAI_API_KEY_2'),
        envField('OPENAI_API_KEY_3')
      ),
      optionalFields: [
        envField('KB_EMBEDDING_MODEL'),
        embeddingOutputDimsField(OPENAI_EMBEDDING_WIDTHS),
      ],
      validate: (values) => [
        ...validateEmbeddingModelWidth(values),
        ...validateEmbeddingProviderAllowed('openai', values),
      ],
    },
    {
      id: 'openrouter',
      label: 'OpenRouter',
      activation: { mode: 'any-present', keys: ['OPENROUTER_API_KEY'] },
      activeWhen: embeddingFamilyIs('openai'),
      requires: envField('OPENROUTER_API_KEY'),
      /**
       * The same optional fields as the other OpenAI-family transports. Without
       * them a deployment whose only transport is OpenRouter reports an
       * unsupported width as configured, because no active provider validates it.
       */
      optionalFields: [
        envField('KB_EMBEDDING_MODEL'),
        embeddingOutputDimsField(OPENAI_EMBEDDING_WIDTHS),
      ],
      validate: (values) => [
        ...validateEmbeddingModelWidth(values),
        ...validateEmbeddingProviderAllowed('openrouter', values),
      ],
    },
    {
      id: 'gemini',
      label: 'Google Gemini',
      activation: {
        mode: 'any-present',
        keys: ['GEMINI_API_KEY', 'GEMINI_API_KEY_1', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3'],
      },
      activeWhen: embeddingFamilyIs('gemini'),
      requires: allOf(
        anyOf(
          envField('GEMINI_API_KEY'),
          envField('GEMINI_API_KEY_1'),
          envField('GEMINI_API_KEY_2'),
          envField('GEMINI_API_KEY_3')
        ),
        envField('KB_EMBEDDING_MODEL')
      ),
      optionalFields: [embeddingOutputDimsField(GEMINI_EMBEDDING_WIDTHS)],
      validate: (values) => [
        ...validateEmbeddingModelWidth(values),
        ...validateEmbeddingProviderAllowed('gemini', values),
      ],
    },
    {
      /**
       * Activated by `KB_EMBEDDING_MODEL` as well as `OLLAMA_URL`, so an
       * operator who names an Ollama model but has not pointed Sim at a server
       * is told which field is missing rather than that nothing is configured.
       */
      id: 'ollama',
      label: 'Ollama',
      activation: { mode: 'any-present', keys: ['OLLAMA_URL', 'KB_EMBEDDING_MODEL'] },
      activeWhen: embeddingFamilyIs('ollama'),
      requires: allOf(
        envField('OLLAMA_URL', {
          validation: {
            kind: 'url',
            protocols: ['http:', 'https:'],
            message: 'must be a valid HTTP(S) URL',
          },
        }),
        /**
         * Constrained to the routing prefix, which is what makes it an Ollama
         * model at all. It also stops the setup flow carrying a model from
         * another family forward when an existing install switches to Ollama.
         */
        envField('KB_EMBEDDING_MODEL', {
          validation: {
            kind: 'pattern',
            pattern: /^ollama\/.+/,
            message: 'must name a model on your Ollama server, as ollama/<model>',
          },
        })
      ),
      optionalFields: [embeddingOutputDimsField(OLLAMA_EMBEDDING_WIDTHS)],
      validate: (values) => validateEmbeddingProviderAllowed('ollama', values),
    },
    {
      /**
       * Signs with the deployment's own AWS credentials (workload identity,
       * environment keys, or the task role), which no environment field can
       * prove. What a field can state is that the operator lends them to
       * Bedrock calls: the app refuses keyless Bedrock calls, these included,
       * without `BEDROCK_USE_DEPLOYMENT_CREDENTIALS`. The deprecated
       * `NEXT_PUBLIC_BEDROCK_DEFAULT_CREDENTIALS` alias still works at runtime
       * but is not offered here, so status points operators at the new name.
       * The Region defaults to `AWS_BEDROCK_REGION`, else a GovCloud
       * `AWS_REGION`, else us-east-1.
       */
      id: 'bedrock',
      label: 'AWS Bedrock',
      activation: { mode: 'any-present', keys: ['KB_EMBEDDING_MODEL'] },
      activeWhen: embeddingFamilyIs('bedrock'),
      requires: allOf(
        envField('KB_EMBEDDING_MODEL'),
        envField('BEDROCK_USE_DEPLOYMENT_CREDENTIALS', {
          validation: {
            kind: 'truthy',
            message: 'must be true so Titan may sign with the deployment AWS credentials',
          },
        })
      ),
      optionalFields: [
        envField('AWS_BEDROCK_REGION'),
        embeddingOutputDimsField(BEDROCK_EMBEDDING_WIDTHS),
      ],
      validate: (values) => [
        ...validateEmbeddingModelWidth(values),
        ...validateEmbeddingProviderAllowed('bedrock', values),
      ],
    },
  ],
} as const)

export const OAUTH_CLIENT_CAPABILITIES = {
  apollo: ['APOLLO_CLIENT_ID', 'APOLLO_CLIENT_SECRET'],
  google: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  x: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
  tiktok: ['TIKTOK_CLIENT_ID', 'TIKTOK_CLIENT_SECRET'],
  confluence: ['CONFLUENCE_CLIENT_ID', 'CONFLUENCE_CLIENT_SECRET'],
  jira: ['JIRA_CLIENT_ID', 'JIRA_CLIENT_SECRET'],
  calcom: ['CALCOM_CLIENT_ID'],
  airtable: ['AIRTABLE_CLIENT_ID', 'AIRTABLE_CLIENT_SECRET'],
  bitbucket: ['BITBUCKET_CLIENT_ID', 'BITBUCKET_CLIENT_SECRET'],
  'github-repositories': ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET'],
  greenhouse: ['GREENHOUSE_CLIENT_ID', 'GREENHOUSE_CLIENT_SECRET'],
  notion: ['NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET'],
  microsoft: ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
  clickup: ['CLICKUP_CLIENT_ID', 'CLICKUP_CLIENT_SECRET'],
  linear: ['LINEAR_CLIENT_ID', 'LINEAR_CLIENT_SECRET'],
  attio: ['ATTIO_CLIENT_ID', 'ATTIO_CLIENT_SECRET'],
  box: ['BOX_CLIENT_ID', 'BOX_CLIENT_SECRET'],
  docusign: ['DOCUSIGN_CLIENT_ID', 'DOCUSIGN_CLIENT_SECRET'],
  dropbox: ['DROPBOX_CLIENT_ID', 'DROPBOX_CLIENT_SECRET'],
  slack: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'],
  reddit: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'],
  ramp: ['RAMP_CLIENT_ID', 'RAMP_CLIENT_SECRET'],
  helpscout: ['HELPSCOUT_CLIENT_ID', 'HELPSCOUT_CLIENT_SECRET'],
  autodesk: ['AUTODESK_CLIENT_ID', 'AUTODESK_CLIENT_SECRET'],
  wealthbox: ['WEALTHBOX_CLIENT_ID', 'WEALTHBOX_CLIENT_SECRET'],
  webflow: ['WEBFLOW_CLIENT_ID', 'WEBFLOW_CLIENT_SECRET'],
  asana: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'],
  pipedrive: ['PIPEDRIVE_CLIENT_ID', 'PIPEDRIVE_CLIENT_SECRET'],
  hubspot: ['HUBSPOT_CLIENT_ID', 'HUBSPOT_CLIENT_SECRET'],
  'hubspot-mcp': ['HUBSPOT_MCP_CLIENT_ID', 'HUBSPOT_MCP_CLIENT_SECRET'],
  linkedin: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
  instagram: ['INSTAGRAM_CLIENT_ID', 'INSTAGRAM_CLIENT_SECRET'],
  salesforce: ['SALESFORCE_CLIENT_ID', 'SALESFORCE_CLIENT_SECRET'],
  bamboohr: ['BAMBOOHR_CLIENT_ID', 'BAMBOOHR_CLIENT_SECRET'],
  shopify: ['SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET'],
  zoom: ['ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET'],
  'zoom-mcp': ['ZOOM_MCP_CLIENT_ID', 'ZOOM_MCP_CLIENT_SECRET'],
  wordpress: ['WORDPRESS_CLIENT_ID', 'WORDPRESS_CLIENT_SECRET'],
  spotify: ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'],
  monday: ['MONDAY_CLIENT_ID', 'MONDAY_CLIENT_SECRET'],
  trello: ['TRELLO_API_KEY'],
  'zoho-desk': ['ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET'],
} as const

/** Single registry consumed by runtime status and environment-source detection. */
export const ENV_CAPABILITIES = [
  EMAIL_CAPABILITY,
  STORAGE_CAPABILITY,
  SANDBOX_CAPABILITY,
  ASYNC_JOBS_CAPABILITY,
  OCR_CAPABILITY,
  KNOWLEDGE_EMBEDDINGS_CAPABILITY,
] as const

export const LLM_KEY_POOLS = {
  openai: {
    keys: ['OPENAI_API_KEY_1', 'OPENAI_API_KEY_2', 'OPENAI_API_KEY_3'],
    fallbackKey: 'OPENAI_API_KEY',
  },
  anthropic: {
    keys: ['ANTHROPIC_API_KEY_1', 'ANTHROPIC_API_KEY_2', 'ANTHROPIC_API_KEY_3'],
  },
  gemini: {
    keys: ['GEMINI_API_KEY_1', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3'],
    fallbackKey: 'GEMINI_API_KEY',
  },
  cohere: {
    keys: ['COHERE_API_KEY_1', 'COHERE_API_KEY_2', 'COHERE_API_KEY_3'],
    fallbackKey: 'COHERE_API_KEY',
  },
  zai: { keys: ['ZAI_API_KEY_1', 'ZAI_API_KEY_2', 'ZAI_API_KEY_3'] },
  xai: { keys: ['XAI_API_KEY_1', 'XAI_API_KEY_2', 'XAI_API_KEY_3'] },
  kimi: { keys: ['KIMI_API_KEY_1', 'KIMI_API_KEY_2', 'KIMI_API_KEY_3'] },
  typesafe: { keys: ['TYPESAFE_API_KEY_1', 'TYPESAFE_API_KEY_2', 'TYPESAFE_API_KEY_3'] },
  fireworks: {
    keys: ['FIREWORKS_API_KEY_1', 'FIREWORKS_API_KEY_2', 'FIREWORKS_API_KEY_3'],
    fallbackKey: 'FIREWORKS_API_KEY',
  },
} as const

/**
 * Environment keys whose process-level values can change setup status or make a
 * setup write ineffective. The setup CLI uses this exact runtime-owned list to
 * avoid claiming it manages a development configuration shadowed by the shell.
 */
export const DEPLOYMENT_CONFIGURATION_KEYS: readonly string[] = [
  ...new Set([
    ...DEPLOYMENT_SETTINGS.map((setting) => setting.key),
    ...ENV_CAPABILITIES.flatMap(capabilityKeys),
    'REDIS_TLS_SERVERNAME',
    'MICROSOFT_CLOUD',
    'MICROSOFT_TENANT_ID',
    'COPILOT_API_KEY',
    'EMAIL_VERIFICATION_ENABLED',
    'NEXT_PUBLIC_CHAT_DISABLED',
    'SIM_AGENT_API_URL',
    'ALLOWED_MODEL_PROVIDERS',
    'DEFAULT_MODEL',
    ...Object.values(LLM_KEY_POOLS).flatMap((pool) => [
      ...pool.keys,
      ...('fallbackKey' in pool ? [pool.fallbackKey] : []),
    ]),
    ...Object.values(OAUTH_CLIENT_CAPABILITIES).flat(),
  ]),
]

export type OAuthClientCapabilityId = keyof typeof OAUTH_CLIENT_CAPABILITIES
export type OAuthClientCapabilityField<TCapabilityId extends OAuthClientCapabilityId> =
  (typeof OAUTH_CLIENT_CAPABILITIES)[TCapabilityId][number]

export interface ConfiguredOAuthClient<TField extends string = string> {
  state: 'ready'
  missingFields: readonly []
  setupCommand: string
  values: Readonly<Record<TField, string>>
}

const GOOGLE_OAUTH_SERVICES = new Set([
  'gmail',
  'google-email',
  'google-drive',
  'google-docs',
  'google-sheets',
  'google-calendar',
  'google-contacts',
  'google-ads',
  'google-bigquery',
  'google-tasks',
  'google-vault',
  'google-forms',
  'google-groups',
  'google-meet',
  'google-chat',
  'google-workspace-admin',
  'vertex-ai',
])

const MICROSOFT_OAUTH_SERVICES = new Set([
  'microsoft',
  'outlook',
  'onedrive',
  'sharepoint',
  'microsoft-ad',
  'microsoft-dataverse',
  'microsoft-excel',
  'microsoft-intune',
  'microsoft-onenote',
  'microsoft-teams',
  'microsoft-planner',
  'microsoft-powerbi',
  'microsoft-word',
])

/**
 * Microsoft services whose APIs are not Microsoft Graph and which Sim reaches only at their global
 * hosts (Power BI at `api.powerbi.com`; Dataverse and Dynamics 365 at `*.dynamics.com`). Their
 * national-cloud hosts differ, so they are offered only when `MICROSOFT_CLOUD` is `global`.
 */
const MICROSOFT_GLOBAL_CLOUD_ONLY_SERVICES: Readonly<Record<string, string>> = {
  'microsoft-powerbi': 'Power BI',
  'microsoft-dataverse': 'Dataverse and Dynamics 365',
}

/** A tenant GUID, or a verified domain such as `contoso.onmicrosoft.com`. */
const MICROSOFT_TENANT_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/i

function readTrimmed(values: EnvCapabilityValues, key: string): string {
  const value = readValue(values, key)
  return typeof value === 'string' ? value.trim() : ''
}

/** Why `MICROSOFT_CLOUD` is unusable, or `null` when it is a known cloud or unset (`global`). */
export function getMicrosoftCloudProblem(values: EnvCapabilityValues): string | null {
  const cloud = readTrimmed(values, 'MICROSOFT_CLOUD')
  if (!cloud || isMicrosoftCloudId(cloud)) return null
  return `MICROSOFT_CLOUD must be one of ${MICROSOFT_CLOUD_IDS.join(', ')}; got "${cloud}"`
}

/** Why `MICROSOFT_TENANT_ID` is unusable, or `null` when it is a tenant GUID, a domain, or unset. */
export function getMicrosoftTenantProblem(values: EnvCapabilityValues): string | null {
  const tenant = readTrimmed(values, 'MICROSOFT_TENANT_ID')
  if (!tenant || MICROSOFT_TENANT_ID_PATTERN.test(tenant)) return null
  return 'MICROSOFT_TENANT_ID must be a tenant ID (a GUID) or a verified domain such as contoso.onmicrosoft.com'
}

/**
 * Why `MICROSOFT_CLOUD` or `MICROSOFT_TENANT_ID` is unusable, or `null` when both are valid or
 * unset. Member Microsoft connections are off while either is invalid.
 */
export function getMicrosoftConfigurationProblem(values: EnvCapabilityValues): string | null {
  return getMicrosoftCloudProblem(values) ?? getMicrosoftTenantProblem(values)
}

/**
 * Why a deployment cannot offer an OAuth service whose client is otherwise configured, or `null`
 * when nothing stands in the way: invalid Microsoft settings turn off every Microsoft service, and
 * a Microsoft service Sim reaches only in the global cloud is off when `MICROSOFT_CLOUD` names a
 * national cloud.
 */
export function getOAuthServiceCloudRestriction(
  serviceId: string,
  values: EnvCapabilityValues
): string | null {
  const normalized = serviceId.toLowerCase().replace(/_/g, '-')
  if (MICROSOFT_OAUTH_SERVICES.has(normalized)) {
    const problem = getMicrosoftConfigurationProblem(values)
    if (problem) return `Microsoft connections are off: ${problem}`
  }
  const label = MICROSOFT_GLOBAL_CLOUD_ONLY_SERVICES[normalized]
  if (!label) return null
  const configured = readTrimmed(values, 'MICROSOFT_CLOUD')
  if (!configured || configured === 'global') return null
  return `${label} is not available in this deployment: Sim supports it only in Microsoft's global cloud, and MICROSOFT_CLOUD is ${configured}.`
}

export function resolveOAuthClientCapabilityId(serviceId: string): OAuthClientCapabilityId | null {
  const normalized = serviceId.toLowerCase().replace(/_/g, '-')
  if (GOOGLE_OAUTH_SERVICES.has(normalized)) return 'google'
  if (MICROSOFT_OAUTH_SERVICES.has(normalized)) return 'microsoft'
  if (normalized === 'zoho') return 'zoho-desk'
  // ServiceDesk Plus Cloud authenticates through Zoho. Scopes are chosen per
  // authorization request rather than per API-console client, so the same
  // registered Zoho client serves both products and is configured by the same
  // env pair — without this alias the integration is silently dropped.
  if (normalized === 'manageengine-sdp') return 'zoho-desk'
  // One consumer key serves both Salesforce login hosts, so the sandbox provider
  // is configured by the same env pair — without this alias it is silently dropped.
  if (normalized === 'salesforce-sandbox') return 'salesforce'
  return normalized in OAUTH_CLIENT_CAPABILITIES ? (normalized as OAuthClientCapabilityId) : null
}

/**
 * Env fields that configure a service's OAuth client.
 *
 * @public scripts/generate-docs.ts loads this module by file path, which knip cannot trace.
 */
export function getOAuthClientCapabilityFields(serviceId: string): readonly string[] | null {
  const providerId = resolveOAuthClientCapabilityId(serviceId)
  return providerId ? OAUTH_CLIENT_CAPABILITIES[providerId] : null
}

export interface OAuthClientCapabilityInspection {
  state: ProviderConfigurationState
  missingFields: readonly string[]
  setupCommand: string
  /** Set when the service is unavailable for a reason configuring its client cannot fix. */
  unavailableReason?: string
}

function readOAuthClientFieldValue(values: EnvCapabilityValues, key: string): string | null {
  const value = readValue(values, key)
  if (typeof value !== 'string' || !hasValue(values, key)) return null
  return value
}

export function inspectOAuthClientCapability(
  providerId: string,
  values: EnvCapabilityValues
): OAuthClientCapabilityInspection {
  const unavailableReason = getOAuthServiceCloudRestriction(providerId, values)
  if (unavailableReason) {
    return {
      state: 'absent',
      missingFields: [],
      setupCommand: `npx sim-setup add integration ${providerId}`,
      unavailableReason,
    }
  }
  const capabilityId = resolveOAuthClientCapabilityId(providerId)
  const fields = capabilityId ? OAUTH_CLIENT_CAPABILITIES[capabilityId] : null
  if (!fields) {
    return {
      state: 'absent',
      missingFields: [],
      setupCommand: `npx sim-setup add integration ${providerId}`,
    }
  }

  const present = fields.filter((key) => readOAuthClientFieldValue(values, key) !== null)
  return {
    state: present.length === 0 ? 'absent' : present.length === fields.length ? 'ready' : 'partial',
    missingFields: fields.filter((key) => readOAuthClientFieldValue(values, key) === null),
    setupCommand: `npx sim-setup add integration ${providerId}`,
  }
}

export function requireOAuthClientCapability<const TCapabilityId extends OAuthClientCapabilityId>(
  providerId: TCapabilityId,
  values: EnvCapabilityValues
): ConfiguredOAuthClient<OAuthClientCapabilityField<TCapabilityId>>
export function requireOAuthClientCapability(
  providerId: string,
  values: EnvCapabilityValues
): ConfiguredOAuthClient
export function requireOAuthClientCapability(
  providerId: string,
  values: EnvCapabilityValues
): ConfiguredOAuthClient {
  const inspection = inspectOAuthClientCapability(providerId, values)
  if (inspection.unavailableReason) {
    throw new EnvCapabilityConfigurationError('oauth', inspection.unavailableReason)
  }
  if (inspection.state !== 'ready') {
    const detail =
      inspection.state === 'partial' || inspection.state === 'invalid'
        ? ` is partially configured — missing ${inspection.missingFields.join(', ')}`
        : ' is not configured'
    throw new EnvCapabilityConfigurationError(
      'oauth',
      `OAuth client ${providerId}${detail}. Run ${inspection.setupCommand}.`
    )
  }

  const fields = getOAuthClientCapabilityFields(providerId)
  if (!fields) {
    throw new EnvCapabilityConfigurationError(
      'oauth',
      `OAuth client ${providerId} has no capability definition. Run ${inspection.setupCommand}.`
    )
  }

  const configuredValues: Record<string, string> = {}
  for (const field of fields) {
    const value = readOAuthClientFieldValue(values, field)
    if (value === null) {
      throw new EnvCapabilityConfigurationError(
        'oauth',
        `OAuth client ${providerId} has an invalid ${field}. Run ${inspection.setupCommand}.`
      )
    }
    configuredValues[field] = value
  }

  return {
    ...inspection,
    state: 'ready',
    missingFields: [],
    values: configuredValues,
  }
}
