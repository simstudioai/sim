/** Reads a `#rgb` or `#rrggbb` token as channels; `null` for any other form. */
function hexChannels(value: string): [number, number, number] | null {
  const hex = value.startsWith('#') ? value.slice(1) : ''
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((digit) => digit + digit)
          .join('')
      : hex
  if (!/^[0-9a-f]{6}$/i.test(full)) return null
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as [
    number,
    number,
    number,
  ]
}

/** `from` moved `amount` (0 to 1) of the way to `to`; `from` itself when either isn't hex. */
function mixHex(from: string, to: string, amount: number): string {
  const start = hexChannels(from)
  const end = hexChannels(to)
  if (!start || !end) return from
  return `#${start
    .map((channel, index) =>
      Math.round(channel + (end[index] - channel) * amount)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`
}

/**
 * Mermaid `base` theme variables drawn from the app's tokens, so diagrams match the editor and
 * charts instead of Mermaid's stock palette. Mermaid derives shades from these with its own colour
 * library, so every token read here must resolve to a plain hex or rgb value.
 */
export function readMermaidThemeVariables(
  element: Element,
  darkMode: boolean
): Record<string, string | boolean> {
  const styles = getComputedStyle(element)
  const token = (name: string) => {
    const value = styles.getPropertyValue(name).trim()
    if (!value) throw new Error(`Missing diagram theme token ${name}`)
    return value
  }
  const background = token('--bg')
  const node = token('--surface-2')
  const muted = token('--surface-4')
  const subtle = token('--surface-5')
  const border = token('--border')
  const text = token('--text-primary')
  const line = token('--text-icon')
  /** Pie slices step from the ink toward the page so neighbouring slices stay apart. */
  const pieShade = (towardPage: number) => mixHex(text, background, towardPage)
  return {
    darkMode,
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: '14px',
    background,
    primaryColor: node,
    primaryTextColor: text,
    primaryBorderColor: border,
    secondaryColor: muted,
    secondaryTextColor: text,
    secondaryBorderColor: border,
    tertiaryColor: subtle,
    tertiaryTextColor: text,
    tertiaryBorderColor: border,
    mainBkg: node,
    nodeBorder: border,
    textColor: text,
    lineColor: token('--workflow-edge'),
    clusterBkg: token('--surface-3'),
    clusterBorder: border,
    edgeLabelBackground: background,
    noteBkgColor: muted,
    noteTextColor: text,
    noteBorderColor: border,
    actorBkg: node,
    actorBorder: border,
    actorTextColor: text,
    actorLineColor: line,
    signalColor: line,
    signalTextColor: text,
    labelBoxBkgColor: subtle,
    labelBoxBorderColor: border,
    labelTextColor: text,
    loopTextColor: text,
    sequenceNumberColor: background,
    pie1: pieShade(0),
    pie2: pieShade(0.2),
    pie3: pieShade(0.38),
    pie4: pieShade(0.52),
    pieStrokeColor: background,
    pieTitleTextColor: text,
    pieSectionTextColor: background,
    pieLegendTextColor: text,
  }
}

/**
 * Flowcharts drawn like workflow canvas blocks and edges: rounded cards with a 1.5px outline,
 * 1.5px edges without arrowheads, and subgraphs as rounded subflow containers. Labels are pinned
 * to the font Mermaid measured them with; otherwise they inherit the surrounding document's font
 * and line height and overflow their boxes. Edge rules are scoped to flowchart classes so sequence
 * and other diagrams keep their arrows.
 */
export function mermaidWorkflowCss(fontFamily: string): string {
  return `
  .label, .nodeLabel, .edgeLabel, .label p, .nodeLabel p, .edgeLabel p {
    font-family: ${fontFamily}; font-size: 14px; line-height: 1.5; letter-spacing: normal;
  }
  .edgeLabel, .edgeLabel p { font-size: 12px; }
  .node rect, .node polygon, .node circle, .node path { stroke-width: 1.5px; }
  .node rect { rx: 10px; ry: 10px; }
  .cluster rect { rx: 14px; ry: 14px; stroke-width: 1.5px; }
  .flowchart-link { stroke-width: 1.5px; marker-end: none !important; }
`
}
