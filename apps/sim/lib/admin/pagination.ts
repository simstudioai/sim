/** A page of an Admin API list, after the contract clamped it. */
export interface AdminPageInput {
  limit: number
  offset: number
}

export function adminPagination(total: number, limit: number, offset: number) {
  return { total, limit, offset, hasMore: offset + limit < total }
}
