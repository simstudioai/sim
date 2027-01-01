/**
 * SIM-1933 optical-alignment probe, evaluated in the page by the visual tour after a step settles.
 * For each visible heading it finds the first block below it in the same section and compares the
 * left edge the eye reads (a row or card's first glyph or icon; an input, filled button or badge's
 * shape) with the heading's first glyph. It also records icon-plus-label buttons whose icon-side
 * padding is not 2px less than the label side. Returns `{ findings, excluded, buttons }`.
 */
;(() => {
  const MIN = 0.5
  const MAX = 16
  /** Past the 16px window, still recorded (flagged): a padded card's text sits 17-40px in. */
  const LARGE = 40
  const BAND = 48
  const MAX_HEADINGS = 200
  const MAX_SCAN = 4000

  const HEADING_SELECTOR = 'h1,h2,h3,h4,[role=heading],legend,label'
  const ROW_ROLES = new Set([
    'row',
    'listitem',
    'option',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'treeitem',
    'tab',
    'link',
    'button',
    'checkbox',
    'radio',
    'switch',
  ])
  const FIELD_SELECTOR =
    'input:not([type=checkbox]):not([type=radio]):not([type=hidden]),textarea,select,[role=combobox],[role=textbox],[contenteditable=true],[contenteditable=""]'
  const TABLE_SELECTOR = 'table,[role=table],[role=grid],[role=treegrid]'

  const round = (n) => Math.round(n * 100) / 100
  const style = (el) => getComputedStyle(el)

  function alpha(color) {
    if (!color || color === 'transparent') return 0
    const m = color.match(/rgba?\(([^)]+)\)/) || color.match(/color\([^)]*\)/)
    if (!m) return 1
    if (m[0].startsWith('color(')) {
      const slash = m[0].split('/')
      return slash.length > 1 ? Number.parseFloat(slash[1]) : 1
    }
    const parts = m[1].split(/[\s,/]+/).filter(Boolean)
    return parts.length >= 4 ? Number.parseFloat(parts[3]) : 1
  }

  function hasShadow(value) {
    if (!value || value === 'none') return false
    return value.split(/,(?![^(]*\))/).some((shadow) => {
      const color = (shadow.match(/(rgba?|color|oklch|oklab|lab|lch|hsla?)\([^)]*\)/) || [])[0]
      if (color && alpha(color) <= 0.02) return false
      const lengths = (shadow.replace(/\([^)]*\)/g, '').match(/-?[\d.]+px/g) || []).map(
        Number.parseFloat
      )
      return lengths.some((n) => n !== 0)
    })
  }

  /** The element paints a shape of its own: a fill, a border, or a shadow. */
  function surface(el) {
    const s = style(el)
    if (alpha(s.backgroundColor) > 0.02 || (s.backgroundImage && s.backgroundImage !== 'none'))
      return 'fill'
    const sides = ['Top', 'Right', 'Bottom', 'Left'].filter(
      (side) =>
        Number.parseFloat(s[`border${side}Width`]) > 0 &&
        s[`border${side}Style`] !== 'none' &&
        alpha(s[`border${side}Color`]) > 0.02
    )
    if (sides.length >= 3 || (sides.includes('Left') && sides.length >= 2)) return 'border'
    if (hasShadow(s.boxShadow)) return 'shadow'
    if (
      s.outlineStyle !== 'none' &&
      Number.parseFloat(s.outlineWidth) > 0 &&
      alpha(s.outlineColor) > 0.02 &&
      !el.matches(':focus')
    )
      return 'outline'
    return null
  }

  function visible(el) {
    if (!(el instanceof Element)) return false
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    const s = style(el)
    if (s.visibility === 'hidden' || s.display === 'contents') return false
    if (Number.parseFloat(s.opacity) < 0.05) return false
    if (s.clip === 'rect(0px, 0px, 0px, 0px)' || s.clipPath === 'inset(50%)') return false
    for (let a = el; a; a = a.parentElement) {
      const as = style(a)
      if (Number.parseFloat(as.opacity) < 0.05 || as.visibility === 'hidden') return false
    }
    return true
  }

  /** The element is drawn at a scale (the workflow canvas zoom): its px deltas are not layout px. */
  function scaled(el) {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const t = style(a).transform
      if (t && t !== 'none') {
        const m = t.match(/matrix\(([^)]+)\)/)
        if (!m) return true
        const [sx] = m[1].split(',').map(Number.parseFloat)
        if (Math.abs(sx - 1) > 0.01) return true
      }
    }
    return false
  }

  function textRect(node) {
    const text = node.nodeValue || ''
    const start = text.search(/\S/)
    if (start < 0) return null
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, Math.min(text.length, start + 1))
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
    return rects[0] || null
  }

  /**
   * The first thing the eye lands on inside `root`, in reading order: a glyph, an icon, an image,
   * a checkbox or an avatar. Returns its left and what it was.
   */
  function firstMark(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE)
          return /\S/.test(node.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        const el = node
        if (!visible(el) && el.tagName !== 'svg') return NodeFilter.FILTER_REJECT
        if (
          el.matches(
            'svg,img,canvas,video,input,textarea,[role=checkbox],[role=radio],[role=switch],[data-slot=avatar],[data-slot=icon]'
          )
        )
          return NodeFilter.FILTER_ACCEPT
        return NodeFilter.FILTER_SKIP
      },
    })
    let best = null
    let count = 0
    for (let node = walker.nextNode(); node && count < 400; node = walker.nextNode(), count++) {
      let rect
      let mark
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement
        if (!parent || !visible(parent)) continue
        rect = textRect(node)
        mark = 'glyph'
        // An initial in a tile (an avatar, a key cap): the tile's edge is what the eye reads.
        for (let a = parent, i = 0; a && a !== root && i < 3; a = a.parentElement, i++) {
          const ar = a.getBoundingClientRect()
          if (ar.width <= 40 && ar.height <= 40 && surface(a)) {
            rect = ar
            mark = 'tile'
            break
          }
        }
      } else {
        rect = node.getBoundingClientRect()
        if (rect.width < 2 || rect.height < 2) continue
        // A text field's text starts inside its padding, where its placeholder or value sits.
        if (node.matches('textarea,input:not([type=checkbox]):not([type=radio])')) {
          const fs = style(node)
          const inset = Number.parseFloat(fs.borderLeftWidth) + Number.parseFloat(fs.paddingLeft)
          rect = {
            left: rect.left + inset,
            top: rect.top,
            bottom: rect.top + Math.min(rect.height, 24),
          }
          mark = 'field-text'
        } else
          mark =
            node.tagName.toLowerCase() === 'svg'
              ? 'icon'
              : node.matches('img,[data-slot=avatar]')
                ? 'image'
                : 'control'
        if (node.tagName.toLowerCase() === 'svg' && !visible(node.parentElement)) continue
      }
      if (!rect) continue
      // Reading order: the first mark on the first line, then the leftmost on that line.
      if (!best) best = { left: rect.left, top: rect.top, bottom: rect.bottom, mark, node }
      else if (rect.top < best.bottom - 2 && rect.left < best.left - 0.5)
        best = { left: rect.left, top: rect.top, bottom: rect.bottom, mark, node }
      else if (rect.top >= best.bottom - 2) break
    }
    return best
  }

  function describe(el) {
    const parts = []
    for (
      let a = el, depth = 0;
      a && a !== document.body && depth < 5;
      a = a.parentElement, depth++
    ) {
      let part = a.tagName.toLowerCase()
      const slot = a.getAttribute('data-slot') || a.getAttribute('data-testid')
      const role = a.getAttribute('role')
      if (slot) part += `[${a.hasAttribute('data-slot') ? 'data-slot' : 'data-testid'}=${slot}]`
      if (role) part += `[role=${role}]`
      const cls = (typeof a.className === 'string' ? a.className : '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 6)
        .join('.')
      if (cls) part += `.${cls}`
      parts.unshift(part)
    }
    return parts.join(' > ')
  }

  function snippet(el) {
    return (el.innerText || el.textContent || el.getAttribute('aria-label') || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
  }

  /** The nearest component marker around `el`: data-slot, data-testid or an aria-label'd landmark. */
  function component(el) {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const slot = a.getAttribute('data-slot') || a.getAttribute('data-testid')
      if (slot) return slot
    }
    return null
  }

  function interactive(el) {
    const role = el.getAttribute('role')
    return el.matches('a[href],button,summary,label') || (role != null && ROW_ROLES.has(role))
  }

  function centered(heading, parent) {
    const hs = style(heading)
    if (hs.textAlign === 'center') return true
    for (let a = heading.parentElement, i = 0; a && i < 4; a = a.parentElement, i++) {
      const s = style(a)
      if (s.textAlign === 'center') return true
      if (
        s.display.includes('flex') &&
        s.flexDirection.startsWith('column') &&
        s.alignItems === 'center'
      )
        return true
      if (
        s.display.includes('flex') &&
        !s.flexDirection.startsWith('column') &&
        s.justifyContent === 'center'
      )
        return true
      if (
        s.display.includes('grid') &&
        (s.justifyItems === 'center' || s.placeItems?.includes('center'))
      )
        return true
      if (a === parent) break
    }
    return false
  }

  /** Classifies `block`, descending through plain wrappers to what the eye reads as the content. */
  function classify(block, section) {
    let el = block
    const sectionWidth = section.getBoundingClientRect().width
    for (let depth = 0; depth < 12 && el; depth++) {
      const r = el.getBoundingClientRect()
      const shape = surface(el)
      const field = el.matches(FIELD_SELECTOR)
        ? el
        : shape
          ? el.querySelector(FIELD_SELECTOR)
          : null
      // A box holding a field that fills its width (a composer, a code editor) is that field's shape.
      const fills =
        field &&
        field !== el &&
        visible(field) &&
        (r.height <= 56 || field.getBoundingClientRect().width >= r.width * 0.6)
      if (el.matches(FIELD_SELECTOR) || (shape && fills)) {
        return { kind: 'input', target: el, measure: 'shape', left: r.left, shape }
      }
      // A segmented control or a dropdown field is a control's shape, read by its edge.
      if (shape && r.height <= 48 && el.matches('[role=radiogroup],[role=tablist],[role=group]')) {
        return { kind: 'segmented', target: el, measure: 'shape', left: r.left, shape }
      }
      if (shape && r.height <= 48 && el.matches('[aria-haspopup],[aria-expanded]')) {
        return { kind: 'input', target: el, measure: 'shape', left: r.left, shape }
      }
      const isInteractive = interactive(el)
      const narrow = r.width < sectionWidth * 0.6
      if (shape && isInteractive && narrow && r.height <= 48) {
        return { kind: 'filled-button', target: el, measure: 'shape', left: r.left, shape }
      }
      if (
        shape &&
        !isInteractive &&
        r.height <= 28 &&
        r.width < 240 &&
        (el.innerText || '').trim().length <= 40 &&
        el.children.length <= 3
      ) {
        return { kind: 'badge', target: el, measure: 'shape', left: r.left, shape }
      }
      if (shape) {
        const mark = firstMark(el)
        return (
          mark && {
            kind: 'surface',
            target: el,
            measure: mark.mark,
            left: mark.left,
            shape,
            mark: mark.node,
          }
        )
      }
      if (isInteractive) {
        const mark = firstMark(el)
        const kind = narrow ? 'borderless-button' : 'hover-row'
        return mark && { kind, target: el, measure: mark.mark, left: mark.left, mark: mark.node }
      }
      if (el.matches('svg,img'))
        return { kind: 'lone-icon', target: el, measure: 'icon', left: r.left }
      const kids = [...el.children].filter(visible)
      if (kids.length === 0) {
        const mark = firstMark(el)
        return (
          mark && { kind: 'text', target: el, measure: mark.mark, left: mark.left, mark: mark.node }
        )
      }
      // A block with its own text beside its children is read as text.
      const ownText = [...el.childNodes].some(
        (n) => n.nodeType === Node.TEXT_NODE && /\S/.test(n.nodeValue || '')
      )
      if (ownText) {
        const mark = firstMark(el)
        return (
          mark && { kind: 'text', target: el, measure: mark.mark, left: mark.left, mark: mark.node }
        )
      }
      // The first child in reading order: topmost, then leftmost.
      kids.sort((a, b) => {
        const ra = a.getBoundingClientRect()
        const rb = b.getBoundingClientRect()
        return Math.abs(ra.top - rb.top) > 2 ? ra.top - rb.top : ra.left - rb.left
      })
      el = kids[0]
    }
    return null
  }

  /** The content sits in a nested list, a tree, or a deeper aria-level: indented on purpose. */
  function nested(target, section) {
    let lists = 0
    for (let a = target; a && a !== section; a = a.parentElement) {
      if (
        a.matches('ul ul,ol ol,ul ol,ol ul,[role=group] [role=treeitem],[role=tree] [role=group]')
      )
        return true
      if (a.matches('ul,ol,[role=list]')) lists++
      const level = Number(a.getAttribute('aria-level'))
      if (level > 1) return true
    }
    return lists > 1
  }

  const findings = []
  const compared = []
  const excluded = {}
  const excludedExamples = []
  const exclude = (reason, heading) => {
    excluded[reason] = (excluded[reason] || 0) + 1
    if (reason !== 'label-wraps-control')
      excludedExamples.push([reason, snippet(heading).slice(0, 40), heading.tagName.toLowerCase()])
  }
  const seenContent = new Set()
  const headings = [...document.querySelectorAll(HEADING_SELECTOR)]
    .filter(visible)
    .slice(0, MAX_HEADINGS)

  for (const heading of headings) {
    if (
      heading.tagName === 'LABEL' &&
      heading.querySelector(FIELD_SELECTOR + ',input,button,[role=checkbox],[role=switch]')
    ) {
      exclude('label-wraps-control', heading)
      continue
    }
    if (heading.closest(TABLE_SELECTOR)) {
      exclude('heading-in-table', heading)
      continue
    }
    if (scaled(heading)) {
      exclude('scaled-canvas', heading)
      continue
    }
    const headMark = firstMark(heading)
    if (!headMark) continue
    const hr = heading.getBoundingClientRect()
    if (['right', 'end'].includes(style(heading).textAlign)) {
      exclude('heading-right-aligned', heading)
      continue
    }

    // The section: the nearest ancestor that reaches below the heading's row.
    let row = heading
    let section = heading.parentElement
    while (section && section !== document.documentElement) {
      const sr = section.getBoundingClientRect()
      const rr = row.getBoundingClientRect()
      if (sr.bottom > rr.bottom + 4) break
      row = section
      section = section.parentElement
    }
    if (!section || section === document.documentElement) continue
    const rowBottom = row.getBoundingClientRect().bottom
    // A label beside its control (a switch row) is not a heading over the rows below it.
    if (
      heading.tagName === 'LABEL' &&
      [...row.querySelectorAll(FIELD_SELECTOR + ',button,[role=switch],[role=checkbox]')].some(
        (el) => !heading.contains(el) && visible(el)
      )
    ) {
      exclude('label-beside-control', heading)
      continue
    }
    if (centered(heading, section)) {
      exclude('centered', heading)
      continue
    }

    // Something stands left of the heading in its row (a back button, an icon tile): the heading
    // does not own the row's left line.
    const leadControl = [...row.querySelectorAll('button,a[href],svg,img,[data-slot=avatar]')].some(
      (el) => {
        if (heading.contains(el) || !visible(el)) return false
        const r = el.getBoundingClientRect()
        return r.right <= headMark.left + 1 && r.bottom > hr.top && r.top < hr.bottom
      }
    )

    let best = null
    let scanned = 0
    const walker = document.createTreeWalker(section, NodeFilter.SHOW_ELEMENT)
    for (let el = walker.nextNode(); el && scanned < MAX_SCAN; el = walker.nextNode(), scanned++) {
      if (row.contains(el) || el.contains(row)) continue
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4) continue
      if (r.top < rowBottom - 1 || r.top > rowBottom + BAND) continue
      // Under the heading: its box overlaps the heading's column.
      if (r.right < hr.left + 4 || r.left > hr.right) continue
      // Document order visits an ancestor first, so a tie at the same top keeps the outer block.
      if (best && r.top >= best.rect.top - 1) continue
      if (!visible(el)) continue
      best = { el, rect: r }
    }
    if (!best) {
      exclude('nothing-below', heading)
      continue
    }
    // The outermost block at that top that is still inside the section and below the row.
    let block = best.el
    while (
      block.parentElement &&
      block.parentElement !== section &&
      !block.parentElement.contains(row)
    ) {
      const pr = block.parentElement.getBoundingClientRect()
      if (Math.abs(pr.top - best.rect.top) > 1) break
      block = block.parentElement
    }
    if (
      block.closest(TABLE_SELECTOR) ||
      block.querySelector(':scope > table, :scope > [role=grid], :scope > [role=table]')
    ) {
      exclude('table', heading)
      continue
    }
    if (scaled(block)) {
      exclude('scaled-canvas', heading)
      continue
    }
    const content = classify(block, section)
    if (!content) {
      exclude('unclassified', heading)
      continue
    }
    if (seenContent.has(content.target)) {
      exclude('duplicate-content', heading)
      continue
    }
    seenContent.add(content.target)
    const markElement =
      content.mark && content.mark.nodeType === Node.TEXT_NODE
        ? content.mark.parentElement
        : content.mark
    // A table framed by a card: its first glyph is a cell's, set by the table's own padding.
    if (content.target.closest(TABLE_SELECTOR) || markElement?.closest(TABLE_SELECTOR)) {
      exclude('table', heading)
      continue
    }
    const delta = round(content.left - headMark.left)
    const abs = Math.abs(delta)
    compared.push([
      content.kind,
      delta,
      snippet(heading).slice(0, 32),
      snippet(content.target).slice(0, 32),
    ])
    if (abs < MIN || abs > LARGE) continue
    const cr = content.target.getBoundingClientRect()
    // Centered content under a left heading (an empty state, a spinner): not a shared edge.
    const parentRect = content.target.parentElement?.getBoundingClientRect()
    if (
      parentRect &&
      cr.width < parentRect.width - 8 &&
      Math.abs(cr.left + cr.width / 2 - (parentRect.left + parentRect.width / 2)) < 1.5 &&
      Math.abs(cr.left - parentRect.left) > 8
    ) {
      exclude('content-centered', heading)
      continue
    }
    if (delta > 0 && nested(content.target, section)) {
      exclude('nested-list', heading)
      continue
    }
    // Prose indents its lists and quotes on purpose (chat and file markdown).
    if (delta > 0 && content.kind === 'text' && content.target.closest('li,blockquote,dd')) {
      exclude('prose-indent', heading)
      continue
    }
    const cs = style(content.target)
    findings.push({
      outsideWindow: abs > MAX,
      kind: content.kind,
      measure: content.measure,
      delta,
      headingLeft: round(headMark.left),
      headingMeasure: headMark.mark,
      contentLeft: round(content.left),
      contentBoxLeft: round(cr.left),
      contentPaddingLeft: cs.paddingLeft,
      contentMarginLeft: cs.marginLeft,
      shape: content.shape || null,
      leadControl,
      heading: {
        tag: heading.tagName.toLowerCase(),
        text: snippet(heading),
        path: describe(heading),
        component: component(heading),
      },
      content: {
        tag: content.target.tagName.toLowerCase(),
        text: snippet(content.target),
        path: describe(content.target),
        component: component(content.target),
      },
      gap: round(cr.top - rowBottom),
    })
  }

  // Icon + label buttons: the icon side's padding should be 2px less than the label side's.
  const buttons = []
  const seenButtons = new Set()
  for (const el of document.querySelectorAll(
    'button,a[href],[role=button],[role=tab],[role=menuitem],[role=option]'
  )) {
    if (!visible(el) || scaled(el)) continue
    // Menu and list rows line their icons up with the rows around them, not with a padding rule.
    if (el.matches('[role=menuitem],[role=option],[role=menuitemcheckbox],[role=menuitemradio]'))
      continue
    const r = el.getBoundingClientRect()
    if (r.width > 320 || r.height > 48) continue
    const mark = firstMark(el)
    if (!mark) continue
    const texts = []
    const icons = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (/\S/.test(n.nodeValue || '') && n.parentElement && visible(n.parentElement)) {
          const range = document.createRange()
          range.selectNodeContents(n)
          const rr = range.getBoundingClientRect()
          if (rr.width > 0) texts.push(rr)
        }
      } else if (n.tagName.toLowerCase() === 'svg') {
        const sr = n.getBoundingClientRect()
        if (sr.width >= 8 && sr.width <= 24 && visible(n.parentElement)) icons.push(sr)
      }
    }
    if (!texts.length || !icons.length) continue
    const textLeft = Math.min(...texts.map((t) => t.left))
    const textRight = Math.max(...texts.map((t) => t.right))
    const leading = icons.filter((i) => i.right <= textLeft + 1)
    const trailing = icons.filter((i) => i.left >= textRight - 1)
    if (!leading.length && !trailing.length) continue
    const s = style(el)
    const bl = Number.parseFloat(s.borderLeftWidth) || 0
    const br = Number.parseFloat(s.borderRightWidth) || 0
    const leftGap = round(
      (leading.length ? Math.min(...leading.map((i) => i.left)) : textLeft) - r.left - bl
    )
    const rightGap = round(
      r.right - br - (trailing.length ? Math.max(...trailing.map((i) => i.right)) : textRight)
    )
    // Only a button that hugs its content: wider ones (stretched, justified) say nothing of padding.
    const padL = Number.parseFloat(s.paddingLeft)
    const padR = Number.parseFloat(s.paddingRight)
    if (Math.abs(leftGap - padL) > 1.5 || Math.abs(rightGap - padR) > 1.5) continue
    const side =
      leading.length && !trailing.length
        ? 'leading'
        : trailing.length && !leading.length
          ? 'trailing'
          : 'both'
    if (side === 'both') continue
    const iconPad = side === 'leading' ? padL : padR
    const textPad = side === 'leading' ? padR : padL
    // An unpadded text link or button has no padding to balance.
    if (iconPad === 0 && textPad === 0) continue
    const diff = round(textPad - iconPad)
    if (Math.abs(diff - 2) < 0.5) continue
    const key = `${side}|${padL}|${padR}|${typeof el.className === 'string' ? el.className : ''}`
    if (seenButtons.has(key)) continue
    seenButtons.add(key)
    buttons.push({
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      side,
      iconPad,
      textPad,
      diff,
      surface: surface(el),
      text: snippet(el),
      path: describe(el),
      component: component(el),
      className: typeof el.className === 'string' ? el.className.slice(0, 400) : '',
    })
  }

  return {
    findings,
    excluded,
    buttons,
    headings: headings.length,
    compared,
    excludedExamples,
  }
})()
