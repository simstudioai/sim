import { parseXml } from '@/lib/pptx-renderer/parser/xml-parser'
import type { RenderContext } from '@/lib/pptx-renderer/renderer/render-context'

const EMPTY_NODE = parseXml(
  '<p:spTree xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" />'
)

/** A slide with nothing on it, whose theme, master and layout set nothing. */
export function createRenderContext(): RenderContext {
  const slide = {
    index: 0,
    nodes: [],
    layoutIndex: '',
    rels: new Map(),
    slidePath: 'ppt/slides/slide1.xml',
    showMasterSp: true,
  }

  return {
    presentation: {
      width: 960,
      height: 540,
      slides: [slide],
      layouts: new Map(),
      masters: new Map(),
      themes: new Map(),
      slideToLayout: new Map(),
      layoutToMaster: new Map(),
      masterToTheme: new Map(),
      media: new Map(),
      charts: new Map(),
      isWps: false,
    },
    slide,
    theme: {
      colorScheme: new Map(),
      majorFont: { latin: 'Calibri', ea: '', cs: '' },
      minorFont: { latin: 'Calibri', ea: '', cs: '' },
      fillStyles: [],
      lineStyles: [],
      effectStyles: [],
    },
    master: {
      colorMap: new Map(),
      textStyles: {},
      placeholders: [],
      spTree: EMPTY_NODE,
      rels: new Map(),
    },
    layout: {
      placeholders: [],
      spTree: EMPTY_NODE,
      rels: new Map(),
      showMasterSp: true,
    },
    mediaUrlCache: new Map(),
    colorCache: new Map(),
  }
}
