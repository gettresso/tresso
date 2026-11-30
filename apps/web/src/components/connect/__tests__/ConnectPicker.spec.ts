import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ConnectPicker from '../ConnectPicker.vue'

function rows(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('ul[role="list"] > li > button.choice')
}

function row(wrapper: ReturnType<typeof mount>, name: string) {
  const found = rows(wrapper).find((candidate) => candidate.get('.choice-name').text() === name)
  if (!found) throw new Error(`No row "${name}"`)
  return found
}

describe('ConnectPicker', () => {
  it('shows every provider as one row each, in order, with its own mark and one note', () => {
    const wrapper = mount(ConnectPicker, { props: { address: 'kim@studio-noord.example', signInProviders: ['google', 'microsoft'] } })

    const heading = wrapper.get('h1#connect-title')
    expect(heading.text()).toBe('Choose your email provider')
    expect(heading.attributes('tabindex')).toBe('-1')
    expect(wrapper.get('.cf-lead').text()).toBe('We could not tell who handles mail for kim@studio-noord.example.')

    expect(rows(wrapper).map((candidate) => [candidate.get('.choice-name').text(), candidate.get('.choice-note').text()])).toEqual([
      ['Google', 'Gmail and Google Workspace'],
      ['Outlook', 'Outlook.com, Hotmail and Live'],
      ['Microsoft 365', 'Work or school account'],
      ['iCloud', 'iCloud, me.com and mac.com'],
      ['Yahoo', 'Yahoo Mail'],
      ['Exchange', "Your company's own mail server"],
      ['Set up manually', 'Any other mail server'],
    ])
    // The real marks, chosen from the provider: Google's, Microsoft's for both Microsoft rows, the mail icon otherwise.
    expect(rows(wrapper).map((candidate) => candidate.get('.provider-mark').classes().find((name) => ['google', 'microsoft', 'mail'].includes(name)))).toEqual([
      'google',
      'microsoft',
      'microsoft',
      'mail',
      'mail',
      'mail',
      'mail',
    ])
    // Every row is a real button with nothing disabled.
    for (const candidate of rows(wrapper)) {
      expect(candidate.attributes('type')).toBe('button')
      expect(candidate.attributes('disabled')).toBeUndefined()
      expect(candidate.attributes('aria-disabled')).toBeUndefined()
    }
    expect(wrapper.find('.cf-info').exists()).toBe(false)
  })

  it('says what to do when no address was given', () => {
    const wrapper = mount(ConnectPicker, { props: { address: null, signInProviders: ['google', 'microsoft'] } })
    expect(wrapper.get('.cf-lead').text()).toBe('Pick your provider below, or enter the server settings yourself.')
  })

  it('emits the provider a row stands for', async () => {
    const wrapper = mount(ConnectPicker, { props: { address: null, signInProviders: ['google', 'microsoft'] } })
    for (const [name, id] of [
      ['Google', 'google'],
      ['Outlook', 'outlook'],
      ['Microsoft 365', 'm365'],
      ['iCloud', 'icloud'],
      ['Yahoo', 'yahoo'],
      ['Exchange', 'exchange'],
      ['Set up manually', 'manual'],
    ] as const) {
      await row(wrapper, name).trigger('click')
      const picked = wrapper.emitted('pick')!
      expect(picked[picked.length - 1]).toEqual([id])
    }
    expect(wrapper.emitted('pick')).toHaveLength(7)
  })

  it('keeps the providers this server cannot sign in with, not offered, with one line why', async () => {
    const wrapper = mount(ConnectPicker, { props: { address: null, signInProviders: [] } })

    const off = rows(wrapper).filter((candidate) => candidate.attributes('aria-disabled') === 'true')
    expect(off.map((candidate) => candidate.get('.choice-name').text())).toEqual(['Google', 'Outlook', 'Microsoft 365'])
    const reason = wrapper.get('p.cf-info')
    expect(reason.text()).toBe('Sign-in with Google or Microsoft is not available right now. You can still connect with a password.')
    for (const candidate of off) {
      // Still focusable, so the reason can be read with it.
      expect(candidate.attributes('disabled')).toBeUndefined()
      expect(candidate.attributes('aria-describedby')).toBe(reason.attributes('id'))
      await candidate.trigger('click')
    }
    expect(wrapper.emitted('pick')).toBeUndefined()

    await row(wrapper, 'iCloud').trigger('click')
    expect(wrapper.emitted('pick')).toEqual([['icloud']])
  })

  it('names only Google when only signing in with Google is missing', () => {
    const wrapper = mount(ConnectPicker, { props: { address: null, signInProviders: ['microsoft'] } })
    expect(rows(wrapper).filter((candidate) => candidate.attributes('aria-disabled') === 'true').map((candidate) => candidate.get('.choice-name').text())).toEqual(['Google'])
    expect(wrapper.get('p.cf-info').text()).toBe('Sign-in with Google is not available right now. You can still connect with a password.')
  })

  it('names only Microsoft when only signing in with Microsoft is missing', () => {
    const wrapper = mount(ConnectPicker, { props: { address: null, signInProviders: ['google'] } })
    expect(rows(wrapper).filter((candidate) => candidate.attributes('aria-disabled') === 'true').map((candidate) => candidate.get('.choice-name').text())).toEqual(['Outlook', 'Microsoft 365'])
    expect(wrapper.get('p.cf-info').text()).toBe('Sign-in with Microsoft is not available right now. You can still connect with a password.')
  })

  it('adds the WhatsApp row last only when asked to', async () => {
    const off = mount(ConnectPicker, { props: { address: null, signInProviders: ['google', 'microsoft'] } })
    expect(rows(off)).toHaveLength(7)

    const on = mount(ConnectPicker, { props: { address: null, signInProviders: ['google', 'microsoft'], whatsapp: true } })
    const last = rows(on)[rows(on).length - 1]!
    expect(rows(on)).toHaveLength(8)
    expect(last.get('.choice-name').text()).toBe('WhatsApp')
    expect(last.get('.provider-mark').classes()).toContain('whatsapp')
    await last.trigger('click')
    expect(on.emitted('whatsapp')).toHaveLength(1)
    expect(on.emitted('pick')).toBeUndefined()
  })

  it('has one quiet way out and no Back of its own', async () => {
    const wrapper = mount(ConnectPicker, { props: { address: null, signInProviders: ['google', 'microsoft'] } })
    const footer = wrapper.get('.cf-footer')
    expect(footer.findAll('button').map((button) => [button.text(), button.classes()])).toEqual([['Use another email address', ['button', 'button-quiet']]])
    expect(wrapper.find('.button-primary').exists()).toBe(false)
    await footer.get('button').trigger('click')
    expect(wrapper.emitted('otherAddress')).toHaveLength(1)
  })
})
