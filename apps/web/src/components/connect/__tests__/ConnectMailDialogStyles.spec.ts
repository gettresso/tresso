// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

/**
 * The connect dialog's style block is not scoped: the step components (ConnectPicker, ConnectAppPassword,
 * ConnectManual, ConnectChecks, ConnectSuccess) draw with its shared `cf-` classes. That is only safe while every rule
 * in it starts at `.connect-dialog`, so nothing reaches outside the dialog. Keyframe steps are not selectors.
 */
const file = fileURLToPath(new URL('../ConnectMailDialog.vue', import.meta.url))

/** The selectors of every rule (inside @media too), split on their top-level commas; keyframe steps left out. */
function selectors(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const result: string[] = []
  // Walk the blocks, so the steps of a @keyframes block are known as such.
  const stack: string[] = []
  let head = ''
  for (const char of source) {
    if (char === '{') {
      const trimmed = head.trim()
      const inKeyframes = stack.some((outer) => /^@(-\w+-)?keyframes\b/.test(outer))
      if (!trimmed.startsWith('@') && !inKeyframes) {
        let depth = 0
        let start = 0
        for (let at = 0; at < trimmed.length; at += 1) {
          depth += trimmed[at] === '(' ? 1 : trimmed[at] === ')' ? -1 : 0
          if (trimmed[at] === ',' && depth === 0) {
            result.push(trimmed.slice(start, at).trim())
            start = at + 1
          }
        }
        result.push(trimmed.slice(start).trim())
      }
      stack.push(trimmed)
      head = ''
    } else if (char === '}') {
      stack.pop()
      head = ''
    } else if (char === ';') {
      head = ''
    } else {
      head += char
    }
  }
  return result
}

describe("the connect dialog's shared styles", () => {
  it('tell a selector inside the dialog from one outside it, and skip keyframe steps', () => {
    expect(selectors('.connect-dialog .a, .b { x: 1 } @keyframes k { to { y: 2 } } @media (max-width: 1px) { .c { z: 3 } }')).toEqual(['.connect-dialog .a', '.b', '.c'])
  })

  it('start every rule of the unscoped block at .connect-dialog', () => {
    const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file })
    const unscoped = descriptor.styles.filter((style) => !style.scoped)
    expect(unscoped).toHaveLength(1)
    const found = selectors(unscoped[0]!.content)
    expect(found.length).toBeGreaterThan(20)
    expect(found.filter((selector) => !/^\.connect-dialog(?=$|[\s.:[>+~])/.test(selector))).toEqual([])
  })
})
