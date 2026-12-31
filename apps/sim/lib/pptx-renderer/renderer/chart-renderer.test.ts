/**
 * @vitest-environment jsdom
 */
import { use } from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseXml } from '@/lib/pptx-renderer/parser/xml-parser'
import { renderChart } from '@/lib/pptx-renderer/renderer/chart-renderer'
import { createRenderContext } from '@/lib/pptx-renderer/renderer/render-context.test-helpers'

const chartSize = vi.hoisted(() => ({ w: 640, h: 400 }))

// jsdom has no canvas, so charts are drawn server-side to SVG at the frame's size instead.
vi.mock('@/lib/pptx-renderer/renderer/echarts-runtime', async (importOriginal) => {
  const runtime =
    await importOriginal<typeof import('@/lib/pptx-renderer/renderer/echarts-runtime')>()
  return {
    ...runtime,
    init: () =>
      runtime.init(null, null, {
        renderer: 'svg',
        ssr: true,
        width: chartSize.w,
        height: chartSize.h,
      }),
  }
})

use([SVGRenderer])

beforeEach(() => {
  // Without a canvas context ECharts measures text with its built-in estimate.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

const NAMESPACES =
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'

const pointList = (values: (string | number)[]) =>
  values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('')
const points = (values: (string | number)[]) =>
  `<c:ptCount val="${values.length}"/>${pointList(values)}`

const strRef = (values: string[]) =>
  `<c:strRef><c:strCache>${points(values)}</c:strCache></c:strRef>`
const numRef = (values: number[], formatCode = 'General') =>
  `<c:numRef><c:numCache><c:formatCode>${formatCode}</c:formatCode>${points(values)}</c:numCache></c:numRef>`

const series = (name: string, cat: string, val: string, extra = '') =>
  `<c:ser><c:tx>${strRef([name])}</c:tx>${extra}<c:cat>${cat}</c:cat><c:val>${val}</c:val></c:ser>`

const dataLabels = (flags: Record<string, 0 | 1>, extra = '') =>
  `<c:dLbls>${extra}${Object.entries(flags)
    .map(([flag, on]) => `<c:${flag} val="${on}"/>`)
    .join('')}</c:dLbls>`

const AXES =
  '<c:catAx><c:axId val="1"/><c:delete val="0"/><c:axPos val="b"/></c:catAx><c:valAx><c:axId val="2"/><c:delete val="0"/><c:axPos val="l"/>VAL_AX</c:valAx>'

/** A chart part whose plot area holds `plot`, plus axes when it is a bar chart. */
const chartSpace = ({
  plot,
  valAx = '',
  legend = '',
  title = '<c:autoTitleDeleted val="1"/>',
  fontSize,
}: {
  plot: string
  valAx?: string
  legend?: string
  title?: string
  fontSize?: number
}) =>
  `<c:chartSpace ${NAMESPACES}><c:chart>${title}<c:plotArea>${plot}${
    plot.startsWith('<c:barChart') ? AXES.replace('VAL_AX', valAx) : ''
  }</c:plotArea>${legend}</c:chart>${
    fontSize
      ? `<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="${fontSize * 100}"/></a:pPr></a:p></c:txPr>`
      : ''
  }</c:chartSpace>`

const barChart = (grouping: string, seriesXml: string, extra = '') =>
  `<c:barChart><c:barDir val="col"/><c:grouping val="${grouping}"/>${seriesXml}${extra}</c:barChart>`

/** Render the chart part through the slide renderer's entry point, as a slide frame of `size`. */
function renderChartNode(xml: string, size = { w: 640, h: 400 }) {
  chartSize.w = size.w
  chartSize.h = size.h
  const context = createRenderContext()
  context.chartInstances = new Set()
  context.presentation.charts.set('ppt/charts/chart1.xml', parseXml(xml))
  const frames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback)
    return frames.length
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(size.w)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(size.h)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )

  const wrapper = renderChart(
    {
      id: '2',
      name: 'Chart',
      nodeType: 'chart',
      chartPath: 'ppt/charts/chart1.xml',
      position: { x: 0, y: 0 },
      size,
      rotation: 0,
      flipH: false,
      flipV: false,
      source: parseXml(xml),
    },
    context
  )
  document.body.appendChild(wrapper)
  for (const frame of frames) frame(0)
  const [chart] = context.chartInstances
  return { wrapper, chart }
}

/** Render the chart and read the text it draws, with each text's position. */
function renderChartSvg(xml: string, size = { w: 640, h: 400 }) {
  const { chart } = renderChartNode(xml, size)
  const svg = chart?.renderToSVGString() ?? ''
  chart?.dispose()
  const texts = Array.from(
    svg.matchAll(/<text[^>]*transform="translate\(([-\d.]+) ([-\d.]+)\)"[^>]*>([^<]*)<\/text>/g),
    ([, x, y, text]) => ({ text, x: Number(x), y: Number(y) })
  )
  return { svg, texts: texts.map((t) => t.text), positions: texts }
}

describe('renderChart', () => {
  const quarters = ['Q1 26', 'Q2 26', 'Q3 26']

  it.each([
    [
      'a multi-level string reference (pptxgenjs)',
      `<c:multiLvlStrRef><c:multiLvlStrCache><c:ptCount val="3"/><c:lvl>${pointList(quarters)}</c:lvl><c:lvl><c:pt idx="0"><c:v>2026</c:v></c:pt></c:lvl></c:multiLvlStrCache></c:multiLvlStrRef>`,
    ],
    ['a string literal', `<c:strLit>${points(quarters)}</c:strLit>`],
  ])('labels the category axis from %s', (_, cat) => {
    const { texts } = renderChartSvg(
      chartSpace({ plot: barChart('clustered', series('ARR', cat, numRef([420, 610, 880]))) })
    )

    expect(texts).toEqual(expect.arrayContaining(quarters))
    expect(texts).not.toContain('2026')
  })

  it('plots values given as a number literal', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'clustered',
          series(
            'ARR',
            strRef(['Q1']),
            `<c:numLit>${points([42])}</c:numLit>`,
            dataLabels({ showVal: 1 })
          )
        ),
      })
    )

    expect(texts).toContain('42')
  })

  it('plots a series whose point count is beyond any real chart', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'clustered',
          series(
            'ARR',
            strRef(['Q1']),
            numRef([42]).replace('<c:ptCount val="1"/>', '<c:ptCount val="4294967296"/>'),
            dataLabels({ showVal: 1 })
          )
        ),
      })
    )

    expect(texts).toContain('42')
  })

  it('plots a cache that leaves out its optional point count', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'clustered',
          series(
            'ARR',
            strRef(['Q1', 'Q2']).replace('<c:ptCount val="2"/>', ''),
            numRef([42, 57]).replace('<c:ptCount val="2"/>', ''),
            dataLabels({ showVal: 1 })
          )
        ),
      })
    )

    expect(texts).toEqual(expect.arrayContaining(['Q1', 'Q2', '42', '57']))
  })

  it('lets a source-linked point label override a fixed series label format', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'clustered',
          series(
            'ARR',
            strRef(['Q1', 'Q2']),
            numRef([420, 1390], '$#,##0'),
            dataLabels(
              { showVal: 1 },
              '<c:dLbl><c:idx val="1"/><c:numFmt formatCode="0.0" sourceLinked="1"/><c:showVal val="1"/></c:dLbl><c:numFmt formatCode="0.0" sourceLinked="0"/>'
            )
          )
        ),
      })
    )

    expect(texts).toEqual(expect.arrayContaining(['420.0', '$1,390']))
  })

  it('keeps an axis set to General instead of borrowing the series format', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'clustered',
          series('ARR', strRef(['Q1', 'Q2']), numRef([420, 1390], '$#,##0'))
        ),
        valAx: '<c:numFmt formatCode="General" sourceLinked="0"/>',
      })
    )

    expect(texts).toContain('1500')
    expect(texts).not.toContain('$1,500')
  })

  it('formats the value axis and data labels with their number formats', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'clustered',
          series(
            'ARR',
            strRef(['Q1', 'Q2']),
            numRef([420, 1390]),
            dataLabels({ showVal: 1 }, '<c:numFmt formatCode="#,##0" sourceLinked="0"/>')
          )
        ),
        valAx: '<c:numFmt formatCode="$#,##0" sourceLinked="0"/>',
      })
    )

    expect(texts).toEqual(expect.arrayContaining(['1,390', '$1,500', '$0']))
  })

  it('formats a source-linked axis with the series number format', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'clustered',
          series('ARR', strRef(['Q1', 'Q2']), numRef([420, 1390], '$#,##0'))
        ),
        valAx: '<c:numFmt formatCode="0.0" sourceLinked="1"/>',
      })
    )

    expect(texts).toContain('$1,500')
    expect(texts).not.toContain('1500.0')
  })

  it('runs a 100% stacked value axis from 0% to 100%', () => {
    const months = strRef(['Oct', 'Nov'])
    const { texts } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'percentStacked',
          series('Healthy', months, numRef([61, 64])) +
            series('At risk', months, numRef([27, 25])) +
            series('Critical', months, numRef([12, 11]))
        ),
      })
    )

    expect(texts).toEqual(expect.arrayContaining(['0%', '100%']))
    expect(texts).not.toContain('120')
  })

  it('lets a point label override the series labels of a doughnut', () => {
    const pointLabel = (idx: number) =>
      `<c:dLbl><c:idx val="${idx}"/><c:numFmt formatCode="0%" sourceLinked="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/></c:dLbl>`
    const { texts } = renderChartSvg(
      chartSpace({
        plot: `<c:doughnutChart>${series(
          'Mix',
          strRef(['Enterprise', 'Mid-market', 'SMB']),
          numRef([55, 30, 15]),
          dataLabels(
            { showVal: 0, showCatName: 1, showSerName: 0, showPercent: 1, showLeaderLines: 0 },
            pointLabel(0) + pointLabel(1) + pointLabel(2)
          )
        )}<c:holeSize val="60"/></c:doughnutChart>`,
      })
    )

    expect(texts).toEqual(expect.arrayContaining(['55%', '30%', '15%']))
    expect(texts.join(' ')).not.toMatch(/Enterprise|SMB/)
  })

  it('keeps chart-wide pie labels when the series only sets one point', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: `<c:pieChart>${series(
          'Mix',
          strRef(['Enterprise', 'Mid-market', 'SMB']),
          numRef([50, 30, 20]),
          '<c:dLbls><c:dLbl><c:idx val="0"/><c:showCatName val="1"/></c:dLbl></c:dLbls>'
        )}${dataLabels({ showPercent: 1 })}</c:pieChart>`,
      })
    )

    expect(texts).toEqual(expect.arrayContaining(['Enterprise, 50%', '30%', '20%']))
  })

  it('keeps a titled pie inside the chart and clear of a right-hand legend', () => {
    const size = { w: 440, h: 500 }
    const { svg } = renderChartSvg(
      chartSpace({
        plot: `<c:pieChart>${series(
          'Tickets',
          strRef(['Onboarding', 'Adoption', 'Renewal']),
          numRef([40, 35, 25])
        )}${dataLabels({ showVal: 1, showLeaderLines: 1 })}</c:pieChart>`,
        title: '<c:autoTitleDeleted val="0"/>',
        legend: '<c:legend/>',
        fontSize: 18,
      }),
      size
    )

    const slice = svg.match(
      /<path d="M[\d.]+ [\d.]+A([\d.]+) [^"]*"[^>]*transform-origin="([\d.]+)px ([\d.]+)px"/
    )
    const [r, cx, cy] = (slice?.slice(1) ?? []).map(Number)
    expect(cx - r).toBeGreaterThanOrEqual(0)
    expect(cy - r).toBeGreaterThan(24)
    // The legend's widest entry, "Onboarding" at 24px, needs well over 100px.
    expect(cx + r).toBeLessThan(size.w - 100)
  })

  it('draws outside pie labels in full', () => {
    const { texts } = renderChartSvg(
      chartSpace({
        plot: `<c:pieChart>${series(
          'Share',
          strRef(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta']),
          numRef([35, 25, 15, 12, 8, 5]),
          dataLabels(
            { showVal: 0, showCatName: 1, showPercent: 1, showLeaderLines: 1 },
            '<c:dLblPos val="outEnd"/>'
          )
        )}</c:pieChart>`,
        legend: '<c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend>',
      }),
      { w: 430, h: 430 }
    )

    expect(texts).toEqual(
      expect.arrayContaining(['Alpha, 35%', 'Gamma, 15%', 'Delta, 12%', 'Epsilon, 8%', 'Zeta, 5%'])
    )
  })

  it('reserves room for a bottom legend that wraps below the category labels', () => {
    const months = strRef(['Oct', 'Nov', 'Dec'])
    const { positions } = renderChartSvg(
      chartSpace({
        plot: barChart(
          'stacked',
          ['Healthy accounts', 'At-risk accounts', 'Critical accounts', 'Churned accounts']
            .map((name) => series(name, months, numRef([40, 30, 20])))
            .join('')
        ),
        legend: '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>',
        fontSize: 18,
      })
    )

    const categoryLabel = positions.find((t) => t.text === 'Nov')
    const legendEntry = positions.find((t) => t.text === 'Healthy accounts')
    expect(categoryLabel).toBeDefined()
    expect(legendEntry).toBeDefined()
    // Both are centred on their line of 24px text, so a full line apart means no overlap.
    expect((legendEntry?.y ?? 0) - (categoryLabel?.y ?? 0)).toBeGreaterThanOrEqual(24)
  })

  it('colors a side legend of a pie with its slice colors', () => {
    const slice = (idx: number, hex: string) =>
      `<c:dPt><c:idx val="${idx}"/><c:spPr><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></c:spPr></c:dPt>`
    const xml = chartSpace({
      plot: `<c:pieChart>${series(
        'Mix',
        strRef(['Enterprise', 'SMB']),
        numRef([70, 30]),
        slice(0, '1E3A8A') + slice(1, '93C5FD')
      )}</c:pieChart>`,
      legend: '<c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend>',
    })
    const { wrapper } = renderChartNode(xml, { w: 400, h: 300 })

    const swatches = Array.from(wrapper.querySelectorAll('svg rect'), (rect) =>
      rect.getAttribute('fill')
    )
    expect(swatches).toEqual(['#1E3A8A', '#93C5FD'])
  })
})
