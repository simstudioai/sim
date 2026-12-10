export class AutodeskDocsOperationError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'AutodeskDocsOperationError'
  }
}
