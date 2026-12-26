// AUTO-GENERATED FILE. DO NOT EDIT.
// Generated from the Mothership worker packages/contracts/tool-catalog-v1.json with Sim-owned Assistant input contracts
//

export type JsonSchema = unknown

export interface ToolRuntimeSchemaEntry {
  parameters?: JsonSchema
  resultSchema?: JsonSchema
}

export const TOOL_RUNTIME_SCHEMAS: Record<string, ToolRuntimeSchemaEntry> = {
  apply_file_edit: {
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
        },
      },
      required: ['content'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        data: {
          type: 'object',
        },
        message: {
          type: 'string',
        },
        success: {
          type: 'boolean',
        },
      },
      required: ['success', 'message'],
    },
  },
  auth: {
    parameters: {
      properties: {
        request: {
          type: 'string',
        },
      },
      required: ['request'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  browser: {
    parameters: {
      properties: {
        sessionId: {
          type: 'string',
        },
        task: {
          type: 'string',
        },
        title: {
          maxLength: 120,
          minLength: 1,
          type: 'string',
        },
      },
      required: ['title'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  browser_batch: {
    parameters: {
      additionalProperties: false,
      properties: {
        actions: {
          items: {
            additionalProperties: false,
            properties: {
              args: {
                type: 'object',
              },
              tool: {
                enum: [
                  'browser_click',
                  'browser_click_at',
                  'browser_type',
                  'browser_insert_text',
                  'browser_press_key',
                  'browser_scroll',
                  'browser_select_option',
                  'browser_set_checked',
                  'browser_hover',
                ],
                type: 'string',
              },
            },
            required: ['tool', 'args'],
            type: 'object',
          },
          maxItems: 8,
          minItems: 2,
          type: 'array',
        },
        observe: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
            },
          },
        },
      },
      required: ['actions'],
      type: 'object',
    },
    resultSchema: {
      type: 'object',
      properties: {
        completed: {
          type: 'boolean',
        },
        completedCount: {
          type: 'number',
        },
        error: {
          type: 'string',
        },
        results: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              index: {
                type: 'number',
              },
              result: {
                type: 'object',
              },
              tool: {
                type: 'string',
              },
            },
            required: ['index', 'tool', 'result'],
          },
        },
        stoppedBy: {
          type: 'string',
          enum: ['failure', 'page-change'],
        },
        stoppedIndex: {
          type: 'number',
        },
      },
      required: ['completed', 'completedCount', 'results'],
    },
  },
  browser_click: {
    parameters: {
      type: 'object',
      properties: {
        button: {
          type: 'string',
          enum: ['left', 'right', 'middle'],
        },
        clickCount: {
          type: 'number',
        },
        dialog: {
          type: 'object',
          properties: {
            accept: {
              type: 'boolean',
            },
          },
          required: ['accept'],
        },
        elementId: {
          type: 'number',
        },
        holdMs: {
          type: 'integer',
          minimum: 0,
          maximum: 10000,
        },
        modifiers: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['Shift', 'Alt', 'Control', 'Meta', 'Mod'],
          },
        },
        observe: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
            },
          },
        },
      },
      required: ['elementId'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        activation: {
          type: 'string',
        },
        activeTab: {
          type: 'object',
          properties: {
            tabId: {
              type: 'string',
            },
            url: {
              type: 'string',
            },
          },
        },
        dialogs: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        dispatched: {
          type: 'boolean',
        },
        effect: {
          type: 'object',
          properties: {
            dialogChanged: {
              type: 'boolean',
            },
            domChanged: {
              type: 'boolean',
            },
            fieldChanged: {
              type: 'boolean',
            },
            focusChanged: {
              type: 'boolean',
            },
            popupChanged: {
              type: 'boolean',
            },
            scrollChanged: {
              type: 'boolean',
            },
            tabChanged: {
              type: 'boolean',
            },
            targetChanged: {
              type: 'boolean',
            },
            titleChanged: {
              type: 'boolean',
            },
            urlChanged: {
              type: 'boolean',
            },
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        element: {
          type: 'string',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        obstructedAfterNavigation: {
          type: 'boolean',
        },
        possibleEffectObserved: {
          type: 'boolean',
        },
        refRecovered: {
          type: 'boolean',
        },
        trusted: {
          type: 'boolean',
        },
      },
      required: ['dispatched'],
    },
  },
  browser_click_at: {
    parameters: {
      type: 'object',
      properties: {
        button: {
          type: 'string',
          enum: ['left', 'right', 'middle'],
        },
        clickCount: {
          type: 'number',
        },
        dialog: {
          type: 'object',
          properties: {
            accept: {
              type: 'boolean',
            },
          },
          required: ['accept'],
        },
        holdMs: {
          type: 'integer',
          minimum: 0,
          maximum: 10000,
        },
        modifiers: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['Shift', 'Alt', 'Control', 'Meta', 'Mod'],
          },
        },
        x: {
          type: 'number',
        },
        y: {
          type: 'number',
        },
      },
      required: ['x', 'y'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        activeTab: {
          type: 'object',
          properties: {
            tabId: {
              type: 'string',
            },
            url: {
              type: 'string',
            },
          },
        },
        clickCount: {
          type: 'number',
        },
        clickedAt: {
          type: 'object',
          properties: {
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
        },
        dialogs: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        dispatched: {
          type: 'boolean',
        },
        effect: {
          type: 'object',
          properties: {
            dialogChanged: {
              type: 'boolean',
            },
            domChanged: {
              type: 'boolean',
            },
            fieldChanged: {
              type: 'boolean',
            },
            focusChanged: {
              type: 'boolean',
            },
            popupChanged: {
              type: 'boolean',
            },
            scrollChanged: {
              type: 'boolean',
            },
            tabChanged: {
              type: 'boolean',
            },
            targetChanged: {
              type: 'boolean',
            },
            titleChanged: {
              type: 'boolean',
            },
            urlChanged: {
              type: 'boolean',
            },
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        possibleEffectObserved: {
          type: 'boolean',
        },
        target: {
          type: 'string',
        },
        targetCursor: {
          type: 'string',
        },
        trusted: {
          type: 'boolean',
        },
      },
      required: ['dispatched'],
    },
  },
  browser_close_tab: {
    parameters: {
      type: 'object',
      properties: {
        tabId: {
          type: 'string',
        },
      },
      required: ['tabId'],
    },
    resultSchema: undefined,
  },
  browser_drag: {
    parameters: {
      type: 'object',
      properties: {
        durationMs: {
          type: 'integer',
          minimum: 0,
          maximum: 10000,
        },
        fromElementId: {
          type: 'number',
        },
        fromX: {
          type: 'number',
        },
        fromY: {
          type: 'number',
        },
        toElementId: {
          type: 'number',
        },
        toX: {
          type: 'number',
        },
        toY: {
          type: 'number',
        },
        via: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              x: {
                type: 'number',
              },
              y: {
                type: 'number',
              },
            },
            required: ['x', 'y'],
          },
          maxItems: 20,
        },
      },
    },
    resultSchema: {
      type: 'object',
      properties: {
        dialogs: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        dispatched: {
          type: 'boolean',
        },
        effect: {
          type: 'object',
          properties: {
            dialogChanged: {
              type: 'boolean',
            },
            domChanged: {
              type: 'boolean',
            },
            fieldChanged: {
              type: 'boolean',
            },
            focusChanged: {
              type: 'boolean',
            },
            popupChanged: {
              type: 'boolean',
            },
            scrollChanged: {
              type: 'boolean',
            },
            tabChanged: {
              type: 'boolean',
            },
            targetChanged: {
              type: 'boolean',
            },
            titleChanged: {
              type: 'boolean',
            },
            urlChanged: {
              type: 'boolean',
            },
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        from: {
          type: 'object',
          properties: {
            element: {
              type: 'string',
            },
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
        },
        nativeHtml5Drag: {
          type: 'boolean',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        possibleEffectObserved: {
          type: 'boolean',
        },
        to: {
          type: 'object',
          properties: {
            element: {
              type: 'string',
            },
            x: {
              type: 'number',
            },
            y: {
              type: 'number',
            },
          },
        },
        trusted: {
          type: 'boolean',
        },
      },
      required: ['dispatched'],
    },
  },
  browser_extract: {
    parameters: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
        },
      },
      required: ['instruction'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        instruction: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        page: {
          type: 'object',
          properties: {
            framesRead: {
              type: 'number',
            },
            hiddenFrames: {
              type: 'number',
            },
            text: {
              type: 'string',
            },
            title: {
              type: 'string',
            },
            truncated: {
              type: 'boolean',
            },
            unreadableFrames: {
              type: 'number',
            },
            url: {
              type: 'string',
            },
          },
        },
      },
    },
  },
  browser_fill_form: {
    parameters: {
      additionalProperties: false,
      properties: {
        fields: {
          items: {
            properties: {
              checked: {
                type: 'boolean',
              },
              elementId: {
                maximum: 9007199254740991,
                minimum: 0,
                type: 'integer',
              },
              kind: {
                enum: ['text', 'select', 'checked'],
                type: 'string',
              },
              text: {
                maxLength: 4096,
                type: 'string',
              },
              value: {
                maxLength: 4096,
                type: 'string',
              },
            },
            required: ['elementId', 'kind'],
            type: 'object',
          },
          maxItems: 8,
          minItems: 1,
          type: 'array',
        },
        observe: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
            },
          },
        },
      },
      required: ['fields'],
      type: 'object',
    },
    resultSchema: {
      type: 'object',
      properties: {
        completed: {
          type: 'boolean',
        },
        completedCount: {
          type: 'number',
        },
        doNotRetry: {
          type: 'boolean',
        },
        error: {
          type: 'string',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        results: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              checked: {
                type: 'boolean',
              },
              elementId: {
                type: 'number',
              },
              index: {
                type: 'number',
              },
              kind: {
                type: 'string',
                enum: ['text', 'select', 'checked'],
              },
              redacted: {
                type: 'boolean',
              },
              valueLength: {
                type: 'number',
              },
              valuePreview: {
                type: 'string',
              },
              verified: {
                type: 'boolean',
              },
            },
            required: ['index', 'elementId', 'kind', 'verified'],
          },
        },
        stoppedIndex: {
          type: 'number',
        },
      },
      required: ['completed', 'completedCount', 'results'],
    },
  },
  browser_fill_saved_login: {
    parameters: {
      type: 'object',
      properties: {
        elementId: {
          type: 'number',
        },
        username: {
          type: 'string',
        },
      },
      required: ['elementId'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        status: {
          type: 'string',
          enum: ['filled', 'no_saved_login', 'not_allowed', 'stale'],
        },
      },
      required: ['status', 'note'],
    },
  },
  browser_find: {
    parameters: {
      type: 'object',
      properties: {
        elementId: {
          type: 'number',
        },
        maxResults: {
          type: 'number',
        },
        query: {
          type: 'string',
        },
      },
      required: ['query'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        matches: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              elementId: {
                type: 'number',
              },
              line: {
                type: 'string',
              },
            },
          },
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        query: {
          type: 'string',
        },
        scoped: {
          type: 'boolean',
        },
        title: {
          type: 'string',
        },
        totalMatches: {
          type: 'number',
        },
        truncated: {
          type: 'boolean',
        },
        url: {
          type: 'string',
        },
      },
      required: ['query', 'matches', 'totalMatches', 'truncated'],
    },
  },
  browser_go_back: {
    parameters: {
      type: 'object',
      properties: {},
    },
    resultSchema: undefined,
  },
  browser_go_forward: {
    parameters: {
      type: 'object',
      properties: {},
    },
    resultSchema: undefined,
  },
  browser_hover: {
    parameters: {
      type: 'object',
      properties: {
        durationMs: {
          type: 'integer',
          minimum: 0,
          maximum: 10000,
        },
        elementId: {
          type: 'number',
        },
        observe: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
            },
          },
        },
        via: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              x: {
                type: 'number',
              },
              y: {
                type: 'number',
              },
            },
            required: ['x', 'y'],
          },
          maxItems: 20,
        },
        x: {
          type: 'number',
        },
        y: {
          type: 'number',
        },
      },
    },
    resultSchema: {
      type: 'object',
      properties: {
        effect: {
          type: 'object',
          properties: {
            dialogChanged: {
              type: 'boolean',
            },
            domChanged: {
              type: 'boolean',
            },
            fieldChanged: {
              type: 'boolean',
            },
            focusChanged: {
              type: 'boolean',
            },
            popupChanged: {
              type: 'boolean',
            },
            scrollChanged: {
              type: 'boolean',
            },
            tabChanged: {
              type: 'boolean',
            },
            targetChanged: {
              type: 'boolean',
            },
            titleChanged: {
              type: 'boolean',
            },
            urlChanged: {
              type: 'boolean',
            },
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        element: {
          type: 'string',
        },
        hovered: {
          type: 'boolean',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        possibleEffectObserved: {
          type: 'boolean',
        },
        refRecovered: {
          type: 'boolean',
        },
        trusted: {
          type: 'boolean',
        },
      },
      required: ['hovered'],
    },
  },
  browser_insert_text: {
    parameters: {
      type: 'object',
      properties: {
        submit: {
          type: 'boolean',
        },
        text: {
          type: 'string',
        },
      },
      required: ['text'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        activeElement: {
          type: 'string',
        },
        dispatched: {
          type: 'boolean',
        },
        effect: {
          type: 'object',
          properties: {
            dialogChanged: {
              type: 'boolean',
            },
            domChanged: {
              type: 'boolean',
            },
            fieldChanged: {
              type: 'boolean',
            },
            focusChanged: {
              type: 'boolean',
            },
            popupChanged: {
              type: 'boolean',
            },
            scrollChanged: {
              type: 'boolean',
            },
            tabChanged: {
              type: 'boolean',
            },
            targetChanged: {
              type: 'boolean',
            },
            titleChanged: {
              type: 'boolean',
            },
            urlChanged: {
              type: 'boolean',
            },
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        insertedChars: {
          type: 'number',
        },
        kind: {
          type: 'string',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        possibleEffectObserved: {
          type: 'boolean',
        },
        redacted: {
          type: 'boolean',
        },
        selectedChars: {
          type: 'number',
        },
        submitDispatched: {
          type: 'boolean',
        },
        submitRequested: {
          type: 'boolean',
        },
        trusted: {
          type: 'boolean',
        },
        valueLength: {
          type: 'number',
        },
        valuePreview: {
          type: 'string',
        },
      },
      required: ['dispatched'],
    },
  },
  browser_list_downloads: {
    parameters: {
      type: 'object',
      properties: {},
    },
    resultSchema: {
      type: 'object',
      properties: {
        downloads: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              filename: {
                type: 'string',
              },
              id: {
                type: 'string',
              },
              receivedBytes: {
                type: 'number',
              },
              startedAt: {
                type: 'string',
              },
              state: {
                type: 'string',
                enum: ['progressing', 'completed', 'interrupted', 'cancelled'],
              },
              totalBytes: {
                type: 'number',
              },
            },
          },
        },
        scopeId: {
          type: 'string',
        },
      },
      required: ['downloads', 'scopeId'],
    },
  },
  browser_list_sessions: {
    parameters: {
      type: 'object',
      properties: {},
    },
    resultSchema: undefined,
  },
  browser_list_tabs: {
    parameters: {
      type: 'object',
      properties: {},
    },
    resultSchema: undefined,
  },
  browser_navigate: {
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
        },
      },
      required: ['url'],
    },
    resultSchema: undefined,
  },
  browser_open_tab: {
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
        },
      },
    },
    resultSchema: undefined,
  },
  browser_open_url: {
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
        },
      },
      required: ['url'],
    },
    resultSchema: undefined,
  },
  browser_press_key: {
    parameters: {
      type: 'object',
      properties: {
        dialog: {
          type: 'object',
          properties: {
            accept: {
              type: 'boolean',
            },
          },
          required: ['accept'],
        },
        key: {
          type: 'string',
        },
        observe: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
            },
          },
        },
        repeat: {
          type: 'number',
        },
      },
      required: ['key'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        activeElement: {
          type: 'string',
        },
        dialogs: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        effect: {
          type: 'object',
          properties: {
            dialogChanged: {
              type: 'boolean',
            },
            domChanged: {
              type: 'boolean',
            },
            fieldChanged: {
              type: 'boolean',
            },
            focusChanged: {
              type: 'boolean',
            },
            popupChanged: {
              type: 'boolean',
            },
            scrollChanged: {
              type: 'boolean',
            },
            tabChanged: {
              type: 'boolean',
            },
            targetChanged: {
              type: 'boolean',
            },
            titleChanged: {
              type: 'boolean',
            },
            urlChanged: {
              type: 'boolean',
            },
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        possibleEffectObserved: {
          type: 'boolean',
        },
        pressed: {
          type: 'string',
        },
        primaryModifier: {
          type: 'string',
        },
        redacted: {
          type: 'boolean',
        },
        selectedChars: {
          type: 'number',
        },
        target: {
          type: 'string',
        },
        trusted: {
          type: 'boolean',
        },
        valueLength: {
          type: 'number',
        },
        valuePreview: {
          type: 'string',
        },
      },
      required: ['pressed'],
    },
  },
  browser_read_text: {
    parameters: {
      type: 'object',
      properties: {
        elementId: {
          type: 'number',
        },
      },
    },
    resultSchema: {
      type: 'object',
      properties: {
        framesRead: {
          type: 'number',
        },
        hiddenFrames: {
          type: 'number',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        text: {
          type: 'string',
        },
        title: {
          type: 'string',
        },
        truncated: {
          type: 'boolean',
        },
        unreadableFrames: {
          type: 'number',
        },
        url: {
          type: 'string',
        },
      },
    },
  },
  browser_reload: {
    parameters: {
      type: 'object',
      properties: {},
    },
    resultSchema: {
      type: 'object',
      properties: {
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        title: {
          type: 'string',
        },
        url: {
          type: 'string',
        },
      },
      required: ['url', 'title'],
    },
  },
  browser_save_download: {
    parameters: {
      type: 'object',
      properties: {
        downloadId: {
          type: 'string',
        },
        name: {
          type: 'string',
        },
      },
      required: ['downloadId'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
        },
        path: {
          type: 'string',
        },
        size: {
          type: 'number',
        },
      },
      required: ['path', 'name'],
    },
  },
  browser_screenshot: {
    parameters: {
      type: 'object',
      properties: {
        elementId: {
          type: 'number',
        },
      },
    },
    resultSchema: undefined,
  },
  browser_scroll: {
    parameters: {
      type: 'object',
      properties: {
        amount: {
          type: 'number',
        },
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
        },
        elementId: {
          type: 'number',
        },
        observe: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
            },
          },
        },
      },
      required: ['direction'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        atBottom: {
          type: 'boolean',
        },
        atLeft: {
          type: 'boolean',
        },
        atRight: {
          type: 'boolean',
        },
        atTop: {
          type: 'boolean',
        },
        clientHeight: {
          type: 'number',
        },
        clientWidth: {
          type: 'number',
        },
        movedBy: {
          type: 'number',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        scrollHeight: {
          type: 'number',
        },
        scrollLeft: {
          type: 'number',
        },
        scrollTop: {
          type: 'number',
        },
        scrollWidth: {
          type: 'number',
        },
        target: {
          type: 'string',
        },
        targetSource: {
          type: 'string',
        },
        windowScrollX: {
          type: 'number',
        },
        windowScrollY: {
          type: 'number',
        },
      },
      required: ['atTop', 'atBottom'],
    },
  },
  browser_select_option: {
    parameters: {
      properties: {
        elementId: {
          type: 'number',
        },
        value: {
          type: 'string',
        },
        values: {
          items: {
            type: 'string',
          },
          maxItems: 100,
          type: 'array',
        },
      },
      required: ['elementId'],
      type: 'object',
    },
    resultSchema: {
      type: 'object',
      properties: {
        effectObserved: {
          type: 'boolean',
        },
        labels: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        readback: {
          type: 'object',
          properties: {
            labels: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
            selected: {
              type: 'string',
            },
            value: {
              type: 'string',
            },
            values: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
          },
        },
        refRecovered: {
          type: 'boolean',
        },
        selected: {
          type: 'string',
        },
        value: {
          type: 'string',
        },
        values: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
      },
      required: ['selected'],
    },
  },
  browser_set_checked: {
    parameters: {
      type: 'object',
      properties: {
        checked: {
          type: 'boolean',
        },
        elementId: {
          type: 'number',
        },
      },
      required: ['elementId', 'checked'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        changed: {
          type: 'boolean',
        },
        checked: {
          type: 'boolean',
        },
        dispatched: {
          type: 'boolean',
        },
        element: {
          type: 'string',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        refRecovered: {
          type: 'boolean',
        },
        trusted: {
          type: 'boolean',
        },
      },
      required: ['checked', 'changed', 'dispatched'],
    },
  },
  browser_snapshot: {
    parameters: {
      type: 'object',
      properties: {
        elementId: {
          type: 'number',
        },
      },
    },
    resultSchema: {
      type: 'object',
      properties: {
        capturedCrossOriginFrames: {
          type: 'number',
        },
        hiddenCrossOriginFrames: {
          type: 'number',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        outline: {
          type: 'string',
        },
        pageHeight: {
          type: 'number',
        },
        scoped: {
          type: 'boolean',
        },
        scrollY: {
          type: 'number',
        },
        title: {
          type: 'string',
        },
        truncated: {
          type: 'boolean',
        },
        unreadableCrossOriginFrames: {
          type: 'number',
        },
        url: {
          type: 'string',
        },
        viewportHeight: {
          type: 'number',
        },
        viewportWidth: {
          type: 'number',
        },
      },
      required: ['outline', 'truncated'],
    },
  },
  browser_switch_tab: {
    parameters: {
      type: 'object',
      properties: {
        tabId: {
          type: 'string',
        },
      },
      required: ['tabId'],
    },
    resultSchema: undefined,
  },
  browser_type: {
    parameters: {
      type: 'object',
      properties: {
        dialog: {
          type: 'object',
          properties: {
            accept: {
              type: 'boolean',
            },
          },
          required: ['accept'],
        },
        elementId: {
          type: 'number',
        },
        observe: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
            },
          },
        },
        submit: {
          type: 'boolean',
        },
        text: {
          type: 'string',
        },
      },
      required: ['elementId', 'text'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        activeElement: {
          type: 'string',
        },
        dispatched: {
          type: 'boolean',
        },
        effect: {
          type: 'object',
          properties: {
            dialogChanged: {
              type: 'boolean',
            },
            domChanged: {
              type: 'boolean',
            },
            fieldChanged: {
              type: 'boolean',
            },
            focusChanged: {
              type: 'boolean',
            },
            popupChanged: {
              type: 'boolean',
            },
            scrollChanged: {
              type: 'boolean',
            },
            tabChanged: {
              type: 'boolean',
            },
            targetChanged: {
              type: 'boolean',
            },
            titleChanged: {
              type: 'boolean',
            },
            urlChanged: {
              type: 'boolean',
            },
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        possibleEffectObserved: {
          type: 'boolean',
        },
        redacted: {
          type: 'boolean',
        },
        refRecovered: {
          type: 'boolean',
        },
        replacedExisting: {
          type: 'boolean',
        },
        selectedChars: {
          type: 'number',
        },
        submissionEffectObserved: {
          type: 'boolean',
        },
        submitDispatched: {
          type: 'boolean',
        },
        submitRequested: {
          type: 'boolean',
        },
        submitUncertain: {
          type: 'boolean',
        },
        submitted: {
          type: 'boolean',
        },
        trusted: {
          type: 'boolean',
        },
        valueLength: {
          type: 'number',
        },
        valuePreview: {
          type: 'string',
        },
      },
      required: ['dispatched'],
    },
  },
  browser_upload_file: {
    parameters: {
      type: 'object',
      properties: {
        elementId: {
          type: 'number',
        },
        paths: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
      },
      required: ['elementId', 'paths'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        accept: {
          type: 'string',
        },
        dialogs: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        effectObserved: {
          type: 'boolean',
        },
        uploaded: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
              },
              size: {
                type: 'number',
              },
            },
          },
        },
      },
      required: ['uploaded', 'effectObserved'],
    },
  },
  browser_wait_for: {
    parameters: {
      type: 'object',
      properties: {
        elementId: {
          type: 'number',
        },
        state: {
          type: 'string',
          enum: [
            'attached',
            'detached',
            'visible',
            'hidden',
            'enabled',
            'disabled',
            'checked',
            'unchecked',
            'expanded',
            'collapsed',
            'selected',
            'unselected',
          ],
        },
        text: {
          type: 'string',
        },
        timeoutMs: {
          type: 'number',
        },
        urlContains: {
          type: 'string',
        },
      },
    },
    resultSchema: {
      type: 'object',
      properties: {
        elapsedMs: {
          type: 'number',
        },
        found: {
          type: 'boolean',
        },
        foundInFrame: {
          type: 'boolean',
        },
        matched: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        note: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        waitedMs: {
          type: 'number',
        },
      },
    },
  },
  browser_zoom: {
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['in', 'out', 'reset'],
        },
      },
      required: ['action'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
        },
        notices: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        zoomPercent: {
          type: 'number',
        },
      },
      required: ['action', 'zoomPercent'],
    },
  },
  call_integration_tool: {
    parameters: {
      properties: {
        arguments: {
          additionalProperties: true,
          type: 'object',
        },
        credentialId: {
          type: 'string',
        },
        description: {
          type: 'string',
        },
        toolId: {
          type: 'string',
        },
      },
      required: ['toolId', 'description', 'arguments'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  cancel_workflow_run: {
    parameters: {
      type: 'object',
      properties: {
        executionId: {
          type: 'string',
        },
      },
      required: ['executionId'],
    },
    resultSchema: undefined,
  },
  connect_slack_bot: {
    parameters: {
      type: 'object',
      properties: {
        botTokenEnvVar: {
          type: 'string',
        },
        description: {
          type: 'string',
        },
        displayName: {
          type: 'string',
        },
        signingSecretEnvVar: {
          type: 'string',
        },
      },
      required: ['displayName', 'signingSecretEnvVar', 'botTokenEnvVar'],
    },
    resultSchema: undefined,
  },
  deploy: {
    parameters: {
      properties: {
        request: {
          type: 'string',
        },
      },
      required: ['request'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  extensions: {
    parameters: {
      properties: {
        request: {
          type: 'string',
        },
        sessionId: {
          type: 'string',
        },
        title: {
          maxLength: 120,
          type: 'string',
        },
      },
      required: ['request', 'title'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  ffmpeg: {
    parameters: {
      type: 'object',
      properties: {
        aspectRatio: {
          type: 'string',
        },
        end: {
          type: 'number',
        },
        format: {
          type: 'string',
        },
        height: {
          type: 'number',
          minimum: 16,
          maximum: 4096,
        },
        inputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
              maxItems: 20,
            },
          },
        },
        loopToVideo: {
          type: 'boolean',
        },
        musicVolume: {
          type: 'number',
        },
        operation: {
          type: 'string',
          enum: [
            'overlay_audio',
            'mix_audio',
            'concat',
            'trim',
            'scale_pad',
            'overlay_image',
            'add_text',
            'fade',
            'extract_audio',
            'convert',
            'thumbnail',
            'probe',
          ],
        },
        outputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  mimeType: {
                    type: 'string',
                  },
                  mode: {
                    type: 'string',
                    enum: ['create', 'overwrite'],
                  },
                  path: {
                    type: 'string',
                  },
                },
                required: ['path', 'mode'],
              },
            },
          },
        },
        position: {
          type: 'string',
          enum: ['top', 'center', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
        },
        start: {
          type: 'number',
        },
        text: {
          type: 'string',
        },
        volume: {
          type: 'number',
        },
        width: {
          type: 'number',
          minimum: 16,
          maximum: 4096,
        },
      },
      required: ['operation', 'inputs'],
    },
    resultSchema: undefined,
  },
  file: {
    parameters: {
      properties: {
        prompt: {
          type: 'string',
        },
        sessionId: {
          type: 'string',
        },
        title: {
          maxLength: 120,
          type: 'string',
        },
      },
      required: ['title'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  generate_api_key: {
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
        },
        workspaceId: {
          type: 'string',
        },
      },
      required: ['name'],
    },
    resultSchema: undefined,
  },
  generate_audio: {
    parameters: {
      type: 'object',
      properties: {
        duration: {
          type: 'number',
        },
        inputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
            },
          },
        },
        instrumental: {
          type: 'boolean',
        },
        lyrics: {
          type: 'string',
        },
        model: {
          type: 'string',
        },
        outputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  mimeType: {
                    type: 'string',
                  },
                  mode: {
                    type: 'string',
                    enum: ['create', 'overwrite'],
                  },
                  path: {
                    type: 'string',
                  },
                },
                required: ['path', 'mode'],
              },
            },
          },
        },
        prompt: {
          type: 'string',
        },
        type: {
          type: 'string',
          enum: ['speech', 'music', 'sfx'],
        },
        voice: {
          type: 'string',
        },
      },
      required: ['prompt'],
    },
    resultSchema: undefined,
  },
  generate_image: {
    parameters: {
      type: 'object',
      properties: {
        aspectRatio: {
          type: 'string',
          enum: ['1:1', '16:9', '9:16', '4:3', '3:4'],
        },
        inputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
            },
          },
        },
        outputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  mimeType: {
                    type: 'string',
                  },
                  mode: {
                    type: 'string',
                    enum: ['create', 'overwrite'],
                  },
                  path: {
                    type: 'string',
                  },
                },
                required: ['path', 'mode'],
              },
            },
          },
        },
        prompt: {
          type: 'string',
        },
      },
      required: ['prompt'],
    },
    resultSchema: undefined,
  },
  generate_video: {
    parameters: {
      type: 'object',
      properties: {
        aspectRatio: {
          type: 'string',
          enum: ['16:9', '9:16', '1:1'],
        },
        duration: {
          type: 'number',
        },
        generateAudio: {
          type: 'boolean',
        },
        inputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
            },
          },
        },
        model: {
          type: 'string',
          enum: [
            'veo-3.1',
            'veo-3.1-fast',
            'veo-3.1-lite',
            'seedance-2.0',
            'seedance-2.0-fast',
            'kling-v3-pro',
            'minimax-hailuo-2.3-pro',
            'wan-2.2-a14b-turbo',
            'ltx-2.3',
          ],
        },
        negativePrompt: {
          type: 'string',
        },
        outputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  mimeType: {
                    type: 'string',
                  },
                  mode: {
                    type: 'string',
                    enum: ['create', 'overwrite'],
                  },
                  path: {
                    type: 'string',
                  },
                },
                required: ['path', 'mode'],
              },
            },
          },
        },
        prompt: {
          type: 'string',
        },
        promptOptimizer: {
          type: 'boolean',
        },
        resolution: {
          type: 'string',
          enum: ['720p', '1080p', '4k'],
        },
      },
      required: ['prompt'],
    },
    resultSchema: undefined,
  },
  glob: {
    parameters: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
        },
        toolTitle: {
          type: 'string',
        },
      },
      required: ['pattern', 'toolTitle'],
    },
    resultSchema: undefined,
  },
  grep: {
    parameters: {
      type: 'object',
      properties: {
        context: {
          type: 'number',
        },
        ignoreCase: {
          type: 'boolean',
        },
        lineNumbers: {
          type: 'boolean',
        },
        maxResults: {
          type: 'number',
        },
        output_mode: {
          type: 'string',
          enum: ['content', 'files_with_matches', 'count'],
        },
        path: {
          type: 'string',
        },
        pattern: {
          type: 'string',
        },
        toolTitle: {
          type: 'string',
        },
      },
      required: ['pattern', 'toolTitle'],
    },
    resultSchema: undefined,
  },
  interrupt_agent: {
    parameters: {
      type: 'object',
      properties: {
        agent_id: {
          type: 'string',
        },
        reason: {
          type: 'string',
        },
      },
      required: ['agent_id'],
    },
    resultSchema: undefined,
  },
  knowledge: {
    parameters: {
      properties: {
        request: {
          type: 'string',
        },
        sessionId: {
          type: 'string',
        },
        title: {
          maxLength: 120,
          type: 'string',
        },
      },
      required: ['request', 'title'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  list_integration_tools: {
    parameters: {
      properties: {
        integration: {
          type: 'string',
        },
      },
      required: ['integration'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  load_integration_tool: {
    parameters: {
      properties: {
        tool_ids: {
          items: {
            type: 'string',
          },
          type: 'array',
        },
      },
      required: ['tool_ids'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  load_skill: {
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
        },
      },
      required: ['name'],
    },
    resultSchema: undefined,
  },
  load_slide_layout: {
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
        },
      },
      required: ['name'],
    },
    resultSchema: undefined,
  },
  media: {
    parameters: {
      properties: {
        prompt: {
          type: 'string',
        },
      },
      type: 'object',
    },
    resultSchema: undefined,
  },
  oauth_get_auth_link: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        providerName: {
          type: 'string',
          minLength: 1,
          description:
            'Integration provider value (for example google-email or slack), or its service display name. Avoid ambiguous base providers such as google.',
        },
        credentialId: {
          description:
            'Existing owned credential ID, only when the user requests reconnect or repair. Omit when adding another account.',
          type: 'string',
        },
      },
      required: ['providerName'],
    },
    resultSchema: undefined,
  },
  open_resource: {
    parameters: {
      type: 'object',
      properties: {
        resources: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
              },
              path: {
                type: 'string',
              },
              type: {
                type: 'string',
                enum: ['workflow', 'table', 'knowledgebase', 'file', 'log'],
              },
              view: {
                type: 'string',
              },
            },
            required: ['type'],
          },
        },
      },
      required: ['resources'],
    },
    resultSchema: undefined,
  },
  platform: {
    parameters: {
      properties: {
        task: {
          type: 'string',
        },
      },
      required: ['task'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  prepare_file_edit: {
    parameters: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: ['create', 'append', 'update', 'patch'],
        },
        target: {
          type: 'object',
          properties: {
            fileName: {
              type: 'string',
            },
            kind: {
              type: 'string',
              enum: ['path', 'new_file'],
            },
            path: {
              type: 'string',
            },
          },
          required: ['kind'],
        },
        title: {
          type: 'string',
        },
        contentType: {
          type: 'string',
          enum: [
            'text/markdown',
            'text/html',
            'text/plain',
            'application/json',
            'text/csv',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/pdf',
          ],
        },
        edit: {
          type: 'object',
          properties: {
            after_anchor: {
              type: 'string',
            },
            anchor: {
              type: 'string',
            },
            before_anchor: {
              type: 'string',
            },
            end_anchor: {
              type: 'string',
            },
            mode: {
              type: 'string',
              enum: ['replace_between', 'insert_after', 'delete_between'],
            },
            occurrence: {
              type: 'number',
            },
            replaceAll: {
              type: 'boolean',
            },
            search: {
              type: 'string',
            },
            start_anchor: {
              type: 'string',
            },
            strategy: {
              type: 'string',
              enum: ['search_replace', 'anchored'],
            },
          },
        },
      },
      required: ['operation', 'target', 'title'],
    },
    resultSchema: {
      type: 'object',
      properties: {
        data: {
          type: 'object',
        },
        message: {
          type: 'string',
        },
        success: {
          type: 'boolean',
        },
      },
      required: ['success', 'message'],
    },
  },
  read: {
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
        },
        offset: {
          type: 'number',
        },
        outputTable: {
          type: 'string',
        },
        path: {
          type: 'string',
        },
      },
      required: ['path'],
    },
    resultSchema: undefined,
  },
  read_document: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        documentId: {
          type: 'string',
          minLength: 1,
          maxLength: 4000,
          description: 'Canonical document ID returned by search or selected document context.',
        },
        limit: {
          description:
            'Maximum number of chunks, from 1 to 8 (default 3), for indexed documents; live connected-source documents are one chunk and ignore it. The server may return fewer to fit its text budget. Follow next for more context.',
          type: 'integer',
          minimum: 1,
          maximum: 8,
        },
        startChunkIndex: {
          description:
            'Inclusive chunk index from search or a prior read next object. Disabled chunk gaps are skipped.',
          type: 'integer',
          minimum: 0,
          maximum: 2147483647,
        },
        startOffset: {
          description:
            'UTF-16 character offset within startChunkIndex. Copy next.startOffset to continue a partial chunk.',
          type: 'integer',
          minimum: 0,
          maximum: 2147483647,
        },
      },
      required: ['documentId'],
    },
    resultSchema: undefined,
  },
  run: {
    parameters: {
      properties: {
        context: {
          type: 'string',
        },
        request: {
          type: 'string',
        },
      },
      required: ['request'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  run_block: {
    parameters: {
      type: 'object',
      properties: {
        blockId: {
          type: 'string',
        },
        executionId: {
          type: 'string',
        },
        useDeployedState: {
          type: 'boolean',
        },
        workflowId: {
          type: 'string',
        },
        workflow_input: {
          type: 'object',
        },
      },
      required: ['workflowId', 'blockId'],
    },
    resultSchema: undefined,
  },
  run_code: {
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
        },
        inputs: {
          type: 'object',
          properties: {
            directories: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                  sandboxPath: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
            },
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                  sandboxPath: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
            },
            tables: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                  sandboxPath: {
                    type: 'string',
                  },
                  tableId: {
                    type: 'string',
                  },
                },
              },
            },
          },
        },
        language: {
          type: 'string',
          enum: ['javascript', 'python', 'shell'],
        },
        title: {
          type: 'string',
        },
      },
      required: ['code'],
    },
    resultSchema: undefined,
  },
  run_from_block: {
    parameters: {
      type: 'object',
      properties: {
        executionId: {
          type: 'string',
        },
        startBlockId: {
          type: 'string',
        },
        useDeployedState: {
          type: 'boolean',
        },
        workflowId: {
          type: 'string',
        },
        workflow_input: {
          type: 'object',
        },
      },
      required: ['workflowId', 'startBlockId'],
    },
    resultSchema: undefined,
  },
  run_function: {
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
        },
        inputs: {
          type: 'object',
          properties: {
            directories: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                  sandboxPath: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
            },
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                  sandboxPath: {
                    type: 'string',
                  },
                },
                required: ['path'],
              },
            },
            tables: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: {
                    type: 'string',
                  },
                  sandboxPath: {
                    type: 'string',
                  },
                  tableId: {
                    type: 'string',
                  },
                },
              },
            },
          },
        },
        language: {
          type: 'string',
          enum: ['javascript', 'python', 'shell'],
        },
        outputTable: {
          type: 'string',
        },
        outputs: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  format: {
                    type: 'string',
                    enum: ['json', 'csv', 'txt', 'md', 'html'],
                  },
                  mimeType: {
                    type: 'string',
                  },
                  mode: {
                    type: 'string',
                    enum: ['create', 'overwrite'],
                  },
                  path: {
                    type: 'string',
                  },
                  sandboxPath: {
                    type: 'string',
                  },
                },
                required: ['path', 'mode'],
              },
            },
          },
        },
        sandboxId: {
          type: 'string',
        },
        timeout: {
          type: 'number',
          default: 10,
        },
        title: {
          type: 'string',
        },
      },
      required: ['code'],
    },
    resultSchema: undefined,
  },
  run_workflow: {
    parameters: {
      type: 'object',
      properties: {
        async: {
          type: 'boolean',
        },
        inputFromExecutionId: {
          type: 'string',
        },
        sample: {
          type: 'boolean',
        },
        triggerBlockId: {
          type: 'string',
        },
        useDeployedState: {
          type: 'boolean',
        },
        workflowId: {
          type: 'string',
        },
        workflow_input: {
          type: 'object',
        },
      },
      required: ['workflowId'],
    },
    resultSchema: undefined,
  },
  run_workflow_until_block: {
    parameters: {
      type: 'object',
      properties: {
        inputFromExecutionId: {
          type: 'string',
        },
        sample: {
          type: 'boolean',
        },
        stopAfterBlockId: {
          type: 'string',
        },
        triggerBlockId: {
          type: 'string',
        },
        useDeployedState: {
          type: 'boolean',
        },
        workflowId: {
          type: 'string',
        },
        workflow_input: {
          type: 'object',
        },
      },
      required: ['workflowId', 'stopAfterBlockId'],
    },
    resultSchema: undefined,
  },
  search: {
    parameters: {
      properties: {
        task: {
          type: 'string',
        },
      },
      required: ['task'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  search_docs: {
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
        },
        query: {
          type: 'string',
        },
        topK: {
          type: 'number',
          default: 5,
        },
      },
      required: ['query'],
    },
    resultSchema: undefined,
  },
  search_integration_tools: {
    parameters: {
      properties: {
        limit: {
          maximum: 10,
          minimum: 1,
          type: 'integer',
        },
        query: {
          type: 'string',
        },
        service: {
          type: 'string',
        },
      },
      required: ['query'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  search_library_docs: {
    parameters: {
      type: 'object',
      properties: {
        library_name: {
          type: 'string',
        },
        query: {
          type: 'string',
        },
        version: {
          type: 'string',
        },
      },
      required: ['library_name', 'query'],
    },
    resultSchema: undefined,
  },
  search_workspace: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        startDate: {
          description:
            'Live search: inclusive lower date bound. For a specific day or bounded date range, always supply endDate too, including exact-title lookups; startDate alone means an open-ended "since" search. Calendar, Google Meet, Zoom, Fireflies and Granola use event or meeting start; Gmail/Slack use message time; other sources use modification time. Include the user’s timezone offset.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        endDate: {
          description:
            'Live search: exclusive upper date bound. Include this with startDate whenever the request names a specific day or bounded range, even if the title uniquely identifies a result. For whole days, startDate is local midnight on the first included day and endDate is local midnight after the final included day. Preserve the timezone offset at each boundary.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        sortBy: {
          description:
            'Live search ordering by relevance or the provider date used by startDate/endDate. Date sorting covers retrieved results; inspect partial coverage before claiming latest or earliest overall. Without search terms or dates, newest or oldest lists items up to now.',
          type: 'string',
          enum: ['relevance', 'newest', 'oldest'],
        },
        source: {
          description: 'Connector type or upload source; narrows the selected search scope.',
          type: 'string',
          minLength: 1,
          maxLength: 100,
        },
        modifiedAfter: {
          description: 'ISO datetime; restricts results to documents modified after this time.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        modifiedBefore: {
          description: 'ISO datetime; restricts results to documents modified before this time.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        documentIds: {
          description:
            'Document IDs returned by search or selected by the user; narrows retrieval to these documents.',
          minItems: 1,
          maxItems: 20,
          type: 'array',
          items: {
            type: 'string',
            minLength: 1,
            maxLength: 4000,
          },
        },
        nativeQueries: {
          description:
            "Live search only: queries in a provider's own language (Drive q, Gmail operators, JQL, CQL, GitHub qualifiers, Slack RTS, plain Linear/Fireflies/HubSpot/Lucid/Zoom/Airtable terms, bounded local Google Meet text matching, Granola natural-language questions, Notion keywords or AI questions when available). Blank queries require a date bound, sortBy newest/oldest, or explicit browse mode. Lucid browse folder lists root or a numeric folder project; Notion browse private/shared/favorites/recent lists sidebar pages. Recent means viewed, not modified. Up to 4 per account run separately and merge; one GitHub, GitLab, or HubSpot query without a kind searches GitHub issues (plus code when the query has no date bound or boolean operators, as its status message says), GitLab issues, merge requests, and code, or every HubSpot CRM kind; other collections, and multiple content queries on one account, each need a kind, which may repeat; explicit browse queries may select distinct folders or sidebar sections without a kind. HubSpot kinds are contacts, companies, deals, and tickets; Lucid kinds are lucidchart and lucidspark. Google Meet kinds are transcript and smart_notes (note metadata and Docs link only); it searches bounded recent conference artifacts with 30-day retention. Zoom kind is meeting and searches past occurrences; read for transcripts and separately labeled summaries. Use Drive for saved Meet note bodies and older transcripts; Drive dates mean file modification time. HubSpot, Lucid, Zoom and Meet reject ownership filters. Lucid title search has no continuation; folder browsing is paginated and returns child folders in account coverage; project can scope a literal shape-text query to one known document UUID or Lucid URL. Read for structured diagram evidence. Dates and sorting cover only retrieved candidates, not globally newest/oldest matches. Write queries from the returned live guidance and account IDs; each account status names the queryIndex its cursor belongs to. Omit for simple cross-provider terms.",
          minItems: 1,
          maxItems: 9,
          type: 'array',
          items: {
            type: 'object',
            properties: {
              provider: {
                anyOf: [
                  {
                    type: 'string',
                    enum: [
                      'google_drive',
                      'gmail',
                      'google_meet',
                      'zoom',
                      'google_calendar',
                      'slack',
                      'jira',
                      'confluence',
                      'github',
                      'jama',
                      'flow',
                      'gitlab',
                      'linear',
                      'airtable',
                      'lucid',
                      'hex',
                      'hubspot',
                      'fireflies',
                      'granola',
                      'notion',
                      'coda',
                    ],
                  },
                  {
                    type: 'string',
                    pattern: '^custom_mcp:[\\w-]{1,64}$',
                  },
                ],
              },
              query: {
                type: 'string',
                maxLength: 2000,
              },
              accountId: {
                type: 'string',
                minLength: 1,
                maxLength: 200,
              },
              kind: {
                description: 'For a custom_mcp source, one of the kinds its guidance names.',
                anyOf: [
                  {
                    type: 'string',
                    enum: [
                      'issues',
                      'code',
                      'repositories',
                      'commits',
                      'merge_requests',
                      'wiki',
                      'contacts',
                      'companies',
                      'deals',
                      'tickets',
                      'lucidchart',
                      'lucidspark',
                      'transcript',
                      'smart_notes',
                      'meeting',
                    ],
                  },
                  {
                    type: 'string',
                    minLength: 1,
                    maxLength: 60,
                  },
                ],
              },
              project: {
                type: 'string',
                minLength: 1,
                maxLength: 300,
              },
              browse: {
                description:
                  'Queryless discovery: Lucid folder lists one folder page (omit project for root; otherwise use a returned numeric folder ID). Notion private/shared list sidebar pages, favorites lists pinned pages, recent lists recently viewed pages, not recently modified pages. These lists are not an exhaustive workspace inventory. Follow the returned cursor with the same account, browse mode, project, filters and topK.',
                type: 'string',
                enum: ['folder', 'private', 'shared', 'favorites', 'recent'],
              },
              cursor: {
                type: 'string',
                maxLength: 4000,
              },
              termClauses: {
                maxItems: 10,
                type: 'array',
                items: {
                  type: 'string',
                  maxLength: 500,
                },
              },
              modifiers: {
                type: 'string',
                maxLength: 1000,
              },
              keywordOnly: {
                type: 'boolean',
              },
            },
            required: ['provider', 'query'],
            additionalProperties: false,
          },
        },
        query: {
          default: '',
          description:
            'Search terms, without dates already supplied as filters. May be empty for a live listing with a date bound or sortBy newest or oldest where supported, or use an explicit native browse mode. Notion date-only search depends on plan capabilities.',
          type: 'string',
          maxLength: 2000,
        },
        involving: {
          description:
            'Only items this person acted on: "me" (you) or a colleague\'s email address, never a name. Each source applies its own meaning (sent, authored, owns, assigned, attended; your own mail means mail you sent) and skips sources that cannot filter by person. Use it for what someone did or is assigned, not for your exchanges with others, which it would cut to one side; with an empty query and a date range it lists that person\'s activity.',
          type: 'string',
          minLength: 1,
          maxLength: 254,
        },
        topK: {
          default: 20,
          description:
            'Maximum matching passage previews; retrieval ranking is independent of preview length.',
          type: 'integer',
          minimum: 1,
          maximum: 50,
        },
      },
    },
    resultSchema: undefined,
  },
  steer_agent: {
    parameters: {
      type: 'object',
      properties: {
        agent_id: {
          type: 'string',
        },
        content: {
          type: 'string',
        },
      },
      required: ['agent_id', 'content'],
    },
    resultSchema: undefined,
  },
  table: {
    parameters: {
      properties: {
        request: {
          type: 'string',
        },
        sessionId: {
          type: 'string',
        },
        title: {
          maxLength: 120,
          type: 'string',
        },
      },
      required: ['request', 'title'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  tail_agent: {
    parameters: {
      type: 'object',
      properties: {
        agent_id: {
          type: 'string',
        },
        max_chars: {
          type: 'number',
        },
      },
      required: ['agent_id'],
    },
    resultSchema: undefined,
  },
  terminal: {
    parameters: {
      type: 'object',
      properties: {
        args: {
          type: 'object',
          properties: {
            command: {
              type: 'string',
            },
            cwd: {
              type: 'string',
            },
            key: {
              type: 'string',
              enum: [
                'ctrl-c',
                'ctrl-d',
                'ctrl-z',
                'enter',
                'up',
                'down',
                'left',
                'right',
                'escape',
                'tab',
              ],
            },
            keys: {
              type: 'array',
              items: {
                type: 'string',
                enum: [
                  'ctrl-c',
                  'ctrl-d',
                  'ctrl-z',
                  'enter',
                  'up',
                  'down',
                  'left',
                  'right',
                  'escape',
                  'tab',
                ],
              },
            },
            lines: {
              type: 'number',
            },
            pane: {
              type: 'string',
            },
            reason: {
              type: 'string',
            },
            signal: {
              type: 'string',
              enum: ['SIGINT', 'SIGTERM', 'SIGKILL'],
            },
            terminalId: {
              type: 'string',
            },
            text: {
              type: 'string',
            },
            waitSeconds: {
              type: 'number',
            },
          },
        },
        operation: {
          type: 'string',
          enum: [
            'run',
            'read',
            'input',
            'kill',
            'cwd',
            'list',
            'new',
            'switch',
            'close',
            'panes',
            'handoff',
          ],
        },
      },
      required: ['operation'],
    },
    resultSchema: undefined,
  },
  wait: {
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
        },
        seconds: {
          type: 'number',
        },
      },
      required: ['seconds'],
    },
    resultSchema: undefined,
  },
  wait_agents: {
    parameters: {
      type: 'object',
      properties: {
        agent_ids: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        mode: {
          type: 'string',
          enum: ['all', 'any'],
        },
        timeout_seconds: {
          type: 'number',
        },
      },
      required: ['agent_ids'],
    },
    resultSchema: undefined,
  },
  web_crawl: {
    parameters: {
      type: 'object',
      properties: {
        exclude_paths: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        include_paths: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
        limit: {
          type: 'number',
        },
        max_depth: {
          type: 'number',
        },
        url: {
          type: 'string',
        },
      },
      required: ['url'],
    },
    resultSchema: undefined,
  },
  web_fetch: {
    parameters: {
      type: 'object',
      properties: {
        include_highlights: {
          type: 'boolean',
        },
        include_summary: {
          type: 'boolean',
        },
        include_text: {
          type: 'boolean',
        },
        urls: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
      },
      required: ['urls'],
    },
    resultSchema: undefined,
  },
  web_scrape: {
    parameters: {
      type: 'object',
      properties: {
        include_links: {
          type: 'boolean',
        },
        url: {
          type: 'string',
        },
        wait_for: {
          type: 'string',
        },
      },
      required: ['url'],
    },
    resultSchema: undefined,
  },
  web_search: {
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: [
            'news',
            'tweet',
            'github',
            'company',
            'research paper',
            'linkedin profile',
            'pdf',
            'personal site',
          ],
        },
        include_text: {
          type: 'boolean',
        },
        num_results: {
          type: 'number',
        },
        query: {
          type: 'string',
        },
        toolTitle: {
          type: 'string',
        },
      },
      required: ['query', 'toolTitle'],
    },
    resultSchema: undefined,
  },
  workflow: {
    parameters: {
      properties: {
        prompt: {
          type: 'string',
        },
        sessionId: {
          type: 'string',
        },
        title: {
          maxLength: 120,
          minLength: 1,
          type: 'string',
        },
      },
      required: ['title'],
      type: 'object',
    },
    resultSchema: undefined,
  },
  list_user_projects: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        cursor: {
          type: 'string',
          minLength: 1,
        },
        limit: {
          default: 50,
          type: 'integer',
          minimum: 1,
          maximum: 100,
        },
      },
    },
    resultSchema: undefined,
  },
  list_workspaces: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        workspaceId: {
          description: 'Exact workspace ID to revalidate, when known.',
          type: 'string',
          format: 'uuid',
          pattern:
            '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
        },
        query: {
          description: 'Case-insensitive workspace name filter.',
          type: 'string',
          maxLength: 200,
        },
        limit: {
          default: 50,
          type: 'integer',
          minimum: 1,
          maximum: 100,
        },
        cursor: {
          description: 'Copy nextCursor from the preceding page.',
          type: 'string',
          format: 'uuid',
          pattern:
            '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
        },
      },
    },
    resultSchema: undefined,
  },
  search_people: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        query: {
          description:
            'Up to 8 words from a name, email, title, department, or location; a person matches when every word appears in one of them.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        personId: {
          description:
            'A personId from an earlier result, to show that person with their managers and direct reports. Used instead of query.',
          type: 'string',
          minLength: 1,
          maxLength: 255,
        },
        name: {
          description: 'Only people whose name contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        email: {
          description: 'Only the person with this exact email address.',
          type: 'string',
          minLength: 3,
          maxLength: 320,
        },
        title: {
          description: 'Only people whose title contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        department: {
          description: 'Only people whose department contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        location: {
          description: 'Only people whose location contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        costCenter: {
          description: 'Only people whose cost center contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        division: {
          description: 'Only people whose division contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        employeeType: {
          description:
            'Only people with this employee type, such as Employee or Contractor, ignoring case.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        managerPersonId: {
          description: 'Only the direct reports of this personId.',
          type: 'string',
          minLength: 1,
          maxLength: 255,
        },
        underPersonId: {
          description:
            'Only the people under this personId at any depth: their direct reports, their reports’ reports, and so on.',
          type: 'string',
          minLength: 1,
          maxLength: 255,
        },
        startedAfter: {
          description:
            'Only people whose start date is on or after this date (YYYY-MM-DD). People with no start date are left out; withoutStartDate says how many.',
          format: 'date',
          type: 'string',
        },
        startedBefore: {
          description:
            'Only people whose start date is on or before this date (YYYY-MM-DD). People with no start date are left out; withoutStartDate says how many.',
          format: 'date',
          type: 'string',
        },
        groupBy: {
          description:
            'Count the people the filters match instead of listing them, by department, division, costCenter, employeeType, location, timezone or manager: total, then each value with its count, largest first, with unset for people with no value and other for values past the first 50. Values that differ only in case or spacing count together. manager counts each manager’s direct reports and gives their personId. Field filters match text a value contains, so listing a group with its field filter can also return values that contain it (such as Platform Engineering for Engineering); list a manager’s group exactly with managerPersonId.',
          type: 'string',
          enum: [
            'department',
            'division',
            'costCenter',
            'employeeType',
            'location',
            'timezone',
            'manager',
          ],
        },
        changedSince: {
          description:
            'Lists directory changes since this ISO datetime, with your timezone offset, instead of people, newest first, with values before and after and a count of each kind. underPersonId keeps changes of people under that person now, or when they joined, changed manager or left; managerPersonId, of their direct reports before or after the change. Other filters match the details before or after. Changes are kept 90 days.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        changeKinds: {
          description: 'With changedSince, only these kinds of change.',
          maxItems: 3,
          type: 'array',
          items: {
            type: 'string',
            enum: ['joined', 'changed', 'no_longer_in_directory'],
          },
        },
        cursor: {
          description: 'nextCursor from the previous page of the same query and filters.',
          type: 'string',
          minLength: 1,
          maxLength: 1024,
        },
      },
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  list_my_chat_history: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        startDate: {
          description:
            'Inclusive start of the window, an ISO datetime with your timezone offset. Defaults to 7 days before endDate; the window spans at most 92 days.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        endDate: {
          description:
            'Exclusive end of the window, an ISO datetime with your timezone offset. Defaults to now; a later time reads up to now. For whole days, use local midnight after the final day.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        sortBy: {
          description: 'newest (the default) or oldest first.',
          type: 'string',
          enum: ['newest', 'oldest'],
        },
        topK: {
          description: 'Questions per page, 50 by default.',
          type: 'integer',
          minimum: 1,
          maximum: 100,
        },
        cursor: {
          description: 'nextCursor from the previous page of the same window and order.',
          type: 'string',
          minLength: 1,
          maxLength: 1024,
        },
        includeAnswers: {
          description:
            "Adds the start of Sim's answer to each question. Answers reflect the sources as they were when asked.",
          type: 'boolean',
        },
      },
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  list_my_activity: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        startDate: {
          description:
            'Inclusive start of the window, an ISO datetime with the user’s timezone offset. Defaults to 7 days before endDate; the window spans at most 92 days.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        endDate: {
          description:
            'Exclusive end of the window, an ISO datetime with the user’s timezone offset. Defaults to now; a later time reads up to now. For whole days, use local midnight after the final day.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        source: {
          description:
            'One source to read, such as slack, gmail, google_calendar, jira, confluence, github, linear or google_drive. Omit for every connected source.',
          type: 'string',
          enum: [
            'google_drive',
            'gmail',
            'google_meet',
            'zoom',
            'google_calendar',
            'slack',
            'jira',
            'confluence',
            'github',
            'jama',
            'flow',
            'gitlab',
            'linear',
            'airtable',
            'lucid',
            'hex',
            'hubspot',
            'fireflies',
            'granola',
            'notion',
            'coda',
          ],
        },
        topK: {
          description: 'Maximum entries on this page: 50 by default.',
          type: 'integer',
          minimum: 1,
          maximum: 50,
        },
        cursor: {
          description:
            'nextCursor from the previous page, with the same startDate, endDate and source; topK may change. Pages continue newest first without gaps.',
          type: 'string',
          minLength: 1,
          maxLength: 40000,
        },
      },
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  search_experts: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        query: {
          type: 'string',
          minLength: 1,
          maxLength: 500,
          description: 'The topic, system, customer or project to find people for.',
        },
        source: {
          description:
            'Only this source, such as jira, confluence, google_drive, slack, gitlab or github.',
          type: 'string',
          minLength: 1,
          maxLength: 100,
        },
        startDate: {
          description:
            'Inclusive start of the activity window, an ISO datetime with offset. At most 92 days before endDate (now by default); without startDate or endDate, all time, with recent work weighted higher.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        endDate: {
          description: 'Exclusive end of the activity window, an ISO datetime with offset.',
          type: 'string',
          format: 'date-time',
          pattern:
            '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$',
        },
        department: {
          description: 'Only experts whose directory department contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        location: {
          description: 'Only experts whose directory location contains this text.',
          type: 'string',
          minLength: 1,
          maxLength: 200,
        },
        topK: {
          default: 10,
          description: 'Maximum experts to return.',
          type: 'integer',
          minimum: 1,
          maximum: 25,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  dashboards: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        workspaceId: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
        },
        action: {
          anyOf: [
            {
              type: 'string',
              const: 'get',
            },
            {
              type: 'string',
              const: 'set',
            },
          ],
        },
        content: {
          description:
            'Required for action: set. Only used for action: set. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 131072,
        },
        expectedRevision: {
          description:
            'The revision from `dashboards get`; required once the dashboard exists. Only used for action: set. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 256,
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  tests: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        workspaceId: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
        },
        action: {
          anyOf: [
            {
              type: 'string',
              const: 'create',
            },
            {
              type: 'string',
              const: 'update',
            },
            {
              type: 'string',
              const: 'list',
            },
            {
              type: 'string',
              const: 'get',
            },
            {
              type: 'string',
              const: 'run',
            },
            {
              type: 'string',
              const: 'delete',
            },
          ],
        },
        name: {
          description:
            'Test file name: tests/<name>.test.js, lowercase letters, numbers, and dashes. Required for action: create, update, get, delete. Only used for action: create, update, get, delete. Omit for other actions.',
          type: 'string',
          pattern: '^(?!run$)[a-z0-9][a-z0-9-]{0,79}$',
        },
        title: {
          description:
            'Required for action: create. Only used for action: create, update. Omit for other actions.',
          anyOf: [
            {
              type: 'string',
              minLength: 1,
              maxLength: 200,
              description: 'The concern this file tests, in one line.',
            },
            {
              type: 'string',
              minLength: 1,
              maxLength: 200,
            },
          ],
        },
        description: {
          description: 'Only used for action: create, update. Omit for other actions.',
          anyOf: [
            {
              type: 'string',
              maxLength: 2000,
            },
            {
              anyOf: [
                {
                  type: 'string',
                  maxLength: 2000,
                },
                {
                  type: 'null',
                },
              ],
            },
          ],
        },
        version: {
          description:
            'Which version of the workflows to test: draft while editing, deployed before shipping. Required for action: list, get, run. Only used for action: list, get, run. Omit for other actions.',
          type: 'string',
          enum: ['draft', 'deployed'],
        },
        names: {
          description:
            'Omit to run every test file. Only used for action: run. Omit for other actions.',
          minItems: 1,
          maxItems: 100,
          type: 'array',
          items: {
            type: 'string',
            pattern: '^(?!run$)[a-z0-9][a-z0-9-]{0,79}$',
            description:
              'Test file name: tests/<name>.test.js, lowercase letters, numbers, and dashes.',
          },
        },
        only: {
          description:
            'With exactly one name: the "describe > it" test names to run in it. Only used for action: run. Omit for other actions.',
          minItems: 1,
          maxItems: 100,
          type: 'array',
          items: {
            type: 'string',
            minLength: 1,
            maxLength: 500,
          },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  changelog: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        workspaceId: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
        },
        action: {
          anyOf: [
            {
              type: 'string',
              const: 'list',
            },
            {
              type: 'string',
              const: 'get',
            },
            {
              type: 'string',
              const: 'publish',
            },
            {
              type: 'string',
              const: 'update',
            },
          ],
        },
        cursor: {
          description:
            'nextCursor from the previous list. Only used for action: list. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 256,
        },
        releaseId: {
          description:
            'The release id from list or publish. Required for action: get, update. Only used for action: get, update. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
        title: {
          description:
            'Required for action: publish. Only used for action: publish, update. Omit for other actions.',
          anyOf: [
            {
              type: 'string',
              minLength: 1,
              maxLength: 200,
              description: 'The release headline: what people get, not how.',
            },
            {
              type: 'string',
              minLength: 1,
              maxLength: 200,
            },
          ],
        },
        body: {
          description:
            'Markdown body: a short summary, then evidence (```dashboard embeds for impact charts and stats). Required for action: publish. Only used for action: publish. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 262144,
        },
        bump: {
          description:
            'How significant the release is. The server computes the version from the highest one. Required for action: publish. Only used for action: publish. Omit for other actions.',
          type: 'string',
          enum: ['major', 'minor', 'patch'],
        },
        bumpReason: {
          description:
            'Required for action: publish. Only used for action: publish, update. Omit for other actions.',
          anyOf: [
            {
              type: 'string',
              minLength: 1,
              maxLength: 500,
              description: 'Why this release is a major, minor, or patch release, in one line.',
            },
            {
              type: 'string',
              minLength: 1,
              maxLength: 500,
              description: 'Why this release is a major, minor, or patch release, in one line.',
            },
          ],
        },
        changes: {
          description:
            'Required for action: publish. Only used for action: publish, update. Omit for other actions.',
          anyOf: [
            {
              minItems: 1,
              maxItems: 50,
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  text: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 500,
                    description: 'What changed, in one line a user reads.',
                  },
                  workflowId: {
                    description: 'The workflow it changed.',
                    type: 'string',
                    minLength: 1,
                    maxLength: 128,
                  },
                  deploymentVersionId: {
                    description:
                      'The deployment it shipped in; requires workflowId of that workflow.',
                    type: 'string',
                    minLength: 1,
                    maxLength: 128,
                  },
                  chatId: {
                    description:
                      'The chat where the change was made; defaults to the chat publishing it.',
                    type: 'string',
                    format: 'uuid',
                    pattern:
                      '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
                  },
                },
                required: ['text'],
                additionalProperties: false,
              },
            },
            {
              description: 'Replaces every change line of the release.',
              maxItems: 50,
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  text: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 500,
                    description: 'What changed, in one line a user reads.',
                  },
                  workflowId: {
                    description: 'The workflow it changed.',
                    type: 'string',
                    minLength: 1,
                    maxLength: 128,
                  },
                  deploymentVersionId: {
                    description:
                      'The deployment it shipped in; requires workflowId of that workflow.',
                    type: 'string',
                    minLength: 1,
                    maxLength: 128,
                  },
                  chatId: {
                    description:
                      'The chat where the change was made; defaults to the chat publishing it.',
                    type: 'string',
                    format: 'uuid',
                    pattern:
                      '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
                  },
                },
                required: ['text'],
                additionalProperties: false,
              },
            },
          ],
        },
        expectedRevision: {
          description:
            'The revision from get, list, or publish. Required for action: update. Only used for action: update. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 32,
        },
        version: {
          description: 'Only used for action: update. Omit for other actions.',
          type: 'string',
          minLength: 5,
          maxLength: 40,
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  workspaces: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        name: {
          type: 'string',
          minLength: 1,
        },
        skipDefaultWorkflow: {
          default: false,
          type: 'boolean',
        },
        action: {
          type: 'string',
          const: 'create',
        },
      },
      required: ['name', 'action'],
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  settings: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['account', 'organization', 'workspace'],
        },
        workspaceId: {
          description:
            'Explicit workspace target in organization chat; omit for account and organization settings.',
          type: 'string',
          format: 'uuid',
          pattern:
            '^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',
        },
        action: {
          anyOf: [
            {
              type: 'string',
              const: 'list',
            },
            {
              type: 'string',
              const: 'get',
            },
            {
              type: 'string',
              const: 'open',
            },
            {
              type: 'string',
              const: 'describe',
            },
            {
              type: 'string',
              const: 'execute',
            },
            {
              type: 'string',
              const: 'update',
            },
          ],
        },
        section: {
          description:
            'Required for action: get, open, describe, execute, update. Only used for action: get, open, describe, execute, update. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 64,
        },
        operation: {
          description:
            'Required for action: describe, execute. Only used for action: describe, execute. Omit for other actions.',
          anyOf: [
            {
              type: 'string',
              minLength: 1,
              maxLength: 64,
            },
            {
              type: 'string',
              minLength: 1,
              maxLength: 64,
              description: 'Exact operation from get for this section.',
            },
          ],
        },
        input: {
          description:
            'Inputs matching the operation schema from get. Required for action: execute. Only used for action: execute. Omit for other actions.',
          type: 'object',
          propertyNames: {
            type: 'string',
          },
          additionalProperties: {},
        },
        changes: {
          description:
            'Only fields from the updateSchema returned by get. Unrecognized fields are rejected; secrets use the setup UI. Required for action: update. Only used for action: update. Omit for other actions.',
          type: 'object',
          propertyNames: {
            type: 'string',
          },
          additionalProperties: {},
        },
      },
      required: ['scope', 'action'],
      additionalProperties: false,
    },
    resultSchema: undefined,
  },
  search_sources: {
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        action: {
          anyOf: [
            {
              type: 'string',
              const: 'list',
            },
            {
              type: 'string',
              const: 'get',
            },
            {
              type: 'string',
              const: 'providers',
            },
            {
              type: 'string',
              const: 'setup',
            },
            {
              type: 'string',
              const: 'approve',
            },
            {
              type: 'string',
              const: 'custom_list',
            },
            {
              type: 'string',
              const: 'custom_setup',
            },
            {
              type: 'string',
              const: 'custom_tools',
            },
            {
              type: 'string',
              const: 'custom_call',
            },
            {
              type: 'string',
              const: 'custom_try',
            },
            {
              type: 'string',
              const: 'custom_save',
            },
          ],
        },
        cursor: {
          description: 'Only used for action: list. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 1024,
        },
        connectorType: {
          description:
            'Required for action: setup, approve. Only used for action: list, setup, approve. Omit for other actions.',
          anyOf: [
            {
              type: 'string',
              minLength: 1,
              maxLength: 100,
            },
            {
              type: 'string',
              minLength: 1,
              maxLength: 100,
            },
          ],
        },
        search: {
          description: 'Only used for action: list. Omit for other actions.',
          type: 'string',
          maxLength: 200,
        },
        connectorId: {
          description:
            'Required for action: get. Only used for action: get. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 255,
        },
        accessMode: {
          description:
            'Required for action: setup. Only used for action: setup. Omit for other actions.',
          type: 'string',
          enum: ['admin', 'members'],
        },
        approved: {
          description:
            'Required for action: approve. Only used for action: approve. Omit for other actions.',
          type: 'boolean',
        },
        sourceId: {
          description:
            'A sourceId from custom_list. Required for action: custom_setup, custom_tools, custom_call, custom_try, custom_save. Only used for action: custom_setup, custom_tools, custom_call, custom_try, custom_save. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
        names: {
          description:
            'Tools to return in full, with their inputs. Omit for every read tool in brief. Only used for action: custom_tools. Omit for other actions.',
          minItems: 1,
          maxItems: 10,
          type: 'array',
          items: {
            type: 'string',
            minLength: 1,
            maxLength: 128,
          },
        },
        tool: {
          description:
            'Required for action: custom_call. Only used for action: custom_call. Omit for other actions.',
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
        arguments: {
          description:
            'Required for action: custom_call. Only used for action: custom_call. Omit for other actions.',
          type: 'object',
          propertyNames: {
            type: 'string',
          },
          additionalProperties: {},
        },
        setup: {
          description:
            'Required for action: custom_save. Only used for action: custom_try, custom_save. Omit for other actions.',
          anyOf: [
            {
              description: 'The draft to try. Omit to try the saved setup.',
              type: 'object',
              properties: {
                linkHosts: {
                  minItems: 1,
                  maxItems: 10,
                  type: 'array',
                  items: {
                    type: 'string',
                    pattern: '^[a-z0-9-]+(\\.[a-z0-9-]+)+$',
                  },
                  description: 'Hosts result links may point to. Subdomains are included.',
                },
                recordTypes: {
                  minItems: 1,
                  maxItems: 4,
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      name: {
                        type: 'string',
                        minLength: 1,
                        maxLength: 60,
                        description: 'What people call these records, such as Vendors.',
                      },
                      searches: {
                        minItems: 1,
                        maxItems: 4,
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            tool: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 128,
                              description: 'A tool of this source added as read.',
                            },
                            arguments: {
                              type: 'object',
                              propertyNames: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 200,
                              },
                              additionalProperties: {
                                $ref: '#/definitions/__schema0',
                              },
                              description:
                                'The arguments to call the tool with, exactly as the tool takes them, with placeholders where a value changes. Placeholders: {query}, {limit}, {cursor}, {startDate}, {endDate}, {modifiedAfter}, {modifiedBefore}; in read, {record.<path>} takes a value from the search result being opened. A string that is only a placeholder keeps the value’s type; an argument whose placeholder has no value is left out. Formats go after a colon: {startDate:date} is YYYY-MM-DD, {startDate:epoch} is seconds, {limit:max25} caps a number, {record.html_url:segment1} is the first part of a link’s path. {query} is escaped inside quotes, as in text ~ "{query}"; use {query:doubled} where the quote is escaped by doubling it. Write any other value, such as an organization slug, literally.',
                            },
                            results: {
                              description:
                                'Only when this tool returns another shape than the record type’s results.',
                              type: 'object',
                              properties: {
                                hits: {
                                  type: 'string',
                                  maxLength: 500,
                                  description:
                                    'Path to the array of results. Empty when the response is itself the array.',
                                },
                                title: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                  description:
                                    'Path within one result, or text with {path} placeholders.',
                                },
                                url: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                  description:
                                    'Path to the link people open, or a link built with {path} placeholders.',
                                },
                                snippet: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                author: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                modifiedAt: {
                                  description: 'When the record last changed.',
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                startsAt: {
                                  description: 'When an event or meeting starts.',
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                nextCursor: {
                                  description:
                                    'Path in the response, not in a result, to what {cursor} takes for the next page.',
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                keepOnly: {
                                  description: 'Drops results whose field has another value.',
                                  type: 'object',
                                  properties: {
                                    field: {
                                      type: 'string',
                                      minLength: 1,
                                      maxLength: 500,
                                    },
                                    equals: {
                                      anyOf: [
                                        {
                                          type: 'string',
                                        },
                                        {
                                          type: 'number',
                                        },
                                        {
                                          type: 'boolean',
                                        },
                                      ],
                                    },
                                  },
                                  required: ['field', 'equals'],
                                  additionalProperties: false,
                                },
                              },
                              required: ['hits', 'title', 'url'],
                              additionalProperties: false,
                            },
                            ranked: {
                              default: true,
                              description:
                                'False when the tool does not return its best matches first.',
                              type: 'boolean',
                            },
                          },
                          required: ['tool', 'arguments'],
                          additionalProperties: false,
                        },
                        description:
                          'Each runs for every query and their results merge. Each uses {query}.',
                      },
                      list: {
                        description: 'Lists recent records when a search has no words.',
                        type: 'object',
                        properties: {
                          tool: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 128,
                            description: 'A tool of this source added as read.',
                          },
                          arguments: {
                            type: 'object',
                            propertyNames: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 200,
                            },
                            additionalProperties: {
                              $ref: '#/definitions/__schema0',
                            },
                            description:
                              'The arguments to call the tool with, exactly as the tool takes them, with placeholders where a value changes. Placeholders: {query}, {limit}, {cursor}, {startDate}, {endDate}, {modifiedAfter}, {modifiedBefore}; in read, {record.<path>} takes a value from the search result being opened. A string that is only a placeholder keeps the value’s type; an argument whose placeholder has no value is left out. Formats go after a colon: {startDate:date} is YYYY-MM-DD, {startDate:epoch} is seconds, {limit:max25} caps a number, {record.html_url:segment1} is the first part of a link’s path. {query} is escaped inside quotes, as in text ~ "{query}"; use {query:doubled} where the quote is escaped by doubling it. Write any other value, such as an organization slug, literally.',
                          },
                          results: {
                            description:
                              'Only when this tool returns another shape than the record type’s results.',
                            type: 'object',
                            properties: {
                              hits: {
                                type: 'string',
                                maxLength: 500,
                                description:
                                  'Path to the array of results. Empty when the response is itself the array.',
                              },
                              title: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                                description:
                                  'Path within one result, or text with {path} placeholders.',
                              },
                              url: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                                description:
                                  'Path to the link people open, or a link built with {path} placeholders.',
                              },
                              snippet: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              author: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              modifiedAt: {
                                description: 'When the record last changed.',
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              startsAt: {
                                description: 'When an event or meeting starts.',
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              nextCursor: {
                                description:
                                  'Path in the response, not in a result, to what {cursor} takes for the next page.',
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              keepOnly: {
                                description: 'Drops results whose field has another value.',
                                type: 'object',
                                properties: {
                                  field: {
                                    type: 'string',
                                    minLength: 1,
                                    maxLength: 500,
                                  },
                                  equals: {
                                    anyOf: [
                                      {
                                        type: 'string',
                                      },
                                      {
                                        type: 'number',
                                      },
                                      {
                                        type: 'boolean',
                                      },
                                    ],
                                  },
                                },
                                required: ['field', 'equals'],
                                additionalProperties: false,
                              },
                            },
                            required: ['hits', 'title', 'url'],
                            additionalProperties: false,
                          },
                        },
                        required: ['tool', 'arguments'],
                        additionalProperties: false,
                      },
                      results: {
                        type: 'object',
                        properties: {
                          hits: {
                            type: 'string',
                            maxLength: 500,
                            description:
                              'Path to the array of results. Empty when the response is itself the array.',
                          },
                          title: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description:
                              'Path within one result, or text with {path} placeholders.',
                          },
                          url: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description:
                              'Path to the link people open, or a link built with {path} placeholders.',
                          },
                          snippet: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          author: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          modifiedAt: {
                            description: 'When the record last changed.',
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          startsAt: {
                            description: 'When an event or meeting starts.',
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          nextCursor: {
                            description:
                              'Path in the response, not in a result, to what {cursor} takes for the next page.',
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          keepOnly: {
                            description: 'Drops results whose field has another value.',
                            type: 'object',
                            properties: {
                              field: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              equals: {
                                anyOf: [
                                  {
                                    type: 'string',
                                  },
                                  {
                                    type: 'number',
                                  },
                                  {
                                    type: 'boolean',
                                  },
                                ],
                              },
                            },
                            required: ['field', 'equals'],
                            additionalProperties: false,
                          },
                        },
                        required: ['hits', 'title', 'url'],
                        additionalProperties: false,
                        description:
                          'Where each value is. A path joins keys with dots and takes array positions as numbers, such as owner.name or links.0.href.',
                      },
                      read: {
                        type: 'object',
                        properties: {
                          tool: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 128,
                            description: 'A tool of this source added as read.',
                          },
                          arguments: {
                            type: 'object',
                            propertyNames: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 200,
                            },
                            additionalProperties: {
                              $ref: '#/definitions/__schema0',
                            },
                            description:
                              'The arguments to call the tool with, exactly as the tool takes them, with placeholders where a value changes. Placeholders: {query}, {limit}, {cursor}, {startDate}, {endDate}, {modifiedAfter}, {modifiedBefore}; in read, {record.<path>} takes a value from the search result being opened. A string that is only a placeholder keeps the value’s type; an argument whose placeholder has no value is left out. Formats go after a colon: {startDate:date} is YYYY-MM-DD, {startDate:epoch} is seconds, {limit:max25} caps a number, {record.html_url:segment1} is the first part of a link’s path. {query} is escaped inside quotes, as in text ~ "{query}"; use {query:doubled} where the quote is escaped by doubling it. Write any other value, such as an organization slug, literally.',
                          },
                          title: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description: 'Path in the response, or text with placeholders.',
                          },
                          url: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description: 'Path in the response, or text with placeholders.',
                          },
                          modifiedAt: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          startsAt: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          content: {
                            description:
                              'Paths of the text to read, in order. Omit to read the whole response.',
                            minItems: 1,
                            maxItems: 20,
                            type: 'array',
                            items: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 500,
                            },
                          },
                        },
                        required: ['tool', 'arguments', 'title', 'url'],
                        additionalProperties: false,
                        description: 'Opens one result.',
                      },
                    },
                    required: ['name', 'searches', 'results', 'read'],
                    additionalProperties: false,
                  },
                },
              },
              required: ['linkHosts', 'recordTypes'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: {
                linkHosts: {
                  minItems: 1,
                  maxItems: 10,
                  type: 'array',
                  items: {
                    type: 'string',
                    pattern: '^[a-z0-9-]+(\\.[a-z0-9-]+)+$',
                  },
                  description: 'Hosts result links may point to. Subdomains are included.',
                },
                recordTypes: {
                  minItems: 1,
                  maxItems: 4,
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      name: {
                        type: 'string',
                        minLength: 1,
                        maxLength: 60,
                        description: 'What people call these records, such as Vendors.',
                      },
                      searches: {
                        minItems: 1,
                        maxItems: 4,
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            tool: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 128,
                              description: 'A tool of this source added as read.',
                            },
                            arguments: {
                              type: 'object',
                              propertyNames: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 200,
                              },
                              additionalProperties: {
                                $ref: '#/definitions/__schema0',
                              },
                              description:
                                'The arguments to call the tool with, exactly as the tool takes them, with placeholders where a value changes. Placeholders: {query}, {limit}, {cursor}, {startDate}, {endDate}, {modifiedAfter}, {modifiedBefore}; in read, {record.<path>} takes a value from the search result being opened. A string that is only a placeholder keeps the value’s type; an argument whose placeholder has no value is left out. Formats go after a colon: {startDate:date} is YYYY-MM-DD, {startDate:epoch} is seconds, {limit:max25} caps a number, {record.html_url:segment1} is the first part of a link’s path. {query} is escaped inside quotes, as in text ~ "{query}"; use {query:doubled} where the quote is escaped by doubling it. Write any other value, such as an organization slug, literally.',
                            },
                            results: {
                              description:
                                'Only when this tool returns another shape than the record type’s results.',
                              type: 'object',
                              properties: {
                                hits: {
                                  type: 'string',
                                  maxLength: 500,
                                  description:
                                    'Path to the array of results. Empty when the response is itself the array.',
                                },
                                title: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                  description:
                                    'Path within one result, or text with {path} placeholders.',
                                },
                                url: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                  description:
                                    'Path to the link people open, or a link built with {path} placeholders.',
                                },
                                snippet: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                author: {
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                modifiedAt: {
                                  description: 'When the record last changed.',
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                startsAt: {
                                  description: 'When an event or meeting starts.',
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                nextCursor: {
                                  description:
                                    'Path in the response, not in a result, to what {cursor} takes for the next page.',
                                  type: 'string',
                                  minLength: 1,
                                  maxLength: 500,
                                },
                                keepOnly: {
                                  description: 'Drops results whose field has another value.',
                                  type: 'object',
                                  properties: {
                                    field: {
                                      type: 'string',
                                      minLength: 1,
                                      maxLength: 500,
                                    },
                                    equals: {
                                      anyOf: [
                                        {
                                          type: 'string',
                                        },
                                        {
                                          type: 'number',
                                        },
                                        {
                                          type: 'boolean',
                                        },
                                      ],
                                    },
                                  },
                                  required: ['field', 'equals'],
                                  additionalProperties: false,
                                },
                              },
                              required: ['hits', 'title', 'url'],
                              additionalProperties: false,
                            },
                            ranked: {
                              default: true,
                              description:
                                'False when the tool does not return its best matches first.',
                              type: 'boolean',
                            },
                          },
                          required: ['tool', 'arguments'],
                          additionalProperties: false,
                        },
                        description:
                          'Each runs for every query and their results merge. Each uses {query}.',
                      },
                      list: {
                        description: 'Lists recent records when a search has no words.',
                        type: 'object',
                        properties: {
                          tool: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 128,
                            description: 'A tool of this source added as read.',
                          },
                          arguments: {
                            type: 'object',
                            propertyNames: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 200,
                            },
                            additionalProperties: {
                              $ref: '#/definitions/__schema0',
                            },
                            description:
                              'The arguments to call the tool with, exactly as the tool takes them, with placeholders where a value changes. Placeholders: {query}, {limit}, {cursor}, {startDate}, {endDate}, {modifiedAfter}, {modifiedBefore}; in read, {record.<path>} takes a value from the search result being opened. A string that is only a placeholder keeps the value’s type; an argument whose placeholder has no value is left out. Formats go after a colon: {startDate:date} is YYYY-MM-DD, {startDate:epoch} is seconds, {limit:max25} caps a number, {record.html_url:segment1} is the first part of a link’s path. {query} is escaped inside quotes, as in text ~ "{query}"; use {query:doubled} where the quote is escaped by doubling it. Write any other value, such as an organization slug, literally.',
                          },
                          results: {
                            description:
                              'Only when this tool returns another shape than the record type’s results.',
                            type: 'object',
                            properties: {
                              hits: {
                                type: 'string',
                                maxLength: 500,
                                description:
                                  'Path to the array of results. Empty when the response is itself the array.',
                              },
                              title: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                                description:
                                  'Path within one result, or text with {path} placeholders.',
                              },
                              url: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                                description:
                                  'Path to the link people open, or a link built with {path} placeholders.',
                              },
                              snippet: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              author: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              modifiedAt: {
                                description: 'When the record last changed.',
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              startsAt: {
                                description: 'When an event or meeting starts.',
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              nextCursor: {
                                description:
                                  'Path in the response, not in a result, to what {cursor} takes for the next page.',
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              keepOnly: {
                                description: 'Drops results whose field has another value.',
                                type: 'object',
                                properties: {
                                  field: {
                                    type: 'string',
                                    minLength: 1,
                                    maxLength: 500,
                                  },
                                  equals: {
                                    anyOf: [
                                      {
                                        type: 'string',
                                      },
                                      {
                                        type: 'number',
                                      },
                                      {
                                        type: 'boolean',
                                      },
                                    ],
                                  },
                                },
                                required: ['field', 'equals'],
                                additionalProperties: false,
                              },
                            },
                            required: ['hits', 'title', 'url'],
                            additionalProperties: false,
                          },
                        },
                        required: ['tool', 'arguments'],
                        additionalProperties: false,
                      },
                      results: {
                        type: 'object',
                        properties: {
                          hits: {
                            type: 'string',
                            maxLength: 500,
                            description:
                              'Path to the array of results. Empty when the response is itself the array.',
                          },
                          title: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description:
                              'Path within one result, or text with {path} placeholders.',
                          },
                          url: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description:
                              'Path to the link people open, or a link built with {path} placeholders.',
                          },
                          snippet: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          author: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          modifiedAt: {
                            description: 'When the record last changed.',
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          startsAt: {
                            description: 'When an event or meeting starts.',
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          nextCursor: {
                            description:
                              'Path in the response, not in a result, to what {cursor} takes for the next page.',
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          keepOnly: {
                            description: 'Drops results whose field has another value.',
                            type: 'object',
                            properties: {
                              field: {
                                type: 'string',
                                minLength: 1,
                                maxLength: 500,
                              },
                              equals: {
                                anyOf: [
                                  {
                                    type: 'string',
                                  },
                                  {
                                    type: 'number',
                                  },
                                  {
                                    type: 'boolean',
                                  },
                                ],
                              },
                            },
                            required: ['field', 'equals'],
                            additionalProperties: false,
                          },
                        },
                        required: ['hits', 'title', 'url'],
                        additionalProperties: false,
                        description:
                          'Where each value is. A path joins keys with dots and takes array positions as numbers, such as owner.name or links.0.href.',
                      },
                      read: {
                        type: 'object',
                        properties: {
                          tool: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 128,
                            description: 'A tool of this source added as read.',
                          },
                          arguments: {
                            type: 'object',
                            propertyNames: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 200,
                            },
                            additionalProperties: {
                              $ref: '#/definitions/__schema0',
                            },
                            description:
                              'The arguments to call the tool with, exactly as the tool takes them, with placeholders where a value changes. Placeholders: {query}, {limit}, {cursor}, {startDate}, {endDate}, {modifiedAfter}, {modifiedBefore}; in read, {record.<path>} takes a value from the search result being opened. A string that is only a placeholder keeps the value’s type; an argument whose placeholder has no value is left out. Formats go after a colon: {startDate:date} is YYYY-MM-DD, {startDate:epoch} is seconds, {limit:max25} caps a number, {record.html_url:segment1} is the first part of a link’s path. {query} is escaped inside quotes, as in text ~ "{query}"; use {query:doubled} where the quote is escaped by doubling it. Write any other value, such as an organization slug, literally.',
                          },
                          title: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description: 'Path in the response, or text with placeholders.',
                          },
                          url: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                            description: 'Path in the response, or text with placeholders.',
                          },
                          modifiedAt: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          startsAt: {
                            type: 'string',
                            minLength: 1,
                            maxLength: 500,
                          },
                          content: {
                            description:
                              'Paths of the text to read, in order. Omit to read the whole response.',
                            minItems: 1,
                            maxItems: 20,
                            type: 'array',
                            items: {
                              type: 'string',
                              minLength: 1,
                              maxLength: 500,
                            },
                          },
                        },
                        required: ['tool', 'arguments', 'title', 'url'],
                        additionalProperties: false,
                        description: 'Opens one result.',
                      },
                    },
                    required: ['name', 'searches', 'results', 'read'],
                    additionalProperties: false,
                  },
                },
              },
              required: ['linkHosts', 'recordTypes'],
              additionalProperties: false,
            },
          ],
        },
        queries: {
          description:
            'Words the admin would type that match records their own account can open. Together they should find something for every record type. Required for action: custom_try, custom_save. Only used for action: custom_try, custom_save. Omit for other actions.',
          minItems: 1,
          maxItems: 3,
          type: 'array',
          items: {
            type: 'string',
            minLength: 1,
            maxLength: 200,
          },
        },
        expectedRevision: {
          description:
            'The revision custom_setup returned. Required for action: custom_save. Only used for action: custom_save. Omit for other actions.',
          type: 'integer',
          minimum: 0,
          maximum: 9007199254740991,
        },
      },
      required: ['action'],
      additionalProperties: false,
      definitions: {
        __schema0: {
          anyOf: [
            {
              type: 'string',
            },
            {
              type: 'number',
            },
            {
              type: 'boolean',
            },
            {
              type: 'null',
            },
            {
              type: 'array',
              items: {
                $ref: '#/definitions/__schema0',
              },
            },
            {
              type: 'object',
              propertyNames: {
                type: 'string',
              },
              additionalProperties: {
                $ref: '#/definitions/__schema0',
              },
            },
          ],
        },
      },
    },
    resultSchema: undefined,
  },
}
