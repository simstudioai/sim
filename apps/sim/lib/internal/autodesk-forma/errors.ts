/** A failed Autodesk Forma operation, carrying the HTTP status its handler responds with. */
export class AutodeskFormaOperationError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'AutodeskFormaOperationError'
  }
}
