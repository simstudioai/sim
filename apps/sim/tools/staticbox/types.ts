import type { ToolResponse } from '@/tools/types'

export interface StaticBoxCheckPageParams {
  accessToken: string
  allowedHost: string
  pageUrl: string
  expectedText: string
}

export interface StaticBoxCheckPageResponse extends ToolResponse {
  output: {
    httpStatus: number
  }
}
