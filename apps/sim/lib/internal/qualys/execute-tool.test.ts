import { gzipSync } from 'node:zlib'
import { createExecutionContext } from '@sim/testing'
import JSZip from 'jszip'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executeQualysTool } from '@/lib/internal/qualys/execute-tool'
import { isInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'

const CREDENTIAL = { accessToken: 'qualys-jwt', domain: 'us2' }

function call(toolId: string, input: Record<string, unknown> = {}): InternalToolOperationCall {
  return {
    toolId,
    input: { ...CREDENTIAL, ...input },
    headers: new Headers({ 'content-type': 'application/json' }),
    context: {
      ...createExecutionContext({ workflowId: 'workflow-1' }),
      workspaceId: 'workspace-1',
      userId: 'user-1',
    },
    requestId: 'request-1',
  }
}

async function json(result: Awaited<ReturnType<typeof executeQualysTool>>) {
  if (!(result instanceof Response)) throw new Error('Expected a JSON response')
  return { status: result.status, headers: result.headers, body: await result.json() }
}

/**
 * The layout of the documented "highest contributing CVEs" detection sample: CDATA values wrapped
 * in indentation, mixed-case factor names, CISA dates as epoch milliseconds, the keep-alive
 * comments long replies carry, and the truncation warning Qualys appends when more hosts match.
 */
const DETECTIONS_XML = `<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE HOST_LIST_VM_DETECTION_OUTPUT SYSTEM "
<qualys_base_url>/api/6.0/fo/asset/host/vm/detection/dtd/output.dtd">
<HOST_LIST_VM_DETECTION_OUTPUT>
    <RESPONSE>
        <DATETIME>2025-10-23T05:42:36Z</DATETIME>
        <!-- keep-alive -->
        <HOST_LIST>
            <!-- keep-alive -->
            <HOST>
                <ID>6885818</ID>
                <ASSET_ID>12345678</ASSET_ID>
                <IP>10.0.0.8</IP>
                <TRACKING_METHOD>QAGENT</TRACKING_METHOD>
                <OS>
                    <![CDATA[Windows Server 2019]]>
                </OS>
                <QG_HOSTID>
                    <![CDATA[0b3c6a8e-agent]]>
                </QG_HOSTID>
                <DETECTION_LIST>
                    <DETECTION>
                        <UNIQUE_VULN_ID>90073262</UNIQUE_VULN_ID>
                        <QID>91541</QID>
                        <TYPE>Confirmed</TYPE>
                        <SEVERITY>5</SEVERITY>
                        <STATUS>Active</STATUS>
                        <QDS severity="CRITICAL">100</QDS>
                        <QDS_FACTORS>
                            <QDS_FACTOR name="exploit_maturity">
                                <![CDATA[weaponized,poc]]>
                            </QDS_FACTOR>
                            <QDS_FACTOR name="CISA_vuln">
                                <![CDATA[YES]]>
                            </QDS_FACTOR>
                            <QDS_FACTOR name="CISA_DUE_DATE">
                                <![CDATA[1643068800000]]>
                            </QDS_FACTOR>
                        </QDS_FACTORS>
                    </DETECTION>
                </DETECTION_LIST>
            </HOST>
        </HOST_LIST>
        <WARNING>
            <CODE>1980</CODE>
            <TEXT>1 record limit exceeded. Use URL to get next batch of results.</TEXT>
            <URL><![CDATA[https://qualysapi.qg2.apps.qualys.com/api/6.0/fo/asset/host/vm/detection/?action=list&truncation_limit=1&id_min=6885819]]></URL>
        </WARNING>
    </RESPONSE>
</HOST_LIST_VM_DETECTION_OUTPUT>`

const CSV = 'Asset Name,Patch Title,Status,Reason Code\nhost-1,KB5034441,Failed,5\n'

const mockFetch = vi.fn<typeof fetch>()

describe('executeQualysTool', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    vi.stubGlobal('fetch', mockFetch)
  })

  it("reads detections from the platform's API server and returns the next page and the KEV flag", async () => {
    let request: Request | undefined
    mockFetch.mockImplementation(async (input, init) => {
      request = new Request(input, init)
      return new Response(DETECTIONS_XML, { headers: { 'Content-Type': 'text/xml' } })
    })

    const { status, body } = await json(
      await executeQualysTool(
        call('qualys_list_host_detections', { severities: '4-5', truncationLimit: '1' })
      )
    )

    expect(status).toBe(200)
    const url = new URL(request?.url ?? '')
    expect(url.origin).toBe('https://qualysapi.qg2.apps.qualys.com')
    expect(url.searchParams.get('severities')).toBe('4-5')
    expect(url.searchParams.get('truncation_limit')).toBe('1')
    expect(request?.headers.get('authorization')).toBe('Bearer qualys-jwt')
    expect(request?.redirect).toBe('error')
    expect(body.output).toMatchObject({ hostCount: 1, truncated: true, nextIdMin: '6885819' })
    const [host] = body.output.hosts
    expect(host).toMatchObject({
      id: '6885818',
      os: 'Windows Server 2019',
      agentId: '0b3c6a8e-agent',
    })
    expect(host.detections[0]).toMatchObject({
      qid: 91541,
      qds: 100,
      qdsSeverity: 'CRITICAL',
      cisaVuln: true,
      cisaDueDate: 1643068800000,
    })
  })

  it('reports the last page when Qualys sends no truncation warning', async () => {
    const lastPage = DETECTIONS_XML.replace(/<WARNING>[\s\S]*<\/WARNING>/, '')
    mockFetch.mockImplementation(async () => new Response(lastPage))

    const { body } = await json(await executeQualysTool(call('qualys_list_host_detections')))

    expect(body.output).toMatchObject({ truncated: false, nextIdMin: null })
  })

  it.each([
    ['qids', '105943&action=purge'],
    ['severities', '4-5&ids=1'],
    ['idMin', '10;drop'],
    ['detectionUpdatedSince', 'yesterday'],
  ])('refuses %s %j before calling Qualys', async (field, value) => {
    const { status, body } = await json(
      await executeQualysTool(call('qualys_list_host_detections', { [field]: value }))
    )

    expect(status).toBe(400)
    expect(body.error).toContain(field)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it.each([
    [
      'qualys_list_host_detections',
      { qids: [91541, '90000-90010'], hostIds: 6885818 },
      { qids: '91541,90000-90010', ids: '6885818' },
    ],
    ['qualys_get_asset', { assetId: 12345678 }, { assetId: '12345678' }],
    [
      'qualys_get_cve_scores',
      { cves: ['CVE-2021-44228', 'cve-2023-4863'] },
      { cve: 'CVE-2021-44228,CVE-2023-4863' },
    ],
  ])(
    'sends the numbers and arrays an agent passes to %s as Qualys text',
    async (toolId, input, sent) => {
      let request: Request | undefined
      mockFetch.mockImplementation(async (url, init) => {
        request = new Request(url, init)
        return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
      })

      await executeQualysTool(call(toolId, input))

      const query = new URL(request?.url ?? 'https://not-sent.invalid').searchParams
      expect(Object.fromEntries(Object.keys(sent).map((key) => [key, query.get(key)]))).toEqual(
        sent
      )
    }
  )

  it('refuses a platform outside the fixed list before calling Qualys', async () => {
    const { status } = await json(
      await executeQualysTool(call('qualys_list_hosts', { domain: 'evil.example' }))
    )

    expect(status).toBe(400)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['qualys_list_hosts', {}],
    ['qualys_list_host_detections', {}],
    ['qualys_get_kb_vulnerabilities', { qids: '91541' }],
  ])('fails %s when a 200 carries an HTML page instead of results', async (toolId, input) => {
    mockFetch.mockImplementation(
      async () =>
        new Response('<html><body><h1>Service unavailable</h1></body></html>', {
          headers: { 'Content-Type': 'text/html' },
        })
    )

    const { status, body } = await json(await executeQualysTool(call(toolId, input)))

    expect(status).toBe(502)
    expect(body.error).toContain('unexpected reply')
  })

  it('surfaces the code and text of a Qualys error sent with a 200', async () => {
    mockFetch.mockImplementation(
      async () =>
        new Response(
          '<SIMPLE_RETURN><RESPONSE><CODE>999</CODE><TEXT>Internal error. Please contact customer support.</TEXT></RESPONSE></SIMPLE_RETURN>',
          { headers: { 'Content-Type': 'text/xml' } }
        )
    )

    const { status, body } = await json(
      await executeQualysTool(call('qualys_list_host_detections'))
    )

    expect(status).toBe(502)
    expect(body.error).toContain('code 999')
    expect(body.error).toContain('Internal error')
  })

  it("turns Qualys's 409 rate limit into a 429 that carries the wait", async () => {
    mockFetch.mockImplementation(
      async () =>
        new Response(
          '<SIMPLE_RETURN><RESPONSE><CODE>1965</CODE><TEXT>This API cannot be run again for another 47 seconds.</TEXT></RESPONSE></SIMPLE_RETURN>',
          { status: 409, headers: { 'X-RateLimit-ToWait-Sec': '47' } }
        )
    )

    const { status, headers, body } = await json(
      await executeQualysTool(call('qualys_list_host_detections'))
    )

    expect(status).toBe(429)
    expect(headers.get('Retry-After')).toBe('47')
    expect(body.error).toContain('47 seconds')
  })

  it('keeps a non-limit 409 on the API server as a request error', async () => {
    mockFetch.mockImplementation(
      async () =>
        new Response(
          '<SIMPLE_RETURN><RESPONSE><CODE>1905</CODE><TEXT>parameter has invalid value</TEXT></RESPONSE></SIMPLE_RETURN>',
          { status: 409 }
        )
    )

    const { status, body } = await json(await executeQualysTool(call('qualys_list_hosts')))

    expect(status).toBe(409)
    expect(body.error).toContain('code 1905')
  })

  it('keeps a gateway 409 with no limit code or wait as a request error with its message', async () => {
    mockFetch.mockImplementation(async () =>
      Response.json(
        {
          _error: {
            code: 409,
            errorCode: '2501',
            message: 'Another change to this job is in progress',
          },
        },
        { status: 409 }
      )
    )

    const { status, body } = await json(
      await executeQualysTool(call('qualys_pm_get_job', { jobId: 'job-1' }))
    )

    expect(status).toBe(409)
    expect(body.error).toContain('code 2501')
    expect(body.error).toContain('Another change to this job is in progress')
  })

  it('does not read a zero wait header on a 409 as a rate limit', async () => {
    mockFetch.mockImplementation(
      async () =>
        new Response(
          '<SIMPLE_RETURN><RESPONSE><CODE>2003</CODE><TEXT>The EULA has not been accepted.</TEXT></RESPONSE></SIMPLE_RETURN>',
          { status: 409, headers: { 'X-RateLimit-ToWait-Sec': '0' } }
        )
    )

    const { status, body } = await json(await executeQualysTool(call('qualys_list_hosts')))

    expect(status).toBe(409)
    expect(body.error).toContain('code 2003')
  })

  it('fails CVE scores when Qualys answers 200 with an empty body', async () => {
    mockFetch.mockImplementation(
      async () => new Response('', { headers: { 'Content-Type': 'application/json' } })
    )

    const { status } = await json(
      await executeQualysTool(call('qualys_get_cve_scores', { cves: 'CVE-2021-44228' }))
    )

    expect(status).toBe(502)
  })

  it('explains on a VMDR 401 that these reads need an API-client token', async () => {
    mockFetch.mockImplementation(async () => new Response('', { status: 401 }))

    const { status, body } = await json(await executeQualysTool(call('qualys_list_hosts')))

    expect(status).toBe(401)
    expect(body.error).toContain('Qualys rejected the token for vulnerability and host reads')
    expect(body.error).toContain('Reconnect with an API client')
  })

  it('reads Patch Management with the same token, and keeps the plain reconnect hint on its 401', async () => {
    mockFetch.mockResolvedValueOnce(Response.json([]))
    const ok = await json(await executeQualysTool(call('qualys_pm_list_reports')))
    expect(ok.status).toBe(200)

    mockFetch.mockResolvedValueOnce(new Response('', { status: 401 }))
    const refused = await json(await executeQualysTool(call('qualys_pm_list_reports')))
    expect(refused.status).toBe(401)
    expect(refused.body.error).toContain('Qualys did not accept the credential')
    expect(refused.body.error).not.toContain('vulnerability and host reads')
  })

  it('accepts a lower-case platform and keeps installed patch IDs sent as plain strings', async () => {
    let request: Request | undefined
    mockFetch.mockImplementation(async (input, init) => {
      request = new Request(input, init)
      return Response.json([
        {
          id: 'asset-1',
          platform: 'Linux',
          missingPatches: [{ id: 'fb9f585c-0001' }],
          installedPatches: ['5e4ebe5d-9d46-3945-aa8b-36e123075b5a'],
        },
      ])
    })

    const { status, body } = await json(
      await executeQualysTool(call('qualys_pm_list_assets', { platform: 'linux' }))
    )

    expect(status).toBe(200)
    expect(new URL(request?.url ?? '').searchParams.get('platform')).toBe('Linux')
    expect(body.output.assets[0].missingPatches).toEqual(['fb9f585c-0001'])
    expect(body.output.assets[0].installedPatches).toEqual(['5e4ebe5d-9d46-3945-aa8b-36e123075b5a'])
  })

  describe('report download', () => {
    async function download(body: BodyInit) {
      mockFetch.mockImplementation(async () => new Response(body))
      return executeQualysTool(call('qualys_pm_download_report', { reportId: 'r-1' }))
    }

    it.each([
      ['gzip', () => gzipSync(Buffer.from(CSV))],
      [
        'zip',
        async () => {
          const zip = new JSZip()
          zip.file('job-progress.csv', CSV)
          return zip.generateAsync({ type: 'nodebuffer' })
        },
      ],
      ['none', () => Buffer.from(CSV)],
    ] as const)('returns the CSV from a %s download', async (compression, build) => {
      const result = await download(new Uint8Array(await build()))

      expect(isInternalToolFileResult(result)).toBe(true)
      if (!isInternalToolFileResult(result)) return
      expect(result.files[0]?.buffer.toString('utf8')).toBe(CSV)
      const presented = result.present([
        {
          id: 'f',
          name: 'qualys-report-r-1.csv',
          size: CSV.length,
          type: 'text/csv',
          url: '',
          key: '',
        },
      ]) as { output: { compression: string; reasonCodes: unknown[] } }
      expect(presented.output.compression).toBe(compression)
      expect(presented.output.reasonCodes.length).toBeGreaterThan(0)
    })

    it('fails a damaged gzip as a bad report, not as too large', async () => {
      const damaged = gzipSync(Buffer.from(CSV)).subarray(0, 12)

      const { status, body } = await json(await download(new Uint8Array(damaged)))

      expect(status).toBe(502)
      expect(body.error).toContain('could not be decompressed')
    })

    it('refuses a PDF instead of saving it as CSV', async () => {
      const { status } = await json(await download('%PDF-1.7\n...'))

      expect(status).toBe(502)
    })
  })
})
