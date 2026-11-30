import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import type { ServerSettings } from '@tresso/core'
import ImportPasswordForm from '../ImportPasswordForm.vue'
import source from '../ImportPasswordForm.vue?raw'
import serverFieldsSource from '../../ServerFields.vue?raw'
import type { ImportRow } from '../useAccountImport'

const IMAP: ServerSettings = { host: 'imap.studio.example', port: 993, security: 'tls' }
const SMTP: ServerSettings = { host: 'smtp.studio.example', port: 465, security: 'tls' }

/** A password row of the list whose servers were found. */
function row(overrides: Partial<ImportRow> = {}): ImportRow {
  return {
    id: 'p1',
    address: 'orders@studio.example',
    hint: null,
    provider: null,
    state: 'todo',
    failure: null,
    approvalUrl: null,
    route: { kind: 'password', service: null },
    group: 'password',
    servers: { imap: IMAP, smtp: SMTP },
    username: 'orders@studio.example',
    lookupError: null,
    view: 'todo',
    ...overrides,
  }
}

/** The text of what a field's aria-describedby points at. */
function description(field: Element): string {
  const ids = field.getAttribute('aria-describedby')?.split(' ') ?? []
  return ids.map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' | ')
}

let mounted: VueWrapper | null = null

afterEach(() => {
  mounted?.unmount()
  mounted = null
  document.body.innerHTML = ''
})

/** The checks the list started from the form, and the end of the one under way. */
const list = { checks: 0, endCheck: () => {} }

/**
 * The form on the page, so focus can be read, under a parent that does what the list does: "showSettings" shows the
 * servers, and "Check and add" starts a check, which empties the password for the next try and keeps the form busy until
 * the check ends (`list.endCheck`).
 */
function mountForm(options: { row?: ImportRow; settingsShown?: boolean } = {}): VueWrapper {
  const value = options.row ?? row()
  const settingsShown = ref(options.settingsShown ?? false)
  const busy = ref(false)
  const attempt = ref(0)
  list.checks = 0
  list.endCheck = () => {
    busy.value = false
  }
  const host = mount(
    defineComponent({
      setup: () => () =>
        h(ImportPasswordForm, {
          row: value,
          settingsShown: settingsShown.value,
          busy: busy.value,
          allowUnencrypted: false,
          attempt: attempt.value,
          focusPassword: false,
          onShowSettings: () => {
            settingsShown.value = true
          },
          onSubmit: () => {
            list.checks += 1
            busy.value = true
            attempt.value += 1
          },
        }),
    }),
    { attachTo: document.body },
  )
  mounted = host
  return host.findComponent(ImportPasswordForm)
}

async function checkAndAdd(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}

describe('ImportPasswordForm', () => {
  it('focuses the password when it is missing, says why under it, and announces no alert', async () => {
    const wrapper = mountForm()
    const password = wrapper.get('input[type="password"]')

    await checkAndAdd(wrapper)

    expect(password.attributes('aria-invalid')).toBe('true')
    expect(description(password.element)).toBe('Enter the password for this mail account.')
    expect(document.activeElement).toBe(password.element)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.emitted('submit')).toBeUndefined()
    // The servers that were found pass: they stay folded away.
    expect(wrapper.emitted('showSettings')).toBeUndefined()
    expect(wrapper.find('fieldset.server').exists()).toBe(false)
  })

  it('focuses the first field to fix when the servers are shown, each tied to its own message', async () => {
    const wrapper = mountForm({ settingsShown: true })
    const port = wrapper.findAll('fieldset.server')[1]!.get('.port input')
    const username = wrapper.get('input[name="username"]')
    await port.setValue('0')
    await username.setValue('')

    await checkAndAdd(wrapper)

    expect(document.activeElement).toBe(port.element)
    expect(description(port.element)).toBe('Use a number from 1 to 65535.')
    expect(username.attributes('aria-invalid')).toBe('true')
    expect(description(username.element)).toBe('Enter the username, usually your email address.')
    expect(description(wrapper.get('input[type="password"]').element)).toBe('Enter the password for this mail account.')
    expect(wrapper.findAll('[aria-invalid="true"]')).toHaveLength(3)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('shows the servers when one that was found does not pass, so the field to fix is there to take focus', async () => {
    const wrapper = mountForm({ row: row({ servers: { imap: { ...IMAP, host: 'imap_mail.studio.example' }, smtp: SMTP } }) })
    await wrapper.get('input[type="password"]').setValue('secret')

    await checkAndAdd(wrapper)

    expect(wrapper.emitted('showSettings')).toEqual([[]])
    const host = wrapper.get('fieldset.server .host input')
    expect(document.activeElement).toBe(host.element)
    expect(host.attributes('aria-invalid')).toBe('true')
    expect(description(host.element)).toBe('Enter the server name, for example \u2068imap.studio.example\u2069.')
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('sends what passes and clears the messages', async () => {
    const wrapper = mountForm()
    await checkAndAdd(wrapper)
    await wrapper.get('input[type="password"]').setValue('secret')

    await checkAndAdd(wrapper)

    expect(wrapper.emitted('submit')).toEqual([[{ imap: IMAP, smtp: SMTP, username: 'orders@studio.example', password: 'secret' }]])
    expect(wrapper.find('[aria-invalid="true"]').exists()).toBe(false)
    expect(wrapper.find('.error').exists()).toBe(false)
    expect(wrapper.get('input[type="password"]').attributes('aria-describedby')).toBeUndefined()
  })

  it('drops a message and its mark as soon as the field is fixed, without another check', async () => {
    const wrapper = mountForm({ settingsShown: true })
    const port = wrapper.findAll('fieldset.server')[1]!.get('.port input')
    const password = wrapper.get('input[type="password"]')
    await port.setValue('0')
    await checkAndAdd(wrapper)
    expect(port.attributes('aria-invalid')).toBe('true')
    expect(password.attributes('aria-invalid')).toBe('true')

    await port.setValue('465')
    await flushPromises()

    expect(port.attributes('aria-invalid')).toBeUndefined()
    expect(port.attributes('aria-describedby')).toBeUndefined()
    expect(wrapper.find('fieldset.server .error').exists()).toBe(false)
    // The password is still empty: its message stays.
    expect(password.attributes('aria-invalid')).toBe('true')
    expect(description(password.element)).toBe('Enter the password for this mail account.')

    await password.setValue('secret')
    await flushPromises()

    expect(password.attributes('aria-invalid')).toBeUndefined()
    expect(password.attributes('aria-describedby')).toBeUndefined()
    expect(wrapper.find('.error').exists()).toBe(false)
    expect(wrapper.emitted('submit')).toBeUndefined()

    // Broken again before the next check, it says so again, as an account's server settings do.
    await password.setValue('')
    await flushPromises()
    expect(description(password.element)).toBe('Enter the password for this mail account.')
  })

  it('says nothing while typing before a check found something to fix, nor after a check that passed', async () => {
    const wrapper = mountForm()
    const password = wrapper.get('input[type="password"]')
    await password.setValue('secret')
    await password.setValue('')
    await flushPromises()
    expect(wrapper.find('.error').exists()).toBe(false)

    await password.setValue('secret')
    await checkAndAdd(wrapper)
    expect(wrapper.emitted('submit')).toHaveLength(1)
    // The list empties the field for the next try: that is no mistake to point at.
    await password.setValue('')
    await flushPromises()

    expect(wrapper.find('.error').exists()).toBe(false)
    expect(password.attributes('aria-invalid')).toBeUndefined()
  })

  it('keeps the sign-in markup a password manager fills in', () => {
    const wrapper = mountForm()

    expect(wrapper.get('form').attributes('aria-label')).toBe('Password for orders@studio.example')
    expect(wrapper.get('input[name="username"]').attributes()).toMatchObject({ type: 'email', autocomplete: 'username' })
    expect(wrapper.get('input[type="password"]').attributes()).toMatchObject({ name: 'password', autocomplete: 'current-password', maxlength: '1024' })
  })

  it('sets the address and the server names apart in its sentences, each in its own direction, with the words as they were', async () => {
    const wrapper = mountForm({ row: row({ address: 'طلبات@studio.example', username: 'طلبات@studio.example' }) })
    /** An element's own children as name and text, empty text left out: what a <bdi> holds and what stays around it. */
    const parts = (element: Element) => [...element.childNodes].filter((node) => node.textContent !== '').map((node) => [node.nodeName, node.textContent])

    const label = wrapper.get(`label[for="${wrapper.get('input[type="password"]').attributes('id')}"]`)
    expect(parts(label.element)).toEqual([
      ['#text', 'Password for '],
      ['BDI', 'طلبات@studio.example'],
    ])
    // The form's name is an attribute: the same sentence as one text.
    expect(wrapper.get('form').attributes('aria-label')).toBe('Password for طلبات@studio.example')
    expect(wrapper.get('.found-text').text()).toBe('Server settings found: imap.studio.example, port 993, and smtp.studio.example, port 465.')
    expect(wrapper.findAll('.found-text bdi').map((name) => name.text())).toEqual(['imap.studio.example', 'smtp.studio.example'])

    await wrapper.get('.change').trigger('click')
    await flushPromises()
    expect(parts(wrapper.get('.goes-to').element)).toEqual([
      ['#text', 'Tresso uses this password only to sign in at '],
      ['BDI', 'imap.studio.example'],
      ['#text', ' and '],
      ['BDI', 'smtp.studio.example'],
      ['#text', '.'],
    ])
  })

  it('keeps the focus on Check and add while the list checks, and a second press starts no second check', async () => {
    const wrapper = mountForm()
    await wrapper.get('input[type="password"]').setValue('secret')
    const add = wrapper.get('button[type="submit"]')
    ;(add.element as HTMLButtonElement).focus()

    await add.trigger('click')
    await flushPromises()

    expect(list.checks).toBe(1)
    // The check runs: the button says so and keeps the focus. It is never disabled, which would drop the focus.
    expect(add.attributes()).toMatchObject({ 'aria-disabled': 'true', 'aria-busy': 'true' })
    expect(add.attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(add.element)

    // Another press: a click (Enter or Space on the button) or Enter in a field (the form's submit). The password is
    // empty for the next try by now, yet nothing is said and nothing moves.
    await add.trigger('click')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(list.checks).toBe(1)
    expect(wrapper.emitted('submit')).toHaveLength(1)
    expect(wrapper.find('.error').exists()).toBe(false)
    expect(wrapper.find('[aria-invalid="true"]').exists()).toBe(false)
    expect(document.activeElement).toBe(add.element)

    // The check ends: the button is there to press again, and the form moves no focus itself (the list does).
    list.endCheck()
    await flushPromises()

    expect(add.attributes('aria-disabled')).toBeUndefined()
    expect(add.attributes('aria-busy')).toBeUndefined()
    expect(document.activeElement).toBe(add.element)
  })

  it('dims Check and add while a check runs with the one dim value of the app, and never as disabled', () => {
    const css = source.slice(source.indexOf('<style'))

    expect(css).toMatch(/\.add\[aria-disabled='true'\] \{\s*opacity: 0\.4;\s*cursor: default;/)
    expect(css).not.toMatch(/\.add:disabled/)
    expect(css).not.toMatch(/opacity: 0\.55/)
  })

  it('draws the username and password messages as the server fields draw theirs: 13/19, 500, danger', () => {
    /** The declarations of a component's `.error` rule. */
    function errorRule(component: string): string[] {
      const css = component.slice(component.indexOf('<style'))
      const body = /\n\.error \{([^}]*)\}/.exec(css)?.[1] ?? ''
      return body
        .split(';')
        .map((declaration) => declaration.trim())
        .filter((declaration) => declaration !== '')
    }

    expect(errorRule(source)).toEqual(expect.arrayContaining(['font-size: 13px', 'line-height: 19px', 'font-weight: 500', 'color: var(--danger)']))
    expect(errorRule(source)).toEqual(errorRule(serverFieldsSource))
  })
})
