import type { ToolResponse } from '@/tools/types'

interface AecBaseParams {
  accessToken: string
  region?: string
}

interface AecPageParams {
  cursor?: string
  limit?: number
}

export type AecListHubsParams = AecBaseParams & AecPageParams

export interface AecListProjectsParams extends AecBaseParams, AecPageParams {
  hubId: string
}

export interface AecListElementGroupsParams extends AecBaseParams, AecPageParams {
  projectId: string
  filterQuery?: string
}

export interface AecQueryElementsParams extends AecBaseParams, AecPageParams {
  elementGroupId: string
  category?: string
  filterQuery?: string
}

export interface AecGetElementParams extends AecBaseParams, AecPageParams {
  elementId: string
}

export interface AecListPropertyDefinitionsParams extends AecBaseParams, AecPageParams {
  elementGroupId: string
  propertyNames?: string
}

export interface AecGetDistinctPropertyValuesParams extends AecBaseParams, AecPageParams {
  elementGroupId: string
  propertyName: string
  category?: string
  filterQuery?: string
  valuesLimit?: number
}

export interface AecCustomQueryParams extends AecBaseParams {
  query: string
  variables?: Record<string, unknown> | string
}

interface AecPage {
  nextCursor: string | null
  pageSize: number | null
}

interface AecHub {
  id: string | null
  name: string | null
}

interface AecProject {
  id: string | null
  name: string | null
  dataManagementProjectId: string | null
}

interface AecElementGroup {
  id: string | null
  name: string | null
  fileUrn: string | null
  fileVersionUrn: string | null
  versionNumber: number | null
  versionCreatedOn: string | null
  lastModifiedOn: string | null
  parentFolderId: string | null
  parentFolderName: string | null
}

export interface AecProperty {
  name: string | null
  value: unknown
  displayValue: string | null
  definitionId: string | null
  definitionName: string | null
  specification: string | null
  units: string | null
}

interface AecElement {
  id: string | null
  name: string | null
  externalElementId: string | null
  revitElementId: string | null
  properties: AecProperty[]
}

interface AecPropertyDefinition {
  id: string | null
  name: string | null
  specification: string | null
  description: string | null
  isHidden: boolean | null
  isReadOnly: boolean | null
  units: string | null
}

interface AecDistinctPropertyValues {
  definitionId: string | null
  values: Array<{ value: unknown; count: number | null }>
}

export interface AecListHubsResponse extends ToolResponse {
  output: AecPage & { hubs: AecHub[] }
}

export interface AecListProjectsResponse extends ToolResponse {
  output: AecPage & { projects: AecProject[] }
}

export interface AecListElementGroupsResponse extends ToolResponse {
  output: AecPage & { elementGroups: AecElementGroup[] }
}

export interface AecQueryElementsResponse extends ToolResponse {
  output: AecPage & { totalCount: number | null; elements: AecElement[] }
}

export interface AecGetElementResponse extends ToolResponse {
  output: AecPage & {
    id: string | null
    name: string | null
    elementGroupId: string | null
    elementGroupName: string | null
    properties: AecProperty[]
  }
}

export interface AecListPropertyDefinitionsResponse extends ToolResponse {
  output: AecPage & { propertyDefinitions: AecPropertyDefinition[] }
}

export interface AecGetDistinctPropertyValuesResponse extends ToolResponse {
  output: AecPage & { results: AecDistinctPropertyValues[] }
}

export interface AecCustomQueryResponse extends ToolResponse {
  output: {
    data: Record<string, unknown>
    pointValue: number | null
  }
}
