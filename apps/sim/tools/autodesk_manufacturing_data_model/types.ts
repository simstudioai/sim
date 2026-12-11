import type { ToolResponse } from '@/tools/types'

interface MfgBaseParams {
  accessToken: string
  region?: string
}

interface MfgPageParams {
  cursor?: string
  limit?: number
}

interface MfgPage {
  nextCursor: string | null
  pageSize: number | null
}

export interface MfgListHubsParams extends MfgBaseParams, MfgPageParams {
  allRegions?: boolean
}

export interface MfgListProjectsParams extends MfgBaseParams, MfgPageParams {
  hubId: string
  projectName?: string
  archived?: boolean | string
}

export interface MfgListFoldersParams extends MfgBaseParams, MfgPageParams {
  projectId: string
  folderId?: string
}

export interface MfgListItemsParams extends MfgBaseParams, MfgPageParams {
  hubId?: string
  folderId?: string
  projectId?: string
  itemName?: string
  itemType?: string
}

export interface MfgGetDesignParams extends MfgBaseParams {
  hubId: string
  itemId: string
}

export interface MfgGetBomParams extends MfgBaseParams, MfgPageParams {
  componentId?: string
  componentState?: string
  composition?: string
  depth?: number
}

export interface MfgGetAssemblyParams extends MfgBaseParams, MfgPageParams {
  modelId: string
  depth?: number
}

export interface MfgGetPhysicalPropertiesParams extends MfgBaseParams {
  modelId: string
  waitForCompletion?: boolean
  maxWaitSeconds?: number
}

export interface MfgGetComponentParams extends MfgBaseParams {
  componentId: string
  propertyScope?: string
  propertyNames?: string
}

export interface MfgSearchParams extends MfgBaseParams, MfgPageParams {
  hubId: string
  searchQuery: string
  resultTypes?: string
}

export interface MfgCustomQueryParams extends MfgBaseParams {
  query: string
  variables?: Record<string, unknown> | string
}

interface MfgHub {
  id: string | null
  name: string | null
  region: string | null
  hubDataVersion: string | null
  dataManagementHubId: string | null
}

interface MfgProject {
  id: string | null
  name: string | null
  isArchived: boolean | null
  projectStatus: string | null
  fusionWebUrl: string | null
  dataManagementProjectId: string | null
}

interface MfgFolder {
  id: string | null
  name: string | null
  path: string | null
  objectCount: number | null
  lastModifiedOn: string | null
}

interface MfgItem {
  type: string | null
  id: string | null
  name: string | null
  extensionType: string | null
  mimeType: string | null
  size: string | null
  lastModifiedOn: string | null
  tipRootModelId: string | null
}

export interface MfgComponentSummary {
  id: string | null
  name: string | null
  partNumber: string | null
  hasChildren: boolean | null
}

interface MfgBomRelation {
  id: string | null
  sequenceNumber: number | null
  quantity: unknown
  quantityDisplay: string | null
  toComponentState: string | null
  toComponent: (MfgComponentSummary & { modelId: string | null }) | null
}

interface MfgAssemblyRelation {
  id: string | null
  createdOn: string | null
  isDistributedDesign: boolean | null
  toModelInstanceIndex: number | null
  fromModelId: string | null
  fromModelName: string | null
  toModelId: string | null
  toModelName: string | null
}

export interface MfgMeasure {
  value: unknown
  displayValue: string | null
  unit: string | null
}

export interface MfgListHubsResponse extends ToolResponse {
  output: MfgPage & { hubs: MfgHub[] }
}

export interface MfgListProjectsResponse extends ToolResponse {
  output: MfgPage & { projects: MfgProject[] }
}

export interface MfgListFoldersResponse extends ToolResponse {
  output: MfgPage & { folders: MfgFolder[] }
}

export interface MfgListItemsResponse extends ToolResponse {
  output: MfgPage & { items: MfgItem[] }
}

export interface MfgGetDesignResponse extends ToolResponse {
  output: {
    type: string | null
    id: string | null
    name: string | null
    extensionType: string | null
    hubId: string | null
    hubName: string | null
    projectId: string | null
    projectName: string | null
    modelId: string | null
    modelName: string | null
    componentId: string | null
    componentName: string | null
    partNumber: string | null
  }
}

export interface MfgGetBomResponse extends ToolResponse {
  output: MfgPage & {
    component: (MfgComponentSummary & { componentState: string | null }) | null
    relations: MfgBomRelation[]
  }
}

export interface MfgGetAssemblyResponse extends ToolResponse {
  output: MfgPage & {
    modelId: string | null
    modelName: string | null
    relations: MfgAssemblyRelation[]
  }
}

export interface MfgGetPhysicalPropertiesResponse extends ToolResponse {
  output: {
    modelId: string | null
    modelName: string | null
    status: string | null
    mass: MfgMeasure | null
    volume: MfgMeasure | null
    area: MfgMeasure | null
    density: MfgMeasure | null
    boundingBox: {
      length: MfgMeasure | null
      width: MfgMeasure | null
      height: MfgMeasure | null
    } | null
  }
}

export interface MfgProperty {
  name: string | null
  value: unknown
  displayValue: string | null
  definitionId: string | null
  specification: string | null
  units: string | null
}

export interface MfgGetComponentResponse extends ToolResponse {
  output: {
    id: string | null
    name: string | null
    partNumber: string | null
    description: string | null
    materialName: string | null
    properties: MfgProperty[]
  }
}

interface MfgSearchResult {
  name: string | null
  score: number | null
  type: string | null
  id: string | null
  matches: Array<{ propertyId: string | null; text: string | null }>
}

export interface MfgSearchResponse extends ToolResponse {
  output: MfgPage & { results: MfgSearchResult[] }
}

export interface MfgCustomQueryResponse extends ToolResponse {
  output: {
    data: Record<string, unknown>
    pointValue: number | null
  }
}
