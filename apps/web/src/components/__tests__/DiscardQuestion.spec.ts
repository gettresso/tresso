import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h, nextTick, ref } from 'vue'
import DiscardQuestion from '../DiscardQuestion.vue'

describe('DiscardQuestion', () => {
  let wrapper: VueWrapper | null = null
  const extra: HTMLElement[] = []

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    extra.splice(0).forEach((element) => element.remove())
  })

  function add<K extends keyof HTMLElementTagNameMap>(tag: K, text: string): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag)
    element.textContent = text
    document.body.append(element)
    extra.push(element)
    return element
  }

  function open(props: { name?: string | null; title?: string | null } = {}): VueWrapper {
    wrapper = mount(DiscardQuestion, { props, attachTo: document.body })
    return wrapper
  }

  it('asks about the item by name, as an alert dialog labelled by its title, with "Keep editing" focused', () => {
    const view = open({ name: 'Work' })
    const dialog = view.get('[role="alertdialog"]')
    const title = document.getElementById(dialog.attributes('aria-labelledby')!)
    expect(title?.textContent?.trim()).toBe('Discard your changes to Work?')
    expect(document.getElementById(dialog.attributes('aria-describedby')!)?.textContent).toBe('They were not saved.')
    const buttons = view.findAll('button')
    expect(buttons.map((button) => button.text())).toEqual(['Discard changes', 'Keep editing'])
    expect(buttons[0]!.classes()).toContain('button-danger')
    expect(buttons[1]!.classes()).toContain('button-quiet')
    expect(document.activeElement).toBe(buttons[1]!.element)
  })

  it('shows a typed name as text, in its own direction', () => {
    const view = open({ name: '<b>عمل</b>' })
    const name = view.get('strong span')
    expect(name.attributes('dir')).toBe('auto')
    expect(name.text()).toBe('<b>عمل</b>')
    expect(view.find('b').exists()).toBe(false)
  })

  it('says "Discard your changes?" without a name', () => {
    expect(open().get('strong').text()).toBe('Discard your changes?')
  })

  it('takes a whole title of the page', () => {
    expect(open({ name: 'Work', title: 'Discard this new signature?' }).get('strong').text()).toBe('Discard this new signature?')
  })

  it('answers "Discard changes" and "Keep editing"', async () => {
    const view = open({ name: 'Work' })
    await view.get('.button-danger').trigger('click')
    await view.get('.button-quiet').trigger('click')
    expect(view.emitted()).toMatchObject({ discard: [[]], keep: [[]] })
  })

  it('takes Escape as "Keep editing", and nothing around it sees the key', async () => {
    const outside: string[] = []
    document.body.addEventListener('keydown', () => outside.push('keydown'), { once: true })
    const view = open()
    await view.get('.button-danger').trigger('keydown', { key: 'Escape' })
    expect(view.emitted('keep')).toHaveLength(1)
    expect(view.emitted('discard')).toBeUndefined()
    expect(outside).toEqual([])
  })

  it('gives the focus back to what had it before it opened', async () => {
    const opener = add('button', 'Other item')
    opener.focus()
    const view = open({ name: 'Work' })
    expect(document.activeElement).not.toBe(opener)
    await view.get('.button-quiet').trigger('click')
    expect(document.activeElement).toBe(opener)
  })

  it('gives the focus to what comes before it when nothing had the focus (a click in Safari)', async () => {
    const save = add('button', 'Save')
    add('button', 'Hidden').hidden = true
    ;(document.activeElement as HTMLElement | null)?.blur()
    const view = open()
    // The last element before the question that can take the focus; a hidden one cannot.
    await view.get('.button-quiet').trigger('click')
    expect(document.activeElement).toBe(save)
  })

  it('passes over elements the user cannot reach when it gives the focus back', async () => {
    const save = add('button', 'Save')
    const gone = add('button', 'Display none')
    gone.style.display = 'none'
    const wrapperOfGone = add('div', '')
    wrapperOfGone.style.display = 'none'
    wrapperOfGone.append(document.createElement('input'))
    add('button', 'Invisible').style.visibility = 'hidden'
    add('button', 'Disabled').disabled = true
    const inert = add('div', '')
    inert.setAttribute('inert', '')
    inert.append(document.createElement('textarea'))
    ;(document.activeElement as HTMLElement | null)?.blur()
    const view = open()
    await view.get('.button-quiet').trigger('click')
    expect(document.activeElement).toBe(save)
  })

  it('does not give the focus back to an opener that is hidden by now', async () => {
    const save = add('button', 'Save')
    const opener = add('button', 'Other item')
    opener.focus()
    const view = open()
    opener.style.display = 'none'
    await view.get('.button-quiet').trigger('click')
    expect(document.activeElement).toBe(save)
  })

  it('gives the focus back when it closes another way while it has the focus', async () => {
    const opener = add('button', 'Other item')
    opener.focus()
    const shown = ref(true)
    wrapper = mount({ render: () => (shown.value ? h(DiscardQuestion) : null) }, { attachTo: document.body })
    expect(wrapper.element.contains(document.activeElement)).toBe(true)
    shown.value = false
    await nextTick()
    expect(document.activeElement).toBe(opener)
  })
})
