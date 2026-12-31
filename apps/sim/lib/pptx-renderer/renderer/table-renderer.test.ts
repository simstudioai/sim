/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest'
import { parseGroupNode } from '@/lib/pptx-renderer/model/nodes/group-node'
import { parseTableNode, type TableNodeData } from '@/lib/pptx-renderer/model/nodes/table-node'
import { parseXml } from '@/lib/pptx-renderer/parser/xml-parser'
import { renderGroup } from '@/lib/pptx-renderer/renderer/group-renderer'
import { createRenderContext } from '@/lib/pptx-renderer/renderer/render-context.test-helpers'
import { renderTable } from '@/lib/pptx-renderer/renderer/table-renderer'

const EMU_PER_PX = 9525

const NAMESPACES =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'

/** A one-column graphicFrame `frameHeightPx` tall, holding rows of the given heights. */
function tableFrameXml(frameHeightPx: number, rowHeightsPx: number[]) {
  const rows = rowHeightsPx
    .map(
      (h, i) =>
        `<a:tr h="${h * EMU_PER_PX}"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Row ${i}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr>`
    )
    .join('')
  return `
      <p:graphicFrame ${NAMESPACES}>
        <p:nvGraphicFramePr><p:cNvPr id="2" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="${600 * EMU_PER_PX}" cy="${frameHeightPx * EMU_PER_PX}"/></p:xfrm>
        <a:graphic><a:graphicData><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="${600 * EMU_PER_PX}"/></a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic>
      </p:graphicFrame>
    `
}

function tableFrame(frameHeightPx: number, rowHeightsPx: number[]) {
  return parseTableNode(parseXml(tableFrameXml(frameHeightPx, rowHeightsPx)))
}

describe('renderTable', () => {
  it('grows a frame shorter than its rows instead of squeezing them into it', () => {
    const wrapper = renderTable(tableFrame(96, [48, 48, 48, 48, 48]), createRenderContext())

    const rowHeights = Array.from(wrapper.querySelectorAll('tr'), (tr) => tr.style.height)
    expect(rowHeights).toEqual(['48px', '48px', '48px', '48px', '48px'])
    expect(wrapper.style.height).not.toBe('96px')
  })

  it('scales row heights with a group drawn smaller than its child space', () => {
    const group = parseGroupNode(
      parseXml(`
        <p:grpSp ${NAMESPACES}>
          <p:nvGrpSpPr><p:cNvPr id="1" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
          <p:grpSpPr><a:xfrm>
            <a:off x="0" y="0"/><a:ext cx="${300 * EMU_PER_PX}" cy="${96 * EMU_PER_PX}"/>
            <a:chOff x="0" y="0"/><a:chExt cx="${600 * EMU_PER_PX}" cy="${192 * EMU_PER_PX}"/>
          </a:xfrm></p:grpSpPr>
          ${tableFrameXml(192, [48, 48, 48, 48])}
        </p:grpSp>
      `)
    )

    const wrapper = renderGroup(group, createRenderContext(), (child, ctx) =>
      renderTable(child as TableNodeData, ctx)
    )

    const rowHeights = Array.from(wrapper.querySelectorAll('tr'), (tr) => tr.style.height)
    expect(rowHeights).toEqual(['24px', '24px', '24px', '24px'])
  })
})
