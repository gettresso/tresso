import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { compileStyle, parse } from 'vue/compiler-sfc'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import source from '@/components/ToggleSwitch.vue?raw'

/** The switch's own style block, compiled the way the build does, without comments. */
function css(): string {
  const { descriptor } = parse(source)
  return descriptor.styles
    .map((style) => compileStyle({ source: style.content, filename: 'ToggleSwitch.vue', id: 'data-v-test', scoped: style.scoped }).code)
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

/** The declarations of the rules whose selector is exactly `selector` (scoped on its last part). */
function rule(selector: string, within = css()): string {
  const bodies = [...within.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((found) => found[1]!.split(',').some((head) => head.trim() === selector)).map((found) => found[2]!)
  if (bodies.length === 0) {
    throw new Error(`no rule for ${selector}`)
  }
  return bodies.join('\n')
}

/** The body of the first `@media` block whose condition contains `condition`. */
function media(condition: string): string {
  const text = css()
  const start = text.indexOf(`@media ${condition}`)
  if (start < 0) {
    throw new Error(`no @media ${condition}`)
  }
  let depth = 0
  for (let at = text.indexOf('{', start); at < text.length; at += 1) {
    depth += text[at] === '{' ? 1 : text[at] === '}' ? -1 : 0
    if (depth === 0) {
      return text.slice(text.indexOf('{', start) + 1, at)
    }
  }
  throw new Error(`unclosed @media ${condition}`)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ToggleSwitch', () => {
  it('is a real button with role switch whose aria-checked follows the value', async () => {
    const view = mount(ToggleSwitch, { props: { modelValue: false, label: 'Desktop notifications' } })
    const button = view.get('button')
    expect(button.attributes('type')).toBe('button')
    expect(button.attributes('role')).toBe('switch')
    expect(button.attributes('aria-checked')).toBe('false')
    expect(button.attributes('disabled')).toBeUndefined()
    expect(button.attributes('aria-disabled')).toBeUndefined()
    expect(button.get('.knob').attributes('aria-hidden')).toBe('true')

    await view.setProps({ modelValue: true })
    expect(button.attributes('aria-checked')).toBe('true')
  })

  it('works with v-model both ways: the parent value sets it and a click sets the parent value', async () => {
    const Host = defineComponent({
      components: { ToggleSwitch },
      setup() {
        return { on: ref(false) }
      },
      template: '<ToggleSwitch v-model="on" label="Sound" /><output>{{ on }}</output>',
    })
    const view = mount(Host)
    const button = view.get('button')

    await button.trigger('click')
    expect(view.get('output').text()).toBe('true')
    expect(button.attributes('aria-checked')).toBe('true')

    await button.trigger('click')
    expect(view.get('output').text()).toBe('false')
    expect(button.attributes('aria-checked')).toBe('false')

    ;(view.vm as unknown as { on: boolean }).on = true
    await view.vm.$nextTick()
    expect(button.attributes('aria-checked')).toBe('true')
  })

  it('emits the opposite value once per click', async () => {
    const view = mount(ToggleSwitch, { props: { modelValue: true, label: 'Sound' } })
    await view.get('button').trigger('click')
    expect(view.emitted('update:modelValue')).toEqual([[false]])
  })

  it('leaves Space and Enter to the native button, so a key press toggles once and never twice', async () => {
    const view = mount(ToggleSwitch, { props: { modelValue: false, label: 'Sound' } })
    const button = view.get('button')
    // A browser turns Space (on keyup) and Enter (on keydown) on a button into one click; the switch adds no key handler
    // of its own on top of that click.
    for (const key of [' ', 'Enter']) {
      await button.trigger('keydown', { key })
      await button.trigger('keyup', { key })
    }
    expect(view.emitted('update:modelValue')).toBeUndefined()
    await button.trigger('click')
    expect(view.emitted('update:modelValue')).toEqual([[true]])
  })

  it('does not toggle when disabled, and reads as a disabled button', async () => {
    const view = mount(ToggleSwitch, { props: { modelValue: false, label: 'Sound', disabled: true } })
    const button = view.get('button')
    expect(button.attributes('disabled')).toBeDefined()
    expect((button.element as HTMLButtonElement).disabled).toBe(true)
    // Disabled already says it; aria-disabled would only repeat it.
    expect(button.attributes('aria-disabled')).toBeUndefined()

    button.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await view.vm.$nextTick()
    expect(view.emitted('update:modelValue')).toBeUndefined()
    expect(rule('.toggle-switch[data-v-test]:disabled')).toMatch(/opacity:\s*0\.4;/)
  })

  it('stays focusable but refuses the change when locked, through aria-disabled', async () => {
    const view = mount(ToggleSwitch, { props: { modelValue: true, labelledby: 'scope-title', locked: true }, attachTo: document.body })
    const button = view.get('button')
    expect(button.attributes('aria-disabled')).toBe('true')
    expect(button.attributes('disabled')).toBeUndefined()

    ;(button.element as HTMLButtonElement).focus()
    expect(document.activeElement).toBe(button.element)

    await button.trigger('click')
    expect(view.emitted('update:modelValue')).toBeUndefined()
    expect(button.attributes('aria-checked')).toBe('true')
    // It looks unavailable too, dimmed as a disabled switch, so it does not look as if it would move.
    expect(rule(".toggle-switch[aria-disabled='true'][data-v-test]")).toMatch(/opacity:\s*0\.4;/)
    expect(rule(".toggle-switch[aria-disabled='true'][data-v-test]")).toBe(rule('.toggle-switch[data-v-test]:disabled'))

    await view.setProps({ locked: false })
    expect(button.attributes('aria-disabled')).toBeUndefined()
    await button.trigger('click')
    expect(view.emitted('update:modelValue')).toEqual([[false]])
    view.unmount()
  })

  it('takes its name from label as aria-label', () => {
    const view = mount(ToggleSwitch, { props: { modelValue: false, label: 'Make a daily brief' } })
    const button = view.get('button')
    expect(button.attributes('aria-label')).toBe('Make a daily brief')
    expect(button.attributes('aria-labelledby')).toBeUndefined()
  })

  it('takes its name from the visible row text through labelledby, and its help through describedby', () => {
    const view = mount(ToggleSwitch, { props: { modelValue: false, labelledby: 'brief-title', describedby: 'brief-help' } })
    const button = view.get('button')
    expect(button.attributes('aria-labelledby')).toBe('brief-title')
    expect(button.attributes('aria-label')).toBeUndefined()
    expect(button.attributes('aria-describedby')).toBe('brief-help')
  })

  it('passes other attributes such as an id and aria-invalid to the button', () => {
    const view = mount(ToggleSwitch, { props: { modelValue: false, label: 'Guests' }, attrs: { id: 'guests', 'aria-invalid': 'true' } })
    const button = view.get('button')
    expect(button.attributes('id')).toBe('guests')
    expect(button.attributes('aria-invalid')).toBe('true')
  })

  it('warns when it has no name, and fails the types without one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // @ts-expect-error A switch needs `label` or `labelledby`.
    const view = mount(ToggleSwitch, { props: { modelValue: false } })
    expect(warn).toHaveBeenCalledWith('ToggleSwitch needs a name: pass `label` or `labelledby`.')

    warn.mockClear()
    await view.setProps({ label: 'Sound' })
    expect(warn).not.toHaveBeenCalled()

    // An empty name passes the types but names nothing.
    mount(ToggleSwitch, { props: { modelValue: false, label: '' } }).unmount()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('is drawn 40 by 24 with a 20 knob 2 from the edge, and its target reaches 44 by 44', () => {
    const track = rule('.toggle-switch[data-v-test]')
    expect(track).toMatch(/width:\s*40px/)
    expect(track).toMatch(/height:\s*24px/)
    expect(track).toMatch(/padding:\s*2px/)
    expect(track).toMatch(/border-radius:\s*999px/)
    expect(track).toMatch(/box-sizing:\s*border-box/)
    expect(track).toMatch(/position:\s*relative/)
    expect(track).not.toMatch(/overflow/)
    expect(track).not.toMatch(/outline/)

    const hit = rule('.toggle-switch[data-v-test]::before')
    expect(hit).toMatch(/position:\s*absolute/)
    expect(hit).toMatch(/inset:\s*-10px -2px/)

    const knob = rule('.knob[data-v-test]')
    expect(knob).toMatch(/width:\s*20px/)
    expect(knob).toMatch(/height:\s*20px/)
    expect(knob).toMatch(/border-radius:\s*999px/)
    expect(knob).toMatch(/box-shadow:\s*var\(--switch-knob-shadow\)/)
  })

  it('colours on and off from the tokens, with a white knob when off in light and an ink knob when off in dark', () => {
    expect(rule('.toggle-switch[data-v-test]')).toMatch(/background:\s*var\(--line-strong\)/)
    expect(rule(".toggle-switch[aria-checked='true'][data-v-test]")).toMatch(/background:\s*var\(--ink\)/)
    expect(rule('.knob[data-v-test]')).toMatch(/background:\s*#ffffff/)
    const on = rule(".toggle-switch[aria-checked='true'] .knob[data-v-test]")
    expect(on).toMatch(/background:\s*var\(--paper\)/)
    expect(on).toMatch(/transform:\s*translateX\(16px\)/)
    expect(rule('.knob[data-v-test]', media('(prefers-color-scheme: dark)'))).toMatch(/background:\s*var\(--ink\)/)
  })

  it('uses no colour outside the tokens but the white knob the board draws', () => {
    const literals = [...css().matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|color-mix)\(/gi)].map((found) => found[0].toLowerCase())
    expect(literals).toEqual(['#ffffff'])
  })

  it('moves the knob briefly, and only fades when reduced motion is asked', () => {
    expect(rule('.knob[data-v-test]')).toMatch(/transition:[^;]*transform var\(--motion-fast\)/)
    const reduced = rule('.knob[data-v-test]', media('(prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/transition:\s*background-color var\(--motion-fast\) ease/)
    expect(reduced).not.toMatch(/transform/)
  })
})
