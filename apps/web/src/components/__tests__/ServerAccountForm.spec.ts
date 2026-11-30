import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed, defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, matchedRouteKey } from 'vue-router'
import type { MailAccount } from '@tresso/core'
import { hasUnsavedChanges } from '@/components/useDiscardGuard'
import { useAccountsStore } from '@/stores/accounts'
import ServerAccountForm from '../ServerAccountForm.vue'
import source from '../ServerAccountForm.vue?raw'

/**
 * What the form has around it in the app: a router, and the routed page it sits in. Its discard guard asks before that
 * page is left, so it registers on that page's route.
 */
function inPage() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  return { plugins: [router], provide: { [matchedRouteKey as symbol]: computed(() => router.getRoutes()[0]) } }
}

const FOUND = 'A calendar server was found at https://dav.studio-noord.example/caldav/. To sync your calendars there, confirm this address in the account settings.'

function account(overrides: Partial<MailAccount> = {}): MailAccount {
  return {
    id: 'acc-1',
    emailAddress: 'kim@studio-noord.example',
    displayName: 'Kim',
    provider: 'imap',
    status: 'active',
    statusDetail: null,
    username: 'kim@studio-noord.example',
    imap: { host: 'imap.studio-noord.example', port: 993, security: 'tls' },
    smtp: { host: 'smtp.studio-noord.example', port: 465, security: 'tls' },
    calendarUrl: null,
    calendarStatus: 'unknown',
    calendarStatusDetail: null,
    lastSyncedAt: '2026-10-20T08:00:00Z',
    createdAt: '2026-10-01T08:00:00Z',
    defaultSignatureId: null,
    ...overrides,
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('ServerAccountForm calendar server', () => {
  const requests: { method: string; body: unknown }[] = []

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined
        requests.push({ method: init?.method ?? 'GET', body })
        return Response.json({ ...account(), ...body })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })

  function mountForm(overrides: Partial<MailAccount>) {
    const value = account(overrides)
    return mount(ServerAccountForm, { props: { account: value, servers: { username: value.username!, imap: value.imap!, smtp: value.smtp! } }, global: inPage() })
  }

  it('offers the address the worker found, and saves it with the password', async () => {
    const wrapper = mountForm({ calendarStatus: 'unconfirmed', calendarStatusDetail: FOUND })

    expect(wrapper.get('.calendar-state').text()).toContain(FOUND)
    await wrapper.findAll('button').find((button) => button.text() === 'Use this address')!.trigger('click')
    expect((wrapper.get('input[type="url"]').element as HTMLInputElement).value).toBe('https://dav.studio-noord.example/caldav/')
    await wrapper.get('input[type="password"]').setValue('app-password')
    await wrapper.get('form').trigger('submit')
    await settle()

    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({ password: 'app-password', calendarUrl: 'https://dav.studio-noord.example/caldav/' })
  })

  it('takes the found address from its own field when the API has it', async () => {
    const wrapper = mountForm({ calendarStatus: 'unconfirmed', calendarStatusDetail: 'A calendar server was found.', calendarFoundUrl: 'https://dav.studio-noord.example/caldav/?user=kim' })

    await wrapper.findAll('button').find((button) => button.text() === 'Use this address')!.trigger('click')

    expect((wrapper.get('input[type="url"]').element as HTMLInputElement).value).toBe('https://dav.studio-noord.example/caldav/?user=kim')
  })

  it('keeps the password from being filled or saved by password managers', () => {
    const input = mountForm({}).get('input[type="password"]')

    expect(input.attributes('autocomplete')).toBe('off')
    expect(input.attributes('data-1p-ignore')).toBeDefined()
    expect(input.attributes('data-lpignore')).toBe('true')
    expect(input.attributes('data-bwignore')).toBeDefined()
    expect(input.attributes('data-form-type')).toBe('other')
  })

  it('says when no calendar server was found', () => {
    expect(mountForm({ calendarStatus: 'unsupported' }).get('.calendar-state').text()).toBe('No calendar server found for this account. Enter its CalDAV address if your provider has one.')
  })

  it('shows why the calendar server refused', () => {
    expect(mountForm({ calendarStatus: 'auth_failed', calendarStatusDetail: 'The calendar server rejected the username or password.' }).get('.calendar-state').text()).toBe(
      'The calendar server rejected the username or password.',
    )
  })

  it('lets an address be cleared, so Tresso looks again', async () => {
    const wrapper = mountForm({ calendarUrl: 'https://dav.studio-noord.example/', calendarStatus: 'active' })

    expect(wrapper.find('.calendar-state').exists()).toBe(false)
    await wrapper.get('input[type="url"]').setValue('')
    await wrapper.get('form').trigger('submit')
    await settle()

    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({ calendarUrl: '' })
  })

  it('wants an https address', async () => {
    const wrapper = mountForm({})

    await wrapper.get('input[type="url"]').setValue('http://dav.studio-noord.example/')
    await wrapper.get('form').trigger('submit')
    await settle()

    expect(wrapper.text()).toContain('Enter an address that starts with https://, for example https://dav.example.com/.')
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false)
  })
})

/** The text of what a field's aria-describedby points at, in that order. */
function description(field: Element): string {
  const ids = field.getAttribute('aria-describedby')?.split(' ') ?? []
  return ids.map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' | ')
}

/** A field's name as its label gives it, without the hidden "(required)" the schema adds. */
function nameOf(field: Element): string {
  const label = (field as HTMLInputElement).labels?.[0]
  if (!label) return ''
  const copy = label.cloneNode(true) as HTMLElement
  for (const part of copy.querySelectorAll('.required, .visually-hidden')) part.remove()
  return copy.textContent?.trim() ?? ''
}

describe('ServerAccountForm fields to fix', () => {
  const requests: { method: string; body: unknown }[] = []
  /** How the API answers a save, or how the request fails; null saves it. */
  let answer: (() => Response | Promise<Response>) | null = null
  let mounted: VueWrapper | null = null

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    answer = null
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined
        requests.push({ method: init?.method ?? 'GET', body })
        if (answer !== null) return answer()
        return Response.json({ ...account(), ...body })
      }),
    )
  })

  afterEach(() => {
    mounted?.unmount()
    mounted = null
    vi.unstubAllGlobals()
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  /** The form on the page, so focus can be read. */
  function mountForm(): VueWrapper {
    const value = account()
    mounted = mount(ServerAccountForm, { props: { account: value, servers: { username: value.username!, imap: value.imap!, smtp: value.smtp! } }, attachTo: document.body, global: inPage() })
    return mounted
  }

  function field(wrapper: VueWrapper, name: string) {
    const found = wrapper.findAll('input').find((input) => nameOf(input.element) === name)
    expect(found, `a field named ${name}`).toBeDefined()
    return found!
  }

  /** The server, port and security of one side. */
  function side(wrapper: VueWrapper, protocol: 'imap' | 'smtp') {
    const fieldset = wrapper.findAll('fieldset.server')[protocol === 'imap' ? 0 : 1]!
    return { host: fieldset.get('.host input'), port: fieldset.get('.port input'), security: fieldset.get('select') }
  }

  async function save(wrapper: VueWrapper): Promise<void> {
    await wrapper.get('form').trigger('submit')
    await settle()
  }

  it('marks a server field it refuses, says why under it and focuses it, with no alert', async () => {
    const wrapper = mountForm()
    const host = side(wrapper, 'imap').host
    await host.setValue('')

    await save(wrapper)

    expect(host.attributes('aria-invalid')).toBe('true')
    expect(description(host.element)).toBe('Enter the server name, for example mail.example.com.')
    expect(document.activeElement).toBe(host.element)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false)
  })

  it('focuses the first field to fix in the order of the form, each tied to its own message', async () => {
    const wrapper = mountForm()
    await field(wrapper, 'Calendar server (CalDAV)').setValue('http://dav.studio-noord.example/')
    await side(wrapper, 'smtp').port.setValue('70000')
    await field(wrapper, 'Display name').setValue('')

    await save(wrapper)

    const name = field(wrapper, 'Display name')
    expect(document.activeElement).toBe(name.element)
    expect(name.attributes('aria-invalid')).toBe('true')
    expect(description(name.element)).toBe('Recipients see:  <kim@studio-noord.example> | Enter the name people see.')
    expect(side(wrapper, 'smtp').port.attributes('aria-invalid')).toBe('true')
    expect(description(side(wrapper, 'smtp').port.element)).toBe('Use a number from 1 to 65535.')
    const calendar = field(wrapper, 'Calendar server (CalDAV)')
    expect(calendar.attributes('aria-invalid')).toBe('true')
    expect(description(calendar.element)).toBe('Leave empty to let Tresso find it. A new address needs the password again. | Enter an address that starts with https://, for example https://dav.example.com/.')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    // Fixed, the next save goes on to the next field still wrong.
    await name.setValue('Kim')
    await save(wrapper)
    expect(document.activeElement).toBe(side(wrapper, 'smtp').port.element)
  })

  it('names each of its own fields by its label alone and describes it with its hint', () => {
    const wrapper = mountForm()

    expect(wrapper.findAll('input').map((input) => nameOf(input.element))).toEqual(['Display name', 'Username', 'New password or app password', 'Server', 'Port', 'Server', 'Port', 'Calendar server (CalDAV)'])
    expect(description(field(wrapper, 'Display name').element)).toBe('Recipients see: Kim <kim@studio-noord.example>')
    expect(field(wrapper, 'Username').attributes('aria-describedby')).toBeUndefined()
    expect(description(field(wrapper, 'New password or app password').element)).toBe('Stored encrypted and only used to sync and send your mail.')
    expect(description(field(wrapper, 'Calendar server (CalDAV)').element)).toBe('Leave empty to let Tresso find it. A new address needs the password again.')
    expect(wrapper.findAll('[aria-invalid="true"]')).toHaveLength(0)
  })

  /** A refusal as the API sends it: each field's message, and all of them as "path: message" lines in the detail. */
  function refusal(violations: { propertyPath: string; message: string }[]): () => Response {
    const detail = violations.map((violation) => `${violation.propertyPath}: ${violation.message}`).join('\n')
    return () => Response.json({ title: 'An error occurred', detail, violations }, { status: 422, headers: { 'Content-Type': 'application/problem+json' } })
  }

  it('marks every field the server refused and focuses the first, with no alert and no red line', async () => {
    answer = refusal([
      { propertyPath: 'password', message: 'The mail server did not accept this password.' },
      { propertyPath: 'username', message: 'Use the full address.' },
      { propertyPath: 'smtp.port', message: 'This port is closed.' },
    ])
    const wrapper = mountForm()
    await field(wrapper, 'New password or app password').setValue('new-secret')

    await save(wrapper)

    const username = field(wrapper, 'Username')
    const password = field(wrapper, 'New password or app password')
    expect(document.activeElement).toBe(username.element)
    expect(username.attributes('aria-invalid')).toBe('true')
    expect(description(username.element)).toBe('Use the full address.')
    expect(password.attributes('aria-invalid')).toBe('true')
    expect(description(password.element)).toBe('Stored encrypted and only used to sync and send your mail. | The mail server did not accept this password.')
    expect(description(side(wrapper, 'smtp').port.element)).toBe('This port is closed.')
    // The fields say it: no red line repeats them, and the detail's "path: message" lines never show.
    expect(wrapper.find('.form-error').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('smtp.port:')
    expect(wrapper.text()).not.toContain('Your changes were not saved.')
  })

  it('moves focus to the field the server named rather than to a red line', async () => {
    answer = refusal([{ propertyPath: 'imap.host', message: 'Tresso does not connect to private addresses.' }])
    const wrapper = mountForm()
    await side(wrapper, 'imap').host.setValue('mail.studio-noord.example')

    await save(wrapper)

    expect(document.activeElement).toBe(side(wrapper, 'imap').host.element)
    expect(description(side(wrapper, 'imap').host.element)).toBe('Tresso does not connect to private addresses.')
    expect(wrapper.find('.form-error').exists()).toBe(false)
  })

  it('says in the red line what the server refused that no field here shows, as its message alone, and focuses it', async () => {
    answer = refusal([{ propertyPath: 'imap', message: 'This account signs in with Google; it has no server settings to change.' }])
    const wrapper = mountForm()
    await side(wrapper, 'imap').port.setValue('1993')

    await save(wrapper)

    const red = wrapper.get('.form-error')
    expect(red.text()).toBe('Your changes were not saved. This account signs in with Google; it has no server settings to change.')
    expect(red.attributes('role')).toBe('alert')
    expect(document.activeElement).toBe(red.element)
    expect(wrapper.find('[aria-invalid="true"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('imap:')
  })

  it('marks and focuses the field the server refused, and says in the red line what it refused elsewhere', async () => {
    answer = refusal([
      { propertyPath: 'smtp.port', message: 'This port is closed.' },
      { propertyPath: 'imap', message: 'This account signs in with Google; it has no server settings to change.' },
    ])
    const wrapper = mountForm()
    await side(wrapper, 'smtp').port.setValue('2525')

    await save(wrapper)

    const port = side(wrapper, 'smtp').port
    expect(port.attributes('aria-invalid')).toBe('true')
    expect(description(port.element)).toBe('This port is closed.')
    expect(document.activeElement).toBe(port.element)
    expect(wrapper.get('.form-error').text()).toBe('Your changes were not saved. This account signs in with Google; it has no server settings to change.')
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
    // Each message once, and never the path the API names it by.
    expect(wrapper.text().split('This port is closed.')).toHaveLength(2)
    expect(wrapper.text()).not.toContain('smtp.port:')
    expect(wrapper.text()).not.toContain('imap:')
  })

  describe('a save that failed with no field to fix', () => {
    const PLAIN = 'Your changes were not saved. Check your connection and save again.'
    const failures: { kind: string; fail: () => Response | Promise<Response>; line: string }[] = [
      { kind: 'a network failure', fail: () => Promise.reject(new TypeError('Failed to fetch')), line: PLAIN },
      { kind: 'an answer without a reason', fail: () => new Response(null, { status: 400 }), line: PLAIN },
      {
        kind: 'a server error, whatever its detail says',
        fail: () => Response.json({ title: 'Service Unavailable', detail: 'Service Unavailable' }, { status: 503, headers: { 'Content-Type': 'application/problem+json' } }),
        line: PLAIN,
      },
      // The account was removed on another device meanwhile.
      { kind: 'a refusal with a reason', fail: () => Response.json({ title: 'An error occurred', detail: 'Mail account not found.' }, { status: 404 }), line: 'Your changes were not saved. Mail account not found.' },
    ]

    for (const { kind, fail, line } of failures) {
      it(`says so in the red line, which takes the focus, after ${kind}`, async () => {
        answer = fail
        const wrapper = mountForm()
        await field(wrapper, 'Display name').setValue('Kim at work')
        ;(wrapper.get('button[type="submit"]').element as HTMLButtonElement).focus()

        await save(wrapper)

        const red = wrapper.get('.form-error')
        expect(red.text()).toBe(line)
        expect(red.attributes('role')).toBe('alert')
        expect(red.attributes('tabindex')).toBe('-1')
        expect(document.activeElement).toBe(red.element)
        expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
        expect(wrapper.find('[aria-invalid="true"]').exists()).toBe(false)
        // Never the raw request line, the browser's words or a status text.
        expect(wrapper.text()).not.toContain('Request to')
        expect(wrapper.text()).not.toContain('Failed to fetch')
        expect(wrapper.text()).not.toContain('Service Unavailable')
        // What was typed stays, to save again.
        expect((field(wrapper, 'Display name').element as HTMLInputElement).value).toBe('Kim at work')
      })
    }

    it('gives the focus to Undo changes when undoing takes away a red line that holds it', async () => {
      answer = () => Promise.reject(new TypeError('Failed to fetch'))
      const wrapper = mountForm()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)
      expect(document.activeElement).toBe(wrapper.get('.form-error').element)

      // A click that leaves the focus where it was, as in Safari and the macOS app: the red line still holds it.
      const undo = wrapper.findAll('button').find((button) => button.text() === 'Undo changes')!
      await undo.trigger('click')
      await settle()

      expect(wrapper.find('.form-error').exists()).toBe(false)
      expect(document.activeElement).toBe(undo.element)
    })

    it('gives the focus to Save changes when a new attempt takes away a red line that holds it', async () => {
      answer = () => Promise.reject(new TypeError('Failed to fetch'))
      const wrapper = mountForm()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)
      expect(document.activeElement).toBe(wrapper.get('.form-error').element)

      answer = null
      const button = wrapper.get('button[type="submit"]')
      await button.trigger('click')
      await settle()

      expect(wrapper.find('.form-error').exists()).toBe(false)
      expect(wrapper.get('.done').text()).toBe('Saved.')
      expect(document.activeElement).toBe(button.element)
    })

    it('drops the red line on the next save that works', async () => {
      answer = () => Promise.reject(new TypeError('Failed to fetch'))
      const wrapper = mountForm()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)
      expect(wrapper.get('.form-error').text()).toBe(PLAIN)

      answer = null
      await save(wrapper)

      expect(wrapper.find('.form-error').exists()).toBe(false)
      expect(wrapper.get('.done').text()).toBe('Saved.')
    })
  })

  describe('one field per server setting', () => {
    it('sends a changed port as the whole incoming server, as before', async () => {
      const wrapper = mountForm()
      await side(wrapper, 'imap').port.setValue('1993')

      await save(wrapper)

      expect(requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ imap: { host: 'imap.studio-noord.example', port: 1993, security: 'tls' } }])
    })

    it('puts a server back with Undo changes, with no message left, and then has nothing to save', async () => {
      const wrapper = mountForm()
      const host = side(wrapper, 'imap').host
      await host.setValue('')
      await settle()
      expect(host.attributes('aria-invalid')).toBe('true')

      await wrapper.findAll('button').find((button) => button.text() === 'Undo changes')!.trigger('click')
      await settle()

      expect((host.element as HTMLInputElement).value).toBe('imap.studio-noord.example')
      expect(host.attributes('aria-invalid')).toBeUndefined()
      expect(wrapper.find('.error').exists()).toBe(false)
      // Nothing differs from what is saved: Save changes waits for a change, and a press does nothing.
      expect(wrapper.get('button[type="submit"]').attributes('aria-disabled')).toBe('true')
      await save(wrapper)
      expect(wrapper.find('.done').exists()).toBe(false)
      expect(requests.some((r) => r.method === 'PATCH')).toBe(false)
    })

    it('shows the saved settings after a save that worked, as the page passes the saved account in', async () => {
      // As AccountCard does: the form gets the account the store holds, which the save replaces.
      const store = useAccountsStore()
      store.accounts = [account()]
      const page = defineComponent({
        setup: () => () => {
          const value = store.accounts[0]!
          return h(ServerAccountForm, { account: value, servers: { username: value.username!, imap: value.imap!, smtp: value.smtp! } })
        },
      })
      mounted = mount(page, { attachTo: document.body, global: inPage() })
      const wrapper = mounted.findComponent(ServerAccountForm)
      await field(wrapper, 'New password or app password').setValue('new-secret')
      await side(wrapper, 'imap').port.setValue('1993')

      await save(wrapper)

      expect(wrapper.get('.done').text()).toBe('Saved. Tresso connects again with the new password.')
      expect((side(wrapper, 'imap').port.element as HTMLInputElement).value).toBe('1993')
      expect((field(wrapper, 'New password or app password').element as HTMLInputElement).value).toBe('')
      // Undo goes back to what is saved now, so there is nothing left to save: Save changes waits for a change.
      await wrapper.findAll('button').find((button) => button.text() === 'Undo changes')!.trigger('click')
      await settle()
      expect((side(wrapper, 'imap').port.element as HTMLInputElement).value).toBe('1993')
      expect(wrapper.get('button[type="submit"]').attributes('aria-disabled')).toBe('true')
      await save(wrapper)
      expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
    })
  })

  describe('what was typed, while what is saved moves', () => {
    /** The form as AccountCard shows it: with the account the store holds, which a newer copy replaces. */
    function mountFromStore(): VueWrapper {
      const store = useAccountsStore()
      store.accounts = [account()]
      const page = defineComponent({
        setup: () => () => {
          const value = store.accounts[0]!
          return h(ServerAccountForm, { account: value, servers: { username: value.username!, imap: value.imap!, smtp: value.smtp! } })
        },
      })
      mounted = mount(page, { attachTo: document.body, global: inPage() })
      return mounted.findComponent(ServerAccountForm)
    }

    function valueOf(input: { element: Element }): string {
      return (input.element as HTMLInputElement).value
    }

    it('keeps what was typed when a newer copy of the account comes in, and moves only what is saved under it', async () => {
      const wrapper = mountFromStore()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await field(wrapper, 'New password or app password').setValue('new-secret')

      // The page read the accounts again after a sync: a new copy, with nothing of the form in it changed.
      useAccountsStore().accounts = [{ ...account(), status: 'error', statusDetail: 'Login refused' }]
      await settle()
      expect(valueOf(field(wrapper, 'Display name'))).toBe('Kim at work')
      expect(valueOf(field(wrapper, 'New password or app password'))).toBe('new-secret')

      // Another device changed the outgoing server, which the user did not touch: it follows, the rest stays.
      useAccountsStore().accounts = [{ ...account(), smtp: { host: 'mail.studio-noord.example', port: 587, security: 'starttls' } }]
      await settle()
      expect(valueOf(side(wrapper, 'smtp').host)).toBe('mail.studio-noord.example')
      expect(valueOf(side(wrapper, 'smtp').port)).toBe('587')
      expect(valueOf(field(wrapper, 'Display name'))).toBe('Kim at work')
      expect(valueOf(field(wrapper, 'New password or app password'))).toBe('new-secret')
      expect(wrapper.find('.elsewhere').exists()).toBe(false)

      // A save sends what the user changed, and never the server they did not change back to what it was.
      await save(wrapper)
      expect(requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ displayName: 'Kim at work', password: 'new-secret' }])
    })

    it('says so when what is saved changed under a field the user changed, keeps their change, and Undo changes shows what is saved now', async () => {
      const wrapper = mountFromStore()
      await field(wrapper, 'Display name').setValue('Kim at work')

      useAccountsStore().accounts = [{ ...account(), displayName: 'Kim Visser' }]
      await settle()

      expect(valueOf(field(wrapper, 'Display name'))).toBe('Kim at work')
      const note = wrapper.get('.elsewhere')
      expect(note.attributes('role')).toBe('status')
      expect(note.text()).toBe('These settings were changed elsewhere while you were editing them. Saving keeps your changes to the fields you edited.')

      await wrapper.findAll('button').find((button) => button.text() === 'Undo changes')!.trigger('click')
      await settle()
      expect(valueOf(field(wrapper, 'Display name'))).toBe('Kim Visser')
      expect(wrapper.find('.elsewhere').exists()).toBe(false)
    })

    it('keeps what was typed while a save ran, and empties the password once it is saved', async () => {
      let release!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      answer = async () => {
        await held
        return Response.json({ ...account(), imap: { host: 'imap.studio-noord.example', port: 1993, security: 'tls' } })
      }
      const wrapper = mountFromStore()
      await field(wrapper, 'New password or app password').setValue('new-secret')
      await side(wrapper, 'imap').port.setValue('1993')
      await save(wrapper)

      // While it saves, the user corrects the name as well.
      await field(wrapper, 'Display name').setValue('Kim at work')
      release()
      await settle()

      expect(wrapper.get('.done').text()).toBe('Saved. Tresso connects again with the new password.')
      expect(valueOf(field(wrapper, 'New password or app password'))).toBe('')
      expect(valueOf(side(wrapper, 'imap').port)).toBe('1993')
      expect(valueOf(field(wrapper, 'Display name'))).toBe('Kim at work')
      expect(hasUnsavedChanges()).toBe(true)

      await save(wrapper)
      expect(requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([
        { password: 'new-secret', imap: { host: 'imap.studio-noord.example', port: 1993, security: 'tls' } },
        { displayName: 'Kim at work' },
      ])
    })

    it('drops the note once nothing differs from what is saved any more', async () => {
      const wrapper = mountFromStore()
      await field(wrapper, 'Display name').setValue('Kim at work')
      useAccountsStore().accounts = [{ ...account(), displayName: 'Kim Visser' }]
      await settle()
      expect(wrapper.find('.elsewhere').exists()).toBe(true)

      // The user types the name that is saved now: nothing is left to save, and nothing to say about it.
      await field(wrapper, 'Display name').setValue('Kim Visser')
      await settle()

      expect(wrapper.find('.elsewhere').exists()).toBe(false)
    })

    it('leaves a newer copy that comes in while a save runs to that save: no note, and its answer settles the form', async () => {
      let release!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      answer = async () => {
        await held
        return Response.json({ ...account(), displayName: 'Kim at work' })
      }
      const wrapper = mountFromStore()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)

      // A sync reads the accounts again while the save runs, with a name another device saved meanwhile.
      useAccountsStore().accounts = [{ ...account(), displayName: 'Kim Visser' }]
      await settle()
      expect(wrapper.find('.elsewhere').exists()).toBe(false)

      release()
      await settle()
      expect(wrapper.find('.elsewhere').exists()).toBe(false)
      expect(valueOf(field(wrapper, 'Display name'))).toBe('Kim at work')
      expect(wrapper.get('.done').text()).toBe('Saved.')
    })

    it('takes in a newer copy that came in while a save ran that failed: untouched fields follow it, what was typed stays', async () => {
      let release!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      answer = async () => {
        await held
        return new Response(null, { status: 503 })
      }
      const wrapper = mountFromStore()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)

      useAccountsStore().accounts = [{ ...account(), smtp: { host: 'mail.studio-noord.example', port: 587, security: 'starttls' } }]
      await settle()
      // While the save runs the form waits for its outcome.
      expect(valueOf(side(wrapper, 'smtp').host)).toBe('smtp.studio-noord.example')

      release()
      await settle()
      expect(wrapper.get('.form-error').text()).toBe('Your changes were not saved. Check your connection and save again.')
      expect(valueOf(side(wrapper, 'smtp').host)).toBe('mail.studio-noord.example')
      expect(valueOf(side(wrapper, 'smtp').port)).toBe('587')
      expect(valueOf(field(wrapper, 'Display name'))).toBe('Kim at work')
    })

    it('counts a change as unsaved only when a save would send it, not for spaces around a name', async () => {
      const wrapper = mountForm()
      expect(hasUnsavedChanges()).toBe(false)

      await field(wrapper, 'Display name').setValue(' Kim ')
      expect(hasUnsavedChanges()).toBe(false)
      await field(wrapper, 'Display name').setValue('Kim at work')
      expect(hasUnsavedChanges()).toBe(true)

      await wrapper.findAll('button').find((button) => button.text() === 'Undo changes')!.trigger('click')
      expect(hasUnsavedChanges()).toBe(false)
    })
  })

  it('keeps the focus on Save changes through a save that works, and a press while it runs does nothing', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    answer = async () => {
      await held
      return Response.json({ ...account(), displayName: 'Kim at work' })
    }
    const wrapper = mountForm()
    await field(wrapper, 'Display name').setValue('Kim at work')
    const button = wrapper.get('button[type="submit"]')
    ;(button.element as HTMLButtonElement).focus()

    await save(wrapper)

    // While the save runs: aria-disabled and busy, never disabled, and another press sends and says nothing.
    expect(button.attributes('aria-disabled')).toBe('true')
    expect(button.attributes('aria-busy')).toBe('true')
    expect(button.attributes('disabled')).toBeUndefined()
    await save(wrapper)
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
    expect(wrapper.find('.done').exists()).toBe(false)
    expect(wrapper.find('.form-error').exists()).toBe(false)

    release()
    await settle()

    // Saved: nothing differs from what is saved any more, so it waits for the next change, and keeps the focus.
    expect(wrapper.get('.done').text()).toBe('Saved.')
    expect(button.attributes('aria-disabled')).toBe('true')
    expect(button.attributes('aria-busy')).toBeUndefined()
    expect(button.attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(button.element)
  })

  it('waits for a change: Save changes is aria-disabled until something differs from what is saved, and a press does nothing', async () => {
    const wrapper = mountForm()
    const button = wrapper.get('button[type="submit"]')

    expect(button.attributes('aria-disabled')).toBe('true')
    expect(button.attributes('aria-busy')).toBeUndefined()
    expect(button.attributes('disabled')).toBeUndefined()
    await save(wrapper)
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false)
    expect(wrapper.find('.done').exists()).toBe(false)
    expect(wrapper.find('.form-error').exists()).toBe(false)

    await field(wrapper, 'Display name').setValue('Kim at work')
    expect(button.attributes('aria-disabled')).toBeUndefined()
    // Spaces around the same name are no change.
    await field(wrapper, 'Display name').setValue(' Kim ')
    expect(button.attributes('aria-disabled')).toBe('true')
    await field(wrapper, 'New password or app password').setValue('new-secret')
    expect(button.attributes('aria-disabled')).toBeUndefined()
  })

  it('keeps "Saved." when the dimmed Save changes is pressed after a save: there is nothing to save, and nothing changes', async () => {
    const wrapper = mountForm()
    await field(wrapper, 'Display name').setValue('Kim at work')
    await save(wrapper)
    expect(wrapper.get('.done').text()).toBe('Saved.')
    const button = wrapper.get('button[type="submit"]')
    expect(button.attributes('aria-disabled')).toBe('true')

    await button.trigger('click')
    await save(wrapper)

    expect(wrapper.get('.done').text()).toBe('Saved.')
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
  })

  it('sets the typed name and the address apart in what recipients see', async () => {
    const wrapper = mountForm()
    await field(wrapper, 'Display name').setValue('كيم (2)')

    const hint = document.getElementById(field(wrapper, 'Display name').attributes('aria-describedby')!.split(' ')[0]!)!
    expect([...hint.childNodes].filter((node) => node.textContent !== '').map((node) => [node.nodeName, node.textContent])).toEqual([
      ['#text', 'Recipients see: '],
      ['BDI', 'كيم (2)'],
      ['#text', ' <'],
      ['BDI', 'kim@studio-noord.example'],
      ['#text', '>'],
    ])
  })

  /**
   * As browsers do and jsdom does not: a button that turns disabled while it has the focus gives the focus up to the
   * page. With this, a button disabled during a save loses the focus here as it would in the app.
   */
  function dropFocusWhenDisabled(): MutationObserver {
    const observer = new MutationObserver(() => {
      const focused = document.activeElement
      if (focused instanceof HTMLButtonElement && focused.disabled) focused.blur()
    })
    observer.observe(document.body, { attributes: true, attributeFilter: ['disabled'], subtree: true })
    return observer
  }

  it('keeps the focus on Undo changes when a save starts while it has it, and a press on it while the save runs does nothing', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    answer = async () => {
      await held
      return Response.json({ ...account(), displayName: 'Kim at work' })
    }
    const observer = dropFocusWhenDisabled()
    const wrapper = mountForm()
    const name = field(wrapper, 'Display name')
    await name.setValue('Kim at work')
    const undo = wrapper.findAll('button').find((button) => button.text() === 'Undo changes')!
    ;(undo.element as HTMLButtonElement).focus()

    // A click on Save changes leaves the focus where it was in Safari and the macOS app: on Undo changes.
    await save(wrapper)

    expect(undo.attributes('aria-disabled')).toBe('true')
    expect(undo.attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(undo.element)
    await undo.trigger('click')
    await settle()
    expect((name.element as HTMLInputElement).value).toBe('Kim at work')

    release()
    await settle()

    expect(wrapper.get('.done').text()).toBe('Saved.')
    expect(undo.attributes('aria-disabled')).toBeUndefined()
    expect(document.activeElement).toBe(undo.element)
    observer.disconnect()
  })

  it('draws Save changes quiet while the page gives its ink to another form, and saves with it all the same', async () => {
    const value = account()
    mounted = mount(ServerAccountForm, { props: { account: value, servers: { username: value.username!, imap: value.imap!, smtp: value.smtp! }, primary: false }, attachTo: document.body, global: inPage() })
    const button = mounted.get('button[type="submit"]')
    expect(button.text()).toBe('Save changes')
    expect(button.classes()).toContain('button-quiet')
    expect(button.classes()).not.toContain('button-primary')

    await field(mounted, 'Display name').setValue('Kim at work')
    await save(mounted)
    expect(requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ displayName: 'Kim at work' }])
    expect(mounted.get('.done').text()).toBe('Saved.')

    // The ink back: the page's one ink button again.
    await mounted.setProps({ primary: true })
    expect(button.classes()).toContain('button-primary')
    expect(button.classes()).not.toContain('button-quiet')
  })

  it('has Save changes as the ink button by default, on a page with no other form', () => {
    const button = mountForm().get('button[type="submit"]')

    expect(button.classes()).toContain('button-primary')
    expect(button.classes()).not.toContain('button-quiet')
  })

  describe('a new attempt', () => {
    it('drops the red line and "Saved." of the last one when the form refuses this one', async () => {
      answer = () => Promise.reject(new TypeError('Failed to fetch'))
      const wrapper = mountForm()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)
      expect(wrapper.find('.form-error').exists()).toBe(true)

      await field(wrapper, 'Display name').setValue('')
      await save(wrapper)

      expect(wrapper.find('.form-error').exists()).toBe(false)
      expect(document.activeElement).toBe(field(wrapper, 'Display name').element)

      answer = null
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)
      expect(wrapper.get('.done').text()).toBe('Saved.')

      await field(wrapper, 'Display name').setValue('')
      await save(wrapper)

      expect(wrapper.find('.done').exists()).toBe(false)
      expect(wrapper.find('.form-error').exists()).toBe(false)
    })

    it('drops the red line of the last one once the form holds no changes any more', async () => {
      answer = () => Promise.reject(new TypeError('Failed to fetch'))
      const wrapper = mountForm()
      await field(wrapper, 'Display name').setValue('Kim at work')
      await save(wrapper)
      expect(wrapper.find('.form-error').exists()).toBe(true)

      await field(wrapper, 'Display name').setValue('Kim')
      await settle()

      expect(wrapper.find('.form-error').exists()).toBe(false)
      expect(wrapper.get('button[type="submit"]').attributes('aria-disabled')).toBe('true')
    })
  })

  it('sizes the hints and messages under its fields as content text, 13/19, and dims Save changes and Undo changes while it saves', () => {
    const css = source.slice(source.indexOf('<style'))

    // Only the <small>s under the fields: the calendar line takes the class "error" in that state and keeps its size.
    expect(css).toMatch(/small\.hint,\s*small\.error \{\s*font-size: 13px;\s*line-height: 19px;/)
    expect(css).not.toMatch(/(^|\n)\.hint,\s*\.error \{/)
    expect(css).toMatch(/\.save\[aria-disabled='true'\],\s*\.undo\[aria-disabled='true'\] \{\s*opacity: 0\.4;\s*cursor: default;/)
    // A press does nothing then, so no hover shows: the ink Save changes stays ink, the quiet buttons stay clear.
    expect(css).toMatch(/\.save\.button-primary\[aria-disabled='true'\]:hover \{\s*background: var\(--ink\);/)
    expect(css).toMatch(/\.save\.button-quiet\[aria-disabled='true'\]:hover,\s*\.undo\[aria-disabled='true'\]:hover \{\s*background: transparent;/)
  })

  it('leaves the focus where it is after a save that worked, and after a press with nothing to save', async () => {
    const wrapper = mountForm()
    const name = field(wrapper, 'Display name')
    ;(name.element as HTMLInputElement).focus()

    await save(wrapper)
    expect(wrapper.find('.done').exists()).toBe(false)
    expect(requests.some((r) => r.method === 'PATCH')).toBe(false)
    expect(document.activeElement).toBe(name.element)

    await name.setValue('Kim at work')
    await save(wrapper)
    expect(wrapper.get('.done').text()).toBe('Saved.')
    expect(wrapper.find('[aria-invalid="true"]').exists()).toBe(false)
    expect(document.activeElement).toBe(name.element)
  })
})
