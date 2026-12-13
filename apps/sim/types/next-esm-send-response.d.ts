/** Next ships no declarations for its ESM build; it exports what the CommonJS build declares. */
declare module 'next/dist/esm/server/send-response' {
  export { sendResponse } from 'next/dist/server/send-response'
}
