import { describe, expect, it, vi } from 'vitest'
import { runEmbeddedCli } from './embed'

const identity = { endpoint: 'https://sim.test', apiKey: 'fixture', workspaceId: 'workspace' }

describe('embedded CLI output ownership', () => {
  it('leaves host logging and process functions untouched through parallel streamed calls', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const exit = process.exit
    try {
      const results = await Promise.all(
        ['first', 'second'].map((name) =>
          runEmbeddedCli(['files', 'get', name], {
            ...identity,
            transport: async () => {
              console.log('host request %s', name)
              await Promise.resolve()
              console.error('host diagnostic %s', name)
              return new Response(
                new ReadableStream<Uint8Array>({
                  async start(controller) {
                    await Promise.resolve()
                    process.stdout.write('host stream output')
                    process.stderr.write('host stream diagnostic')
                    controller.enqueue(Buffer.from(JSON.stringify({ name })))
                    controller.close()
                  },
                }),
                { headers: { 'content-type': 'application/json' } }
              )
            },
          })
        )
      )
      expect(results).toEqual(
        ['first', 'second'].map((name) => ({
          exitCode: 0,
          stdout: JSON.stringify({ name }),
          stderr: '',
        }))
      )
      expect(console.log).toBe(log)
      expect(console.error).toBe(error)
      expect(process.stdout.write).toBe(stdout)
      expect(process.stderr.write).toBe(stderr)
      expect(process.exit).toBe(exit)
      expect(log).toHaveBeenCalledTimes(2)
      expect(error).toHaveBeenCalledTimes(2)
      expect(stdout).toHaveBeenCalledWith('host stream output')
      expect(stderr).toHaveBeenCalledWith('host stream diagnostic')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('keeps a download adapter diagnostic outside the CLI JSON result', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const result = await runEmbeddedCli(
      ['files', 'get', 'file', '--output-file', 'saved.json'],
      { ...identity, transport: async () => new Response('{}') },
      {
        writeFile: async (_path, stream) => {
          console.log('host saving file')
          await new Response(stream).text()
          console.log('host file saved')
        },
      }
    )
    expect(result.exitCode, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ path: 'saved.json', status: 'saved' })
    expect(log).toHaveBeenCalledTimes(2)
    expect(result.stderr).toBe('')
  })

  it('captures subcommand help and usage errors through Commander output configuration', async () => {
    const [help, invalid] = await Promise.all([
      runEmbeddedCli(['files', 'get', '--help'], identity),
      runEmbeddedCli(['files', 'get'], identity),
    ])
    expect(help.exitCode).toBe(0)
    expect(help.stdout).toContain('Usage:')
    expect(help.stderr).toBe('')
    expect(invalid.exitCode).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr).toContain('missing required argument')
  })

  it('answers a guessed flag with the command flags, and an id that opens with a dash with the escape', async () => {
    const transport = async () => {
      throw new Error('a parse error must not reach the API')
    }
    const [guessed, dashedId, noArguments, noOptions] = await Promise.all([
      runEmbeddedCli(['tables', 'rows', 'batch-delete', 'tbl_1', '--ids', 'row_1', '--yes'], {
        ...identity,
        transport,
      }),
      runEmbeddedCli(['audit-logs', 'get', '-X9abc'], { ...identity, transport }),
      runEmbeddedCli(['logs', 'list', '-X9abc'], { ...identity, transport }),
      runEmbeddedCli(['workspaces', 'get', 'ws_1', '--verbose'], { ...identity, transport }),
    ])
    expect(guessed.exitCode).toBe(1)
    expect(guessed.stderr).toContain("unknown option '--ids'")
    expect(guessed.stderr).toContain('Options for sim tables rows batch-delete:')
    expect(guessed.stderr).toContain('--row <value...>')
    expect(dashedId.exitCode).toBe(1)
    expect(dashedId.stderr).toContain('Example: sim audit-logs get -- -X9abc')
    expect(dashedId.stderr).not.toContain('Options for')
    // With no positional to escape into, an id-shaped token is just an unknown option.
    expect(noArguments.exitCode).toBe(1)
    expect(noArguments.stderr).toContain('Options for sim logs list:')
    expect(noArguments.stderr).not.toContain('Example:')
    // An empty list reads as truncated output rather than as an answer.
    expect(noOptions.exitCode).toBe(1)
    expect(noOptions.stderr).toContain('sim workspaces get takes no options.')
    expect(noOptions.stderr).not.toContain('Options for')
  })

  it('words the --yes refusal of listed rows by their count, and prints one document when none was deleted', async () => {
    const sent: unknown[] = []
    const transport = async (_input: unknown, init?: RequestInit) => {
      sent.push(init?.body)
      return new Response(JSON.stringify({ data: { deletedCount: 0, requestedCount: 2 } }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    const unconfirmed = await runEmbeddedCli(
      ['tables', 'rows', 'batch-delete', 'tbl_1', '--row-ids', 'row_1,row_2'],
      { ...identity, transport }
    )
    expect(unconfirmed.exitCode).toBe(1)
    expect(unconfirmed.stderr).toContain(
      'This deletes these 2 rows and cannot be undone. Re-run with --yes to confirm.'
    )
    expect(sent).toEqual([])
    const asJson = await runEmbeddedCli(
      ['tables', 'rows', 'batch-delete', 'tbl_1', '--row', '["row_1","row,2","row_3"]'],
      { ...identity, transport }
    )
    expect(asJson.stderr).toContain('This deletes these 3 rows and cannot be undone.')
    const escaped = await runEmbeddedCli(
      ['tables', 'rows', 'batch-delete', 'tbl_1', '--row', '@@row_1'],
      { ...identity, transport }
    )
    expect(escaped.stderr).toContain('This deletes this row and cannot be undone.')

    const missing = await runEmbeddedCli(
      ['tables', 'rows', 'batch-delete', 'tbl_1', '--row', 'row_1', 'row_2', '--yes'],
      { ...identity, transport }
    )
    expect(missing.exitCode).toBe(1)
    expect(missing.stdout).toBe('')
    expect(missing.stderr).toMatch(
      /^Error: Deleted nothing: none of the 2 requested rows were deleted\.\n.*requestedCount/s
    )
  })

  it('names the command a guessed flag belongs to one group down, by any spelling it answers to', async () => {
    const guessed = await runEmbeddedCli(
      ['tables', 'batch-delete', 'tbl_1', '--row-ids', 'row_1', '--yes'],
      {
        ...identity,
        transport: async () => {
          throw new Error('a parse error must not reach the API')
        },
      }
    )
    expect(guessed.exitCode).toBe(1)
    expect(guessed.stderr).toContain('--row-ids is an option of:\n')
    expect(guessed.stderr).toContain(
      '  sim tables rows batch-delete — Delete rows matching a filter'
    )
  })

  it('answers a flag guessed under another spelling with the full command respelled', async () => {
    const transport = async () => {
      throw new Error('a parse error must not reach the API')
    }
    const [dryRun, workflowId, path, uploadPath, movePath, unrelated, switchValue] =
      await Promise.all([
        runEmbeddedCli(
          ['workflows', 'operations', 'apply', 'wf_1', '--dry-run', '--operations', '[{"op":"x"}]'],
          { ...identity, transport }
        ),
        runEmbeddedCli(['logs', 'list', '--limit', '5', '--workflow-id=wf_1'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['files', 'list', '--path', 'files/Reports', '--recursive'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['files', 'upload', 'a.png', '--path', 'files/a.png'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['tables', 'move', '--table-ids', '["t_1"]', '--path', 'Archive'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['logs', 'list', '--verbose-id'], { ...identity, transport }),
        runEmbeddedCli(
          ['workflows', 'operations', 'apply', 'wf_1', '--operations', '[]', '--dry-run=false'],
          { ...identity, transport }
        ),
      ])
    expect(dryRun.exitCode).toBe(1)
    expect(dryRun.stderr).toContain(
      `Use --dry in place of --dry-run. Next: sim workflows operations apply wf_1 --operations '[{"op":"x"}]' --dry`
    )
    expect(workflowId.stderr).toContain(
      'Use --workflow in place of --workflow-id. Next: sim logs list --limit 5 --workflow wf_1'
    )
    expect(path.stderr).toContain(
      "Use --folder in place of --path. Next: sim files list --recursive --folder 'files/Reports'"
    )
    // An upload's path may carry the file's name, which --folder does not take.
    expect(uploadPath.stderr).not.toContain('in place of')
    // A move's path may be the destination (--to), while its --folder names folders to move.
    expect(movePath.stderr).not.toContain('in place of')
    expect(unrelated.stderr).not.toContain('in place of')
    // A switch takes no value, so no respelling of `--dry-run=false` would run.
    expect(switchValue.stderr).toContain("unknown option '--dry-run=false'")
    expect(switchValue.stderr).not.toContain('in place of')
  })

  it('respells an -id flag only as a flag that takes that id', async () => {
    const transport = async () => {
      throw new Error('a parse error must not reach the API')
    }
    const [sourceRunId, runId, folderId] = await Promise.all([
      runEmbeddedCli(['workflows', 'run', 'wf_1', '--source-run-id', 'r_1'], {
        ...identity,
        transport,
      }),
      runEmbeddedCli(['workflows', 'source', 'apply', '--dir', 'd', '--run-id', 'r_123'], {
        ...identity,
        transport,
      }),
      runEmbeddedCli(['logs', 'follow', '--folder-id', 'fld_x'], { ...identity, transport }),
    ])
    expect(sourceRunId.stderr).toContain(
      'Use --source-run in place of --source-run-id. Next: sim workflows run wf_1 --source-run r_1'
    )
    // --run dry-runs the draft and --folder takes a path, so neither is the id typed.
    expect(runId.exitCode).toBe(1)
    expect(runId.stderr).toContain("unknown option '--run-id'")
    expect(runId.stderr).not.toContain('in place of')
    expect(folderId.exitCode).toBe(1)
    expect(folderId.stderr).toContain("unknown option '--folder-id'")
    expect(folderId.stderr).not.toContain('in place of')
  })

  it('answers a value typed where a flag belongs with the command line that takes it', async () => {
    const transport = async () => {
      throw new Error('a parse error must not reach the API')
    }
    const [renamed, kbAsPositional, queryAsPositional, siblingFlag, handWritten] =
      await Promise.all([
        runEmbeddedCli(['files', 'rename', 'wf_1', 'report.pdf'], { ...identity, transport }),
        runEmbeddedCli(['knowledge', 'search', 'kb_1', '--query', 'leave'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['knowledge', 'search', 'leave policy', '--kb', 'kb_1'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['tables', 'rows', 'list', 'tbl_1', '--filter', '{}'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['files', 'upload', 'a.png', '--path', 'files/a.png'], {
          ...identity,
          transport,
        }),
      ])
    expect(renamed.exitCode).toBe(1)
    expect(renamed.stderr).toContain('"report.pdf" was passed as a positional; pass it as --name')
    expect(renamed.stderr).toContain('Example: sim files rename <fileId> --name <value>')
    expect(kbAsPositional.stderr).toContain('"kb_1" was passed as a positional; pass it as --kb')
    expect(queryAsPositional.exitCode).toBe(1)
    expect(queryAsPositional.stderr).toContain('Example: sim knowledge search --kb <value...>')
    expect(queryAsPositional.stderr).toContain('Options for sim knowledge search:')
    expect(siblingFlag.stderr).toContain('--filter is an option of:\n')
    expect(siblingFlag.stderr).toContain(
      '  sim tables rows query — Query rows with a filter and sort'
    )
    expect(handWritten.exitCode).toBe(1)
    expect(handWritten.stderr).toContain('Options for sim files upload:')
  })

  it('answers a JSON positional with its flag, and an option that took another flag as its value', async () => {
    const transport = async () => {
      throw new Error('a parse error must not reach the API')
    }
    const [positionalInput, swallowed, mockSwallowed, rootSwallowed, negated, fromFile] =
      await Promise.all([
        runEmbeddedCli(['workflows', 'run', 'wf_1', '--dry', '{"email":"a@b.co"}'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(
          ['workflows', 'run', 'wf_1', '--draft', '--allow', '--input', '{"email":"a@b.co"}'],
          { ...identity, transport }
        ),
        runEmbeddedCli(
          ['workflows', 'run', 'wf_1', '--mock', 'Fetch={}', '--mock', '--input', '{"a":1}'],
          { ...identity, transport }
        ),
        runEmbeddedCli(['workflows', 'run', 'wf_1', '--workspace', '--input', '{"a":1}'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['workflows', 'run', 'wf_1', '--dry', '--include-file-base64', '{"a":1}'], {
          ...identity,
          transport,
        }),
        runEmbeddedCli(['workflows', 'run', 'wf_1', '@input.json'], { ...identity, transport }),
      ])
    expect(positionalInput.exitCode).toBe(1)
    expect(positionalInput.stderr).toContain(
      `Example: sim workflows run wf_1 --dry --input '{"email":"a@b.co"}'`
    )
    expect(swallowed.exitCode).toBe(1)
    expect(swallowed.stderr).toContain('--allow took --input as its value; write --allow <block>:')
    expect(swallowed.stderr).toContain(
      `Example: sim workflows run wf_1 --draft --allow '<block>' --input '{"email":"a@b.co"}'`
    )
    expect(mockSwallowed.stderr).toContain(
      `Example: sim workflows run wf_1 --mock 'Fetch={}' --mock '<block>=<json|@file>' --input '{"a":1}'`
    )
    expect(rootSwallowed.stderr).toContain('--workspace took --input as its value')
    expect(fromFile.stderr).toContain("Example: sim workflows run wf_1 --input '@input.json'")
    expect(negated.stderr).toContain(
      `Example: sim workflows run wf_1 --include-file-base64 --dry --input '{"a":1}'`
    )
  })

  it('refuses --allow beside --draft with the dry run it meant, and runs --allow alone dry', async () => {
    const bodies: unknown[] = []
    const transport = async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ data: { runId: 'run_1', status: 'completed' } }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    const [draftAllow, draftMock, allowOnly] = await Promise.all([
      runEmbeddedCli(
        [
          '--workspace',
          'ws_9',
          'workflows',
          'run',
          'wf_1',
          '--draft',
          '--allow',
          'Save Lead',
          '--input',
          '{"a":1}',
        ],
        { ...identity, transport }
      ),
      runEmbeddedCli(['workflows', 'run', 'wf_1', '--draft', '--mock', 'Score={"s":1}'], {
        ...identity,
        transport,
      }),
      runEmbeddedCli(['workflows', 'run', 'wf_1', '--allow', 'Save Lead'], {
        ...identity,
        transport,
      }),
    ])
    expect(draftAllow.exitCode).toBe(1)
    expect(draftAllow.stderr).toContain('--draft runs every block and sends every write')
    expect(draftAllow.stderr).toContain(
      `Next: sim --workspace ws_9 workflows run wf_1 --dry --input '{"a":1}' --allow 'Save Lead'`
    )
    expect(draftMock.exitCode).toBe(1)
    expect(draftMock.stderr).toContain(`Next: sim workflows run wf_1 --dry --mock 'Score={"s":1}'`)
    expect(allowOnly.exitCode, allowOnly.stderr).toBe(0)
    expect(bodies).toEqual([
      expect.objectContaining({ run: { source: 'draft', dry: true, allow: ['Save Lead'] } }),
    ])
  })

  it('names the shape a JSON flag takes, beside the --yes it also lacks', async () => {
    const transport = async () => {
      throw new Error('a shape error must not reach the API')
    }
    const [wrapped, unconfirmed, confirmed] = await Promise.all([
      runEmbeddedCli(
        [
          'workflows',
          'operations',
          'apply',
          'wf_1',
          '--operations',
          '{"operations":[{"operation_type":"delete","block_id":"b1"}]}',
        ],
        { ...identity, transport }
      ),
      runEmbeddedCli(['workflows', 'operations', 'apply', 'wf_1', '--operations', '[]'], {
        ...identity,
        transport,
      }),
      runEmbeddedCli(
        [
          'workflows',
          'operations',
          'apply',
          'wf_1',
          '--yes',
          '--operations',
          '{"operation_type":"delete","block_id":"b1"}',
        ],
        { ...identity, transport }
      ),
    ])
    expect(wrapped.exitCode).toBe(1)
    expect(wrapped.stderr).toContain(
      `--operations must be a JSON array, e.g. --operations '[{"operation_type":"edit"`
    )
    expect(wrapped.stderr).toContain('Pass the array under its "operations" key itself')
    expect(wrapped.stderr).toContain('Also pass --yes: This edits the draft graph')
    expect(unconfirmed.stderr).toContain('Re-run with --yes to confirm.')
    expect(confirmed.exitCode).toBe(1)
    expect(confirmed.stderr).toContain('--operations must be a JSON array')
    expect(confirmed.stderr).not.toContain('Pass the array under')
  })

  it('names the wrapping object the server refused under a JSON flag', async () => {
    const result = await runEmbeddedCli(
      [
        'tables',
        'columns',
        'update',
        'tbl_1',
        '--column-name',
        'phone',
        '--updates',
        '{"updates":{"name":"mobile"}}',
      ],
      {
        ...identity,
        transport: async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 'BAD_REQUEST',
                message: 'body.updates: Unrecognized key: "updates"',
                details: [
                  {
                    code: 'unrecognized_keys',
                    keys: ['updates'],
                    path: ['updates'],
                    message: 'Unrecognized key: "updates"',
                  },
                ],
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } }
          ),
      }
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      '--updates takes the object itself: pass the value under its "updates" key'
    )
  })

  it('names the shape a body variant received and the flag that takes it', async () => {
    const transport = async () => {
      throw new Error('a shape error must not reach the API')
    }
    const [wrapped, oneRow, rowList] = await Promise.all([
      runEmbeddedCli(['tables', 'rows', 'create', 'tbl_1', '--rows', '{"rows":[{"a":1}]}'], {
        ...identity,
        transport,
      }),
      runEmbeddedCli(['tables', 'rows', 'create', 'tbl_1', '--rows', '{"a":1}'], {
        ...identity,
        transport,
      }),
      runEmbeddedCli(['tables', 'rows', 'create', 'tbl_1', '--data', '[{"a":1}]'], {
        ...identity,
        transport,
      }),
    ])
    expect(wrapped.exitCode).toBe(1)
    expect(wrapped.stderr).toContain(`e.g. --rows '[{"key":"value"}]'; got a JSON object`)
    expect(wrapped.stderr).toContain('Pass the array under its "rows" key itself')
    expect(wrapped.stderr).not.toContain('For that shape')
    expect(oneRow.stderr).toContain('For that shape use --data.')
    expect(rowList.stderr).toContain('--data must be a JSON object')
    expect(rowList.stderr).toContain('For that shape use --rows.')
  })
})
