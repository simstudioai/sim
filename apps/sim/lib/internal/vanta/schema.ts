import { z } from 'zod'
import { vantaCredentialInputSchema } from '@/lib/internal/vanta/input'

const vantaBaseBodySchema = vantaCredentialInputSchema

const vantaPaginationBodySchema = z.object({
  pageSize: z
    .number()
    .int()
    .min(1, 'pageSize must be at least 1')
    .max(100, 'pageSize must be at most 100')
    .optional(),
  pageCursor: z.string().min(1, 'pageCursor cannot be empty').optional(),
})

const vantaListBaseBodySchema = vantaBaseBodySchema.extend(vantaPaginationBodySchema.shape)

const requiredId = (label: string) => z.string().trim().min(1, `${label} is required`)

const listFrameworksSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_frameworks'),
})

const getFrameworkSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_framework'),
  frameworkId: requiredId('Framework ID'),
})

const listFrameworkControlsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_framework_controls'),
  frameworkId: requiredId('Framework ID'),
})

const listControlsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_controls'),
  frameworkMatchesAny: z.string().optional(),
})

const getControlSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_control'),
  controlId: requiredId('Control ID'),
})

const listControlTestsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_control_tests'),
  controlId: requiredId('Control ID'),
})

const listControlDocumentsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_control_documents'),
  controlId: requiredId('Control ID'),
})

const listTestsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_tests'),
  statusFilter: z
    .enum(['OK', 'DEACTIVATED', 'NEEDS_ATTENTION', 'IN_PROGRESS', 'INVALID', 'NOT_APPLICABLE'])
    .optional(),
  frameworkFilter: z.string().optional(),
  integrationFilter: z.string().optional(),
  controlFilter: z.string().optional(),
  ownerFilter: z.string().optional(),
  categoryFilter: z
    .enum([
      'ACCOUNTS_ACCESS',
      'ACCOUNT_SECURITY',
      'ACCOUNT_SETUP',
      'COMPUTERS',
      'CUSTOM',
      'DATA_STORAGE',
      'EMPLOYEES',
      'INFRASTRUCTURE',
      'IT',
      'LOGGING',
      'MONITORING_ALERTS',
      'PEOPLE',
      'POLICIES',
      'RISK_ANALYSIS',
      'SECURITY_ALERT_MANAGEMENT',
      'SOFTWARE_DEVELOPMENT',
      'VENDORS',
      'VULNERABILITY_MANAGEMENT',
    ])
    .optional(),
  isInRollout: z.boolean().optional(),
})

const getTestSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_test'),
  testId: requiredId('Test ID'),
})

const listTestEntitiesSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_test_entities'),
  testId: requiredId('Test ID'),
  entityStatus: z.enum(['FAILING', 'DEACTIVATED']).optional(),
})

const listDocumentsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_documents'),
  frameworkMatchesAny: z.string().optional(),
  statusMatchesAny: z.string().optional(),
})

const getDocumentSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_document'),
  documentId: requiredId('Document ID'),
})

const listDocumentUploadsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_document_uploads'),
  documentId: requiredId('Document ID'),
})

const submitDocumentSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_submit_document'),
  documentId: requiredId('Document ID'),
})

const listPeopleSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_people'),
  emailAndNameFilter: z.string().optional(),
  employmentStatus: z.enum(['UPCOMING', 'CURRENT', 'ON_LEAVE', 'INACTIVE', 'FORMER']).optional(),
  groupIdsMatchesAny: z.string().optional(),
  tasksSummaryStatusMatchesAny: z.string().optional(),
  taskTypeMatchesAny: z.string().optional(),
  taskStatusMatchesAny: z.string().optional(),
})

const getPersonSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_person'),
  personId: requiredId('Person ID'),
})

const listPoliciesSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_policies'),
})

const getPolicySchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_policy'),
  policyId: requiredId('Policy ID'),
})

const listVendorsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_vendors'),
  name: z.string().optional(),
  statusMatchesAny: z.string().optional(),
})

const getVendorSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_vendor'),
  vendorId: requiredId('Vendor ID'),
})

const listMonitoredComputersSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_monitored_computers'),
  complianceStatusFilterMatchesAny: z.string().optional(),
})

const listVulnerabilitiesSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_vulnerabilities'),
  q: z.string().optional(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  isFixAvailable: z.boolean().optional(),
  isDeactivated: z.boolean().optional(),
  includeVulnerabilitiesWithoutSlas: z.boolean().optional(),
  packageIdentifier: z.string().optional(),
  externalVulnerabilityId: z.string().optional(),
  integrationId: z.string().optional(),
  vulnerableAssetId: z.string().optional(),
  slaDeadlineAfterDate: z.string().optional(),
  slaDeadlineBeforeDate: z.string().optional(),
})

const listVulnerabilityRemediationsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_vulnerability_remediations'),
  integrationId: z.string().optional(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  isRemediatedOnTime: z.boolean().optional(),
  remediatedAfterDate: z.string().optional(),
  remediatedBeforeDate: z.string().optional(),
})

const listVulnerableAssetsSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_vulnerable_assets'),
  q: z.string().optional(),
  integrationId: z.string().optional(),
  assetType: z
    .enum([
      'SERVER',
      'SERVERLESS_FUNCTION',
      'CONTAINER',
      'CONTAINER_REPOSITORY',
      'CONTAINER_REPOSITORY_IMAGE',
      'CODE_REPOSITORY',
      'MANIFEST_FILE',
      'WORKSTATION',
      'OTHER',
    ])
    .optional(),
  assetExternalAccountId: z.string().optional(),
})

const getVulnerableAssetSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_vulnerable_asset'),
  vulnerableAssetId: requiredId('Vulnerable asset ID'),
})

const listRiskScenariosSchema = vantaListBaseBodySchema.extend({
  operation: z.literal('vanta_list_risk_scenarios'),
  searchString: z.string().optional(),
  includeIgnored: z.boolean().optional(),
  type: z.enum(['Risk Scenario', 'Enterprise Risk']).optional(),
  ownerMatchesAny: z.string().optional(),
  categoryMatchesAny: z.string().optional(),
  ciaCategoryMatchesAny: z.string().optional(),
  treatmentTypeMatchesAny: z.string().optional(),
  inherentScoreGroupMatchesAny: z.string().optional(),
  residualScoreGroupMatchesAny: z.string().optional(),
  reviewStatusMatchesAny: z.string().optional(),
  orderBy: z.enum(['description', 'createdAt']).optional(),
})

const getRiskScenarioSchema = vantaBaseBodySchema.extend({
  operation: z.literal('vanta_get_risk_scenario'),
  riskScenarioId: requiredId('Risk scenario ID'),
})

export const vantaQueryBodySchema = z.discriminatedUnion('operation', [
  listFrameworksSchema,
  getFrameworkSchema,
  listFrameworkControlsSchema,
  listControlsSchema,
  getControlSchema,
  listControlTestsSchema,
  listControlDocumentsSchema,
  listTestsSchema,
  getTestSchema,
  listTestEntitiesSchema,
  listDocumentsSchema,
  getDocumentSchema,
  listDocumentUploadsSchema,
  submitDocumentSchema,
  listPeopleSchema,
  getPersonSchema,
  listPoliciesSchema,
  getPolicySchema,
  listVendorsSchema,
  getVendorSchema,
  listMonitoredComputersSchema,
  listVulnerabilitiesSchema,
  listVulnerabilityRemediationsSchema,
  listVulnerableAssetsSchema,
  getVulnerableAssetSchema,
  listRiskScenariosSchema,
  getRiskScenarioSchema,
])

export type VantaQueryBody = z.output<typeof vantaQueryBodySchema>
