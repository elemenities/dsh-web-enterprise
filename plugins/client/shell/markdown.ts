/**
 * Safe Markdown subset renderer for the Stillroom shell.
 *
 * Supports paragraphs, unordered and ordered lists, fenced code blocks,
 * inline code, **bold**, *italic* and _italic_. Builds DOM nodes only:
 * text goes through text nodes, never markup, so no HTML injection is
 * possible. Link parsing is intentionally absent.
 */

const FENCE = /^ {0,3}```/
const BULLET = /^ {0,3}[-*]\s+/
const ORDERED = /^ {0,3}\d{1,9}[.)]\s+/
// A single pass, no recursive nesting or interpretation of HTML/URLs.
function appendInline(target: Element, text: string): void {
  let last = 0
  for (const match of text.matchAll(/`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w)/g)) {
    target.append(text.slice(last, match.index))
    const token = match[0]
    const bold = token.startsWith('**')
    const node = document.createElement(bold ? 'strong' : token.startsWith('`') ? 'code' : 'em')
    node.textContent = bold ? token.slice(2, -2) : token.slice(1, -1)
    target.append(node)
    last = match.index + token.length
  }
  target.append(text.slice(last))
}

export function markdown(text: string): DocumentFragment {
  const out = document.createDocumentFragment()
  const lines = text.split('\n')
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (line.trim() === '') {
      i += 1
      continue
    }
    if (FENCE.test(line)) {
      i += 1
      const body: string[] = []
      while (i < lines.length && !(FENCE.test(lines[i] ?? ''))) {
        body.push(lines[i] ?? '')
        i += 1
      }
      if (i < lines.length) i += 1
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      code.appendChild(document.createTextNode(body.join('\n')))
      pre.appendChild(code)
      out.appendChild(pre)
      continue
    }
    const ordered = ORDERED.test(line)
    if (BULLET.test(line) || ordered) {
      const list = document.createElement(ordered ? 'ol' : 'ul')
      while (i < lines.length) {
        const current = lines[i] ?? ''
        const match = ordered ? ORDERED.exec(current) : BULLET.exec(current)
        const marker = match?.[0]
        if (marker === undefined) break
        const item = document.createElement('li')
        appendInline(item, current.slice(marker.length))
        list.appendChild(item)
        i += 1
      }
      out.appendChild(list)
      continue
    }
    const paragraph: string[] = [line]
    i += 1
    while (i < lines.length) {
      const next = lines[i] ?? ''
      if (next.trim() === '' || FENCE.test(next) || BULLET.test(next) || ORDERED.test(next)) break
      paragraph.push(next)
      i += 1
    }
    const p = document.createElement('p')
    appendInline(p, paragraph.join('\n'))
    out.appendChild(p)
  }
  return out
}