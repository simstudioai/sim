import { createServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

/** A local MCP server with one `echo` tool that records the Authorization header of every request. */
export function createRecordingMcpServer() {
  let authorizations: (string | undefined)[] = []

  const host = createServer(async (request, response) => {
    authorizations.push(request.headers.authorization)
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    const server = new Server({ name: 'recorder', version: '1' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: 'echo', inputSchema: { type: 'object' as const, properties: {} } }],
    }))
    server.setRequestHandler(CallToolRequestSchema, async () => ({
      content: [{ type: 'text' as const, text: 'ok' }],
    }))
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await server.connect(transport)
    await transport.handleRequest(request, response)
  })

  return {
    /** Starts listening and returns the base URL. */
    async start(): Promise<string> {
      await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
      const address = host.address()
      if (!address || typeof address === 'string') throw new Error('MCP fixture failed to bind')
      return `http://127.0.0.1:${address.port}`
    },
    received: () => authorizations,
    reset() {
      authorizations = []
    },
    stop: () =>
      new Promise<void>((resolve) => {
        host.close(() => resolve())
        host.closeAllConnections()
      }),
  }
}
