import type {
  mapLookerDashboard,
  mapLookerDashboardDetail,
  mapLookerExplore,
  mapLookerFolder,
  mapLookerLook,
  mapLookerModel,
  mapLookerQuery,
  mapLookerScheduledPlan,
  mapLookerSqlQuery,
  mapLookerUser,
} from '@/tools/looker/utils'
import type { ToolResponse } from '@/tools/types'

interface LookerAuth {
  accessToken: string
  instanceUrl: string
}

interface LookerPaged {
  limit?: number
  offset?: number
  sorts?: string
}

type Nullable<T> = T | null

type LookerQuery = ReturnType<typeof mapLookerQuery>
type LookerUser = ReturnType<typeof mapLookerUser>
type LookerFolder = ReturnType<typeof mapLookerFolder>
type LookerDashboard = ReturnType<typeof mapLookerDashboard>
type LookerDashboardDetail = ReturnType<typeof mapLookerDashboardDetail>
type LookerLook = ReturnType<typeof mapLookerLook>
type LookerScheduledPlan = ReturnType<typeof mapLookerScheduledPlan>
type LookerModel = ReturnType<typeof mapLookerModel>
type LookerExplore = ReturnType<typeof mapLookerExplore>
type LookerSqlQuery = ReturnType<typeof mapLookerSqlQuery>

/** The options every query run takes. */
export interface LookerRunOptionParams {
  resultFormat?: string
  limit?: number
  applyFormatting?: boolean
  applyVis?: boolean
  cache?: boolean
  cacheOnly?: boolean
  forceProduction?: boolean
  serverTableCalcs?: boolean
}

export interface LookerRunResultOutput {
  format: string
  data: unknown
  text: Nullable<string>
  rowCount: Nullable<number>
}

export interface LookerRunResultResponse extends ToolResponse {
  output: LookerRunResultOutput
}

/** The fields that define a query, shared by Create Query and Run Inline Query. */
export interface LookerQueryDefinitionParams {
  model: string
  view: string
  fields?: unknown
  filters?: unknown
  filterExpression?: string
  sorts?: unknown
  pivots?: unknown
  queryTimezone?: string
  dynamicFields?: string
  total?: boolean
}

export interface LookerRunLookParams extends LookerAuth, LookerRunOptionParams {
  lookId: string
}

export interface LookerRunQueryParams extends LookerAuth, LookerRunOptionParams {
  queryId: string
}

export type LookerRunInlineQueryParams = LookerAuth &
  LookerRunOptionParams &
  LookerQueryDefinitionParams

export interface LookerCreateQueryParams extends LookerAuth, LookerQueryDefinitionParams {
  queryLimit?: string
}

export interface LookerGetQueryParams extends LookerAuth {
  queryId: string
}

export interface LookerQueryResponse extends ToolResponse {
  output: { query: LookerQuery }
}

export interface LookerSearchDashboardsParams extends LookerAuth, LookerPaged {
  title?: string
  description?: string
  folderId?: string
  userId?: string
  dashboardId?: string
  slug?: string
  deleted?: boolean
  filterOr?: boolean
}

export interface LookerSearchDashboardsResponse extends ToolResponse {
  output: { dashboards: LookerDashboard[]; count: number }
}

export interface LookerGetDashboardParams extends LookerAuth {
  dashboardId: string
}

export interface LookerGetDashboardResponse extends ToolResponse {
  output: { dashboard: LookerDashboardDetail }
}

export interface LookerSearchLooksParams extends LookerAuth, LookerPaged {
  title?: string
  description?: string
  folderId?: string
  userId?: string
  lookId?: string
  queryId?: string
  deleted?: boolean
  filterOr?: boolean
}

export interface LookerSearchLooksResponse extends ToolResponse {
  output: { looks: LookerLook[]; count: number }
}

export interface LookerGetLookParams extends LookerAuth {
  lookId: string
}

export interface LookerGetLookResponse extends ToolResponse {
  output: { look: LookerLook & { query: Nullable<LookerQuery>; url: Nullable<string> } }
}

export interface LookerSearchFoldersParams extends LookerAuth, LookerPaged {
  name?: string
  parentId?: string
  creatorId?: string
  folderId?: string
  isSharedRoot?: boolean
  isUsersRoot?: boolean
  filterOr?: boolean
}

export interface LookerFoldersResponse extends ToolResponse {
  output: { folders: LookerFolder[]; count: number }
}

export interface LookerGetFolderParams extends LookerAuth {
  folderId: string
}

export interface LookerGetFolderResponse extends ToolResponse {
  output: { folder: LookerFolder }
}

export interface LookerListFolderChildrenParams extends LookerAuth, LookerPaged {
  folderId: string
}

export interface LookerListModelsParams extends LookerAuth {
  limit?: number
  offset?: number
  excludeEmpty?: boolean
  excludeHidden?: boolean
  includeInternal?: boolean
  includeSelfService?: boolean
}

export interface LookerListModelsResponse extends ToolResponse {
  output: { models: LookerModel[]; count: number }
}

export interface LookerGetModelParams extends LookerAuth {
  modelName: string
}

export interface LookerGetModelResponse extends ToolResponse {
  output: { model: LookerModel }
}

export interface LookerGetExploreParams extends LookerAuth {
  modelName: string
  exploreName: string
}

export interface LookerGetExploreResponse extends ToolResponse {
  output: { explore: LookerExplore }
}

export interface LookerListScheduledPlansParams extends LookerAuth {
  userId?: string
  allUsers?: boolean
}

export interface LookerListScheduledPlansResponse extends ToolResponse {
  output: { scheduledPlans: LookerScheduledPlan[]; count: number }
}

export interface LookerGetScheduledPlanParams extends LookerAuth {
  scheduledPlanId: string
}

export interface LookerRunScheduledPlanOnceParams extends LookerAuth {
  scheduledPlanId: string
  overrides?: unknown
}

export interface LookerScheduledPlanResponse extends ToolResponse {
  output: { scheduledPlan: LookerScheduledPlan }
}

export type LookerGetCurrentUserParams = LookerAuth

export interface LookerUserResponse extends ToolResponse {
  output: { user: LookerUser }
}

export type LookerListUsersParams = LookerAuth & LookerPaged

export interface LookerSearchUsersParams extends LookerAuth, LookerPaged {
  firstName?: string
  lastName?: string
  email?: string
  userId?: string
  groupId?: string
  isDisabled?: boolean
  isServiceAccount?: boolean
  filterOr?: boolean
}

export interface LookerUsersResponse extends ToolResponse {
  output: { users: LookerUser[]; count: number }
}

export interface LookerCreateSqlQueryParams extends LookerAuth {
  sql: string
  connectionName?: string
  modelName?: string
}

export interface LookerCreateSqlQueryResponse extends ToolResponse {
  output: { sqlQuery: LookerSqlQuery }
}

export interface LookerRunSqlQueryParams extends LookerAuth {
  slug: string
  resultFormat?: string
}
