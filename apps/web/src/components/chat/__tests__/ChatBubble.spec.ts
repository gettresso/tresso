import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { parse } from 'vue/compiler-sfc'
import ChatBubble, { type BubbleView } from '../ChatBubble.vue'
import source from '../ChatBubble.vue?raw'

const FAILED: BubbleView = {
  key: 'r1',
  mine: true,
  text: 'See you at six',
  media: null,
  sender: null,
  meta: 'Not sent, click to retry',
  state: 'failed',
  error: 'refused',
  outgoingId: 'r1',
  label: 'You, 10:02, not sent',
  grouped: false,
}

/** The declarations of the rules of ChatBubble's style whose selector is exactly `selector`, comments left out. */
function rule(selector: string): string {
  const css = parse(source)
    .descriptor.styles.map((style) => style.content)
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((found) => found[1]!.split(',').some((head) => head.trim() === selector))
    .map((found) => found[2]!)
    .join('\n')
}

describe('ChatBubble', () => {
  it('dims the meta of a failed reply while the chat is busy, as Try again, and keeps the reason under it', async () => {
    const bubble = mount(ChatBubble, { props: { bubble: FAILED, busy: false } })
    expect(bubble.get('button.meta').attributes('disabled')).toBeUndefined()
    await bubble.get('button.meta').trigger('click')
    expect(bubble.emitted('retry')).toHaveLength(1)

    // A retry or a delete runs: "click to retry" cannot retry now, and does not look as if it could.
    await bubble.setProps({ busy: true })
    const meta = bubble.get('button.meta')
    expect(meta.attributes('disabled')).toBeDefined()
    expect(meta.text()).toBe('Not sent, click to retry')
    await meta.trigger('click')
    expect(bubble.emitted('retry')).toHaveLength(1)
    expect(rule('button.meta:disabled')).toMatch(/^\s*opacity: 0\.4;\s*cursor: default;\s*$/)
    // Try again and Delete under the bubble dim too (the global .button:disabled); the reason beside them does not.
    expect(bubble.findAll('.under button').map((button) => [button.text(), button.classes('button'), button.attributes('disabled')])).toEqual([
      ['Try again', true, ''],
      ['Delete', true, ''],
    ])
    expect(bubble.get('.why').text()).toBe('WhatsApp refused the message.')
    expect(rule('.why')).not.toMatch(/opacity/)
  })

  it('writes the meta at 12 px, the smallest size of meta text', () => {
    expect(rule('.meta')).toMatch(/font-size: 12px;/)
    expect(rule('.meta')).toMatch(/line-height: 16px;/)
  })
})
