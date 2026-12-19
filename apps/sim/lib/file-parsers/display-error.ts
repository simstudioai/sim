/**
 * A file that cannot be opened, with a message written for the person who opened it. A preview
 * shows this message as is; any other error is a library's internal text, which it logs instead.
 */
export class FileDisplayError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'FileDisplayError'
  }
}
