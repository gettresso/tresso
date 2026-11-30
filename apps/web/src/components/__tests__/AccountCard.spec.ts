import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed } from 'vue'
import { createMemoryHistory, createRouter, matchedRouteKey } from 'vue-router'
import { NO_UNSUBSCRIBE_ON_IMAP, type MailAccount } from '@tresso/core'
import { hasUnsavedChanges } from '@/components/useDiscardGuard'
import AccountCard from '../AccountCard.vue'

/**
 * What the row has around it in the app: a router, and the routed page it sits in. The discard guard of its Server
 * settings asks before that page is left, so it registers on that page's route.
 */
function inPage() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  return { plugins: [router], provide: { [matchedRouteKey as symbol]: computed(() => router.getRoutes()[0]) } }
}

/** An element's own children as name and text, empty text left out: what a <bdi> holds and what stays around it. */
function parts(element: Element): [string, string][] {
  return [...element.childNodes].filter((node) => node.textContent !== '').map((node) => [node.nodeName, node.textContent ?? ''])
}

/**
 * As browsers do and jsdom does not: a button that turns disabled while it has the focus gives the focus up to the
 * page. With this, a button disabled while a request runs loses the focus here as it would in the app.
 */
function dropFocusWhenDisabled(): MutationObserver {
  const observer = new MutationObserver(() => {
    const focused = document.activeElement
    if (focused instanceof HTMLButtonElement && focused.disabled) focused.blur()
  })
  observer.observe(document.body, { attributes: true, attributeFilter: ['disabled'], subtree: true })
  return observer
}

/** Today at 13:01 local time, so the row says "Synced 13:01" in any zone the tests run in. */
const syncedToday = new Date(new Date().setHours(13, 1, 0, 0)).toISOString()

function account(provider: string, changes: Partial<MailAccount> = {}): MailAccount {
  const servers = provider === 'imap'
  return {
    id: 'work',
    emailAddress: 'kim@company.example',
    displayName: 'Kim Visser',
    provider,
    status: 'active',
    statusDetail: null,
    username: servers ? 'kim@company.example' : null,
    imap: servers ? { host: 'imap.company.example', port: 993, security: 'tls' } : null,
    smtp: servers ? { host: 'smtp.company.example', port: 465, security: 'tls' } : null,
    calendarUrl: null,
    calendarStatus: 'active',
    calendarStatusDetail: null,
    lastSyncedAt: syncedToday,
    createdAt: '2026-10-01T08:00:00Z',
    defaultSignatureId: null,
    ...changes,
  }
}

describe('AccountCard', () => {
  const requests: { method: string; path: string; body: unknown }[] = []
  const assign = vi.fn<(url: string) => void>()
  let patchStatus = 200
  let deleteStatus = 204
  /** Set to hold the next PATCH until it is let go, to press things while it runs. */
  let hold: Promise<void> | null = null
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    patchStatus = 200
    deleteStatus = 204
    hold = null
    assign.mockReset()
    vi.stubGlobal('location', { ...window.location, assign })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        const body = init?.body ? JSON.parse(String(init.body)) : undefined
        requests.push({ method, path: url.pathname, body })
        if (url.pathname === '/api/v1/provider-authorizations') {
          return Response.json({ authorizationUrl: 'https://login.microsoft.example/authorize?state=s', provider: 'microsoft', expiresAt: '2026-10-19T08:15:00+00:00' }, { status: 201 })
        }
        if (method === 'PATCH') {
          if (hold) await hold
          return patchStatus === 200 ? Response.json({ ...account('microsoft'), ...body }) : Response.json({ detail: 'The server refused the change.' }, { status: patchStatus })
        }
        if (hold) await hold
        return deleteStatus === 204 ? new Response(null, { status: 204 }) : Response.json({ detail: 'The account could not be removed.' }, { status: deleteStatus })
      }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    wrapper?.unmount()
    wrapper = null
    vi.unstubAllGlobals()
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  function row(value: MailAccount): VueWrapper {
    wrapper = mount(AccountCard, { props: { account: value }, attachTo: document.body, global: inPage() })
    return wrapper
  }

  function moreButton(w: VueWrapper) {
    return w.get('button[aria-haspopup="menu"]')
  }

  /** Opens the More menu and gives its items (the menu is on the body). */
  async function openMenu(w: VueWrapper): Promise<HTMLButtonElement[]> {
    await moreButton(w).trigger('click')
    await flushPromises()
    return [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  }

  async function choose(w: VueWrapper, label: string): Promise<void> {
    const item = (await openMenu(w)).find((button) => button.textContent?.trim() === label)
    expect(item, `menu item ${label}`).toBeDefined()
    item!.click()
    await flushPromises()
  }

  /** Answers the row's question about unsaved changes. */
  async function answer(w: VueWrapper, label: 'Discard changes' | 'Keep editing'): Promise<void> {
    await w.get('[role="alertdialog"]').findAll('button').find((b) => b.text() === label)!.trigger('click')
    await flushPromises()
  }

  describe('the six states of the board', () => {
    it('normal: a closed row with the mark, name, address, synced time and a More button for the address', () => {
      const w = row(account('microsoft'))

      const item = w.get('[role="listitem"]')
      expect(item.attributes('id')).toBe('account-work')
      expect(item.attributes('tabindex')).toBe('-1')
      expect(w.get('.provider-mark').classes()).toContain('microsoft')
      expect(w.get('.title').text()).toBe('Kim Visser')
      expect(w.get('.line').text()).toBe('kim@company.example')
      expect(w.get('.meta').text()).toBe('Synced 13:01')
      expect(moreButton(w).attributes('aria-label')).toBe('More for kim@company.example')
      // No pills, no attention line, no form, none of the old sentences.
      expect(w.find('.paused').exists()).toBe(false)
      expect(w.find('.attention').exists()).toBe(false)
      expect(w.find('form').exists()).toBe(false)
      expect(w.text()).not.toContain('Active')
      expect(w.text()).not.toContain('Tresso never sees the password')
    })

    it('says "Getting mail" before the first sync', () => {
      const w = row(account('gmail', { lastSyncedAt: null }))

      expect(w.get('.meta').text()).toBe('Getting mail')
    })

    it('needs attention: calendar access is off, with Allow, which asks the provider for just the calendars', async () => {
      const w = row(account('microsoft', { calendarStatus: 'not_granted' }))

      const line = w.get('.attention')
      expect(line.attributes('role')).toBe('status')
      expect(line.classes()).toContain('warning')
      expect(line.get('.text').text()).toBe('Calendar access is off')
      expect(w.get('.meta').text()).toBe('Synced 13:01')

      await line.get('button').trigger('click')
      await flushPromises()

      expect(line.get('button').text()).toBe('Allow')
      expect(requests).toEqual([{ method: 'POST', path: '/api/v1/provider-authorizations', body: { provider: 'microsoft', features: ['calendar'], mailAccountId: 'work' } }])
      expect(assign).toHaveBeenCalledWith('https://login.microsoft.example/authorize?state=s')
    })

    it('editing: Rename puts the name in a field, focused, with Cancel at once and Save once the name differs', async () => {
      const w = row(account('microsoft'))
      await choose(w, 'Rename')

      const field = w.get<HTMLInputElement>('input[aria-label="Display name"]')
      expect(document.activeElement).toBe(field.element)
      expect(field.element.value).toBe('Kim Visser')
      expect(w.text()).toContain('Recipients see: Kim Visser <kim@company.example>')
      // The More button and the meta make room for the field.
      expect(w.find('button[aria-haspopup="menu"]').exists()).toBe(false)
      expect(w.find('.meta').exists()).toBe(false)
      expect(w.findAll('button').map((b) => b.text())).toEqual(['Cancel'])

      await field.setValue('Kim Visser, Company')

      expect(w.text()).toContain('Recipients see: Kim Visser, Company <kim@company.example>')
      expect(w.findAll('button').map((b) => b.text())).toEqual(['Save', 'Cancel'])

      await field.setValue('Kim Visser')
      expect(w.findAll('button').map((b) => b.text())).toEqual(['Cancel'])
      // Spaces around the same name are no change either.
      await field.setValue('  Kim Visser ')
      expect(w.findAll('button').map((b) => b.text())).toEqual(['Cancel'])
    })

    it('menu open: Rename, Sign in again, Pause syncing, then Remove account in red under a rule', async () => {
      const w = row(account('microsoft'))

      const items = await openMenu(w)

      expect(moreButton(w).attributes('aria-expanded')).toBe('true')
      expect(items.map((item) => item.textContent?.trim())).toEqual(['Rename', 'Sign in again', 'Pause syncing', 'Remove account'])
      expect(items[3]!.classList.contains('danger')).toBe(true)
      expect(document.body.querySelector('[role="menu"] [role="separator"]')).not.toBeNull()
      expect(document.body.querySelector('[role="menu"]')!.getAttribute('aria-label')).toBe('More for kim@company.example')
    })

    it('paused: a grey Paused pill and no synced time; the menu resumes', async () => {
      const w = row(account('microsoft', { status: 'paused' }))

      expect(w.get('.meta').text()).toBe('Paused')
      expect(w.find('.meta').text()).not.toContain('Synced')
      expect(w.find('.attention').exists()).toBe(false)

      await choose(w, 'Resume syncing')

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/mail-accounts/work', body: { status: 'active' } }])
      expect(w.get('.visually-hidden[role="status"]').text()).toBe('Syncing resumed.')
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('sign-in expired: one red line with Sign in again, and when it last synced', async () => {
      const w = row(account('microsoft', { status: 'auth_failed', statusDetail: 'invalid_grant', lastSyncedAt: '2026-10-17T12:20:00Z' }))

      const line = w.get('.attention')
      expect(line.classes()).toContain('danger')
      expect(line.attributes('role')).toBe('status')
      expect(line.get('.text').text()).toBe('Sign-in expired. New mail is not arriving.')
      expect(w.get('.meta').text()).toMatch(/^Last synced /)

      await line.get('button').trigger('click')
      await flushPromises()

      expect(line.get('button').text()).toBe('Sign in again')
      expect(requests).toEqual([{ method: 'POST', path: '/api/v1/provider-authorizations', body: { provider: 'microsoft', features: ['mail'], mailAccountId: 'work' } }])
    })
  })

  describe('the one attention line', () => {
    it('shows only the mail problem when the calendars need the user too', () => {
      const w = row(account('gmail', { status: 'auth_failed', calendarStatus: 'not_granted' }))

      expect(w.findAll('.attention')).toHaveLength(1)
      expect(w.get('.attention .text').text()).toBe('Sign-in expired. New mail is not arriving.')
    })

    it('says so honestly for a mail server that refuses the password, and opens the server settings', async () => {
      const w = row(account('imap', { status: 'auth_failed', statusDetail: 'Login refused' }))

      const line = w.get('.attention')
      expect(line.get('.text').text()).toBe('The server refused the password. New mail is not arriving.')
      expect(line.get('button').text()).toBe('Server settings')
      await line.get('button').trigger('click')
      await flushPromises()

      expect(w.find('.server').exists()).toBe(true)
      expect(w.get('.detail').text()).toBe('The server said: Login refused')
      expect(w.get('.server').text()).not.toContain('The server said')
      expect(document.activeElement?.closest('.server')).not.toBeNull()
    })

    it('says why under the line, as text, for a provider account too', () => {
      const detail = 'Google refused the calendars of this account (forbidden). Your organization may not allow Tresso to use calendars.'
      const w = row(account('gmail', { calendarStatus: 'error', calendarStatusDetail: detail }))

      expect(w.get('.attention .text').text()).toBe('Calendars are not syncing')
      expect(w.get('.detail').text()).toBe(detail)
      expect(w.get('.detail').attributes('dir')).toBe('auto')

      const markup = row(account('gmail', { status: 'error', statusDetail: '<b>refused</b>' }))
      expect(markup.get('.detail').text()).toBe('The server said: <b>refused</b>')
      expect(markup.find('.detail b').exists()).toBe(false)
    })

    it("leaves a server account's calendar reason to its open server settings, and keeps what the mail server said", async () => {
      const detail = 'The calendar server refused the username or password.'
      const calendar = row(account('imap', { calendarStatus: 'auth_failed', calendarStatusDetail: detail }))
      expect(calendar.get('.detail').text()).toBe(detail)
      await calendar.get('.attention button').trigger('click')
      await flushPromises()

      expect(calendar.find('.detail').exists()).toBe(false)
      expect(calendar.get('.server').text().split(detail)).toHaveLength(2)
      calendar.unmount()

      const mail = row(account('imap', { status: 'auth_failed', statusDetail: 'Login refused', calendarStatus: 'auth_failed', calendarStatusDetail: detail }))
      await mail.get('.attention button').trigger('click')
      await flushPromises()
      expect(mail.get('.detail').text()).toBe('The server said: Login refused')
    })

    it('says no why without a detail, and none without an attention line', () => {
      expect(row(account('gmail', { status: 'auth_failed' })).find('.detail').exists()).toBe(false)
      expect(row(account('gmail', { statusDetail: 'an old message', calendarStatusDetail: 'another' })).find('.detail').exists()).toBe(false)
    })

    it('names its button with the account for a screen reader, after the visible words', () => {
      expect(row(account('gmail', { calendarStatus: 'not_granted' })).get('.attention button').attributes('aria-label')).toBe('Allow calendar access for kim@company.example')
      expect(row(account('gmail', { status: 'auth_failed' })).get('.attention button').attributes('aria-label')).toBe('Sign in again for kim@company.example')
      expect(row(account('imap', { status: 'error' })).get('.attention button').attributes('aria-label')).toBe('Server settings for kim@company.example')
    })

    it('says syncing failed for an account whose sync breaks', () => {
      expect(row(account('imap', { status: 'error' })).get('.attention .text').text()).toBe('Syncing failed. New mail is not arriving.')
    })

    it('stays quiet for calendars that are fine or not offered', () => {
      expect(row(account('gmail', { calendarStatus: 'unsupported' })).find('.attention').exists()).toBe(false)
    })
  })

  describe('the More menu per kind of account', () => {
    it('offers Server settings instead of Sign in again for a mail-server account, and the form under the row', async () => {
      const w = row(account('imap'))

      const items = await openMenu(w)
      expect(items.map((item) => item.textContent?.trim())).toEqual(['Rename', 'Server settings', 'Pause syncing', 'Remove account'])
      items[1]!.click()
      await flushPromises()

      const server = w.get('.server')
      expect(server.find('input[type="password"]').exists()).toBe(true)
      expect(server.text()).toContain(NO_UNSUBSCRIBE_ON_IMAP)

      await server.findAll('button').find((b) => b.text() === 'Close')!.trigger('click')
      await flushPromises()
      expect(w.find('.server').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('signs a provider account in again from the menu', async () => {
      const w = row(account('gmail'))
      await choose(w, 'Sign in again')

      expect(requests).toEqual([{ method: 'POST', path: '/api/v1/provider-authorizations', body: { provider: 'google', features: ['mail'], mailAccountId: 'work' } }])
    })

    it('pauses syncing', async () => {
      const w = row(account('gmail'))
      await choose(w, 'Pause syncing')

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/mail-accounts/work', body: { status: 'paused' } }])
    })

    it('offers no pause while the mail does not arrive, as before', async () => {
      const items = await openMenu(row(account('gmail', { status: 'error' })))

      expect(items.map((item) => item.textContent?.trim())).toEqual(['Rename', 'Sign in again', 'Remove account'])
    })

    it('asks before it removes an account, and keeps it on Keep it', async () => {
      const w = row(account('microsoft'))
      await choose(w, 'Remove account')

      const confirm = w.get('[role="alertdialog"]')
      expect(confirm.text()).toContain('Remove kim@company.example?')
      expect(confirm.text()).toContain('Tresso also deletes its access to your Microsoft account.')
      expect(document.activeElement?.textContent?.trim()).toBe('Keep it')
      expect(requests).toEqual([])

      await confirm.findAll('button').find((b) => b.text() === 'Keep it')!.trigger('click')
      await flushPromises()
      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)

      await choose(w, 'Remove account')
      await w.get('[role="alertdialog"]').findAll('button').find((b) => b.text() === 'Remove account')!.trigger('click')
      await flushPromises()
      expect(requests).toEqual([{ method: 'DELETE', path: '/api/v1/mail-accounts/work', body: undefined }])
    })

    it('keeps the focus on Remove account while it removes; a second press removes nothing more, and Keep it waits', async () => {
      let release!: () => void
      hold = new Promise((resolve) => (release = resolve))
      const observer = dropFocusWhenDisabled()
      const w = row(account('microsoft'))
      await choose(w, 'Remove account')
      const question = w.get('[role="alertdialog"]')
      const remove = question.findAll('button').find((b) => b.text() === 'Remove account')!
      const keep = question.findAll('button').find((b) => b.text() === 'Keep it')!
      ;(remove.element as HTMLButtonElement).focus()

      await remove.trigger('click')
      await flushPromises()
      expect(remove.attributes('aria-disabled')).toBe('true')
      expect(remove.attributes('disabled')).toBeUndefined()
      expect(document.activeElement).toBe(remove.element)

      // Too late to keep it, and one removal is under way: both presses do nothing.
      expect(keep.attributes('aria-disabled')).toBe('true')
      await keep.trigger('click')
      await remove.trigger('click')
      await flushPromises()
      expect(w.find('[role="alertdialog"]').exists()).toBe(true)
      expect(requests.filter((r) => r.method === 'DELETE')).toHaveLength(1)
      expect(document.activeElement).toBe(remove.element)

      release()
      await flushPromises()
      observer.disconnect()
    })

    it('sets the typed name and the address apart in what recipients see, and the address in the question to remove', async () => {
      const w = row(account('microsoft'))
      await choose(w, 'Rename')
      await w.get('input[aria-label="Display name"]').setValue('كيم (2)')
      expect(parts(w.get('.recipients').element)).toEqual([
        ['#text', 'Recipients see: '],
        ['BDI', 'كيم (2)'],
        ['#text', ' <'],
        ['BDI', 'kim@company.example'],
        ['#text', '>'],
      ])

      await w.findAll('.rename-actions button').find((b) => b.text() === 'Cancel')!.trigger('click')
      await flushPromises()
      await choose(w, 'Remove account')
      expect(parts(w.get('[role="alertdialog"] strong').element)).toEqual([
        ['#text', 'Remove '],
        ['BDI', 'kim@company.example'],
        ['#text', '?'],
      ])
    })
  })

  describe("the page's one ink button", () => {
    /** The row, with what it tells the page about its Server settings collected in order, as the page hears it. */
    function rowTelling(value: MailAccount): { w: VueWrapper; told: boolean[] } {
      const told: boolean[] = []
      wrapper = mount(AccountCard, { props: { account: value, onServerSettings: (open: boolean) => told.push(open) }, attachTo: document.body, global: inPage() })
      return { w: wrapper, told }
    }

    function saveChanges(w: VueWrapper) {
      return w.get('.server button[type="submit"]')
    }

    it('tells the page when its Server settings open, are used and close, and draws their Save changes as the page says', async () => {
      const { w, told } = rowTelling(account('imap'))
      expect(told).toEqual([])

      await choose(w, 'Server settings')

      expect(told.length).toBeGreaterThan(0)
      expect(told).not.toContain(false)
      // Alone, or the settings used last on the page: their Save changes is the ink button.
      expect(saveChanges(w).classes()).toContain('button-primary')
      await w.setProps({ primarySave: false })
      expect(saveChanges(w).classes()).toContain('button-quiet')
      expect(saveChanges(w).classes()).not.toContain('button-primary')

      // The focus or a click goes back into them: the page hears they are in use again.
      told.length = 0
      w.get<HTMLInputElement>('.server input[type="password"]').element.focus()
      await w.get('.server').trigger('pointerdown')
      expect(told).toEqual([true, true])

      await w.get('.server').findAll('button').find((b) => b.text() === 'Close')!.trigger('click')
      await flushPromises()
      expect(told.slice(-1)).toEqual([false])
    })

    it('tells the page they closed when Rename closes them, and when the row goes while they are open', async () => {
      const renamed = rowTelling(account('imap'))
      await choose(renamed.w, 'Server settings')
      await choose(renamed.w, 'Rename')
      expect(renamed.w.find('.server').exists()).toBe(false)
      expect(renamed.told.slice(-1)).toEqual([false])
      renamed.w.unmount()

      const gone = rowTelling(account('imap'))
      await choose(gone.w, 'Server settings')
      gone.told.length = 0
      gone.w.unmount()
      wrapper = null
      expect(gone.told).toEqual([false])
    })

    it('says nothing to the page about Server settings it never opened', async () => {
      const { w, told } = rowTelling(account('imap'))
      await choose(w, 'Pause syncing')
      w.unmount()
      wrapper = null

      expect(told).toEqual([])
    })
  })

  describe('unsaved changes in the Server settings', () => {
    /** Lets the turns of a save play out: the form's checks, the request, and what follows its answer. */
    async function settle(): Promise<void> {
      for (let i = 0; i < 5; i++) {
        await flushPromises()
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }

    /** A mail-server row with its Server settings open and a new name typed there. */
    async function editing(): Promise<VueWrapper> {
      const w = row(account('imap'))
      await choose(w, 'Server settings')
      await w.get('.server input').setValue('Kim at work')
      return w
    }

    function closeButton(w: VueWrapper) {
      return w.get('.server-head').findAll('button').find((b) => b.text() === 'Close')!
    }

    it('asks before Close throws them away: Keep editing keeps them, Discard changes closes', async () => {
      const w = await editing()
      ;(closeButton(w).element as HTMLButtonElement).focus()
      await closeButton(w).trigger('click')
      await flushPromises()

      const question = w.get('[role="alertdialog"]')
      expect(question.text()).toContain('Discard your changes to kim@company.example?')
      expect(question.text()).toContain('They were not saved.')
      expect(document.activeElement?.textContent?.trim()).toBe('Keep editing')
      expect(w.find('.server').exists()).toBe(true)

      await answer(w, 'Keep editing')
      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect((w.get('.server input').element as HTMLInputElement).value).toBe('Kim at work')
      expect(document.activeElement).toBe(closeButton(w).element)

      await closeButton(w).trigger('click')
      await flushPromises()
      await answer(w, 'Discard changes')
      expect(w.find('.server').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
      expect(requests).toEqual([])
    })

    it('closes at once when nothing was typed', async () => {
      const w = row(account('imap'))
      await choose(w, 'Server settings')

      await closeButton(w).trigger('click')
      await flushPromises()

      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect(w.find('.server').exists()).toBe(false)
    })

    it('asks before Rename closes them, and on Keep editing gives the focus back to More', async () => {
      const w = await editing()
      await choose(w, 'Rename')

      expect(w.get('[role="alertdialog"]').text()).toContain('Discard your changes to kim@company.example?')
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      await answer(w, 'Keep editing')
      expect(w.find('.server').exists()).toBe(true)
      expect(document.activeElement).toBe(moreButton(w).element)

      await choose(w, 'Rename')
      await answer(w, 'Discard changes')
      expect(w.find('.server').exists()).toBe(false)
      const name = w.get<HTMLInputElement>('input[aria-label="Display name"]')
      expect(name.element.value).toBe('Kim Visser')
      expect(document.activeElement).toBe(name.element)
    })

    it('asks before Remove account closes them, and goes on to its own question on Discard changes', async () => {
      const w = await editing()
      await choose(w, 'Remove account')

      expect(w.findAll('[role="alertdialog"]')).toHaveLength(1)
      expect(w.get('[role="alertdialog"]').text()).toContain('Discard your changes to kim@company.example?')
      await answer(w, 'Discard changes')

      expect(w.find('.server').exists()).toBe(false)
      expect(w.get('[role="alertdialog"]').text()).toContain('Remove kim@company.example?')
      expect(document.activeElement?.textContent?.trim()).toBe('Keep it')
      expect(requests).toEqual([])
    })

    it('lets Close wait for a save on its way, and close without a question once it saved them', async () => {
      let release!: () => void
      hold = new Promise((resolve) => (release = resolve))
      const w = await editing()
      // The form checks its fields over a few turns before the save starts.
      await w.get('.server form').trigger('submit')
      await settle()
      expect(requests.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ displayName: 'Kim at work' }])

      await closeButton(w).trigger('click')
      await settle()
      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect(w.find('.server').exists()).toBe(true)

      release()
      await settle()
      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect(w.find('.server').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('closes them on Discard changes after Close, also when the attention line was pressed while the question was open', async () => {
      const w = row(account('imap', { status: 'auth_failed', statusDetail: 'Login refused' }))
      await w.get('.attention button').trigger('click')
      await settle()
      await w.get('.server input').setValue('Kim at work')
      await closeButton(w).trigger('click')
      await settle()
      expect(w.find('[role="alertdialog"]').exists()).toBe(true)

      // The attention line's Server settings does not take them away, so it waits on nothing and replaces nothing.
      await w.get('.attention button').trigger('click')
      await settle()
      await answer(w, 'Discard changes')
      await settle()

      expect(w.find('.server').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('lets only the action asked for last go ahead when several wait on the same question', async () => {
      const w = await editing()
      await choose(w, 'Rename')
      expect(w.find('[role="alertdialog"]').exists()).toBe(true)
      await closeButton(w).trigger('click')
      await settle()

      await answer(w, 'Discard changes')
      await settle()

      // Close was asked for last: the settings close, and no name field opens.
      expect(w.find('.server').exists()).toBe(false)
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('names them for the account, and describes their Close, Save changes and Undo changes with that name', async () => {
      const w = row(account('imap'))
      await choose(w, 'Server settings')

      const region = w.get('section.server')
      const title = document.getElementById(region.attributes('aria-labelledby')!)!
      expect(title.textContent?.trim()).toBe('Server settings for kim@company.example')
      expect(title.querySelector('bdi')?.textContent).toBe('kim@company.example')
      const describedBy = ['Close', 'Save changes', 'Undo changes'].map((label) => region.findAll('button').find((button) => button.text() === label)!.attributes('aria-describedby'))
      expect(describedBy).toEqual([title.id, title.id, title.id])
    })
  })

  describe('a changed name', () => {
    /** The row with Rename open and another name typed in its field. */
    async function changedName(value: MailAccount): Promise<{ w: VueWrapper; field: ReturnType<VueWrapper['get']> }> {
      const w = row(value)
      await choose(w, 'Rename')
      const field = w.get('input[aria-label="Display name"]')
      await field.setValue('Kim at work')
      return { w, field }
    }

    it('asks before the attention line opens the server settings over it: Keep editing keeps it, Discard changes opens them', async () => {
      const { w, field } = await changedName(account('imap', { status: 'auth_failed', statusDetail: 'Login refused' }))

      await w.get('.attention button').trigger('click')
      await flushPromises()

      const question = w.get('[role="alertdialog"]')
      expect(question.text()).toContain('Discard your changes to kim@company.example?')
      expect(question.text()).toContain('They were not saved.')
      expect(document.activeElement?.textContent?.trim()).toBe('Keep editing')
      expect(w.find('.server').exists()).toBe(false)

      await answer(w, 'Keep editing')
      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect((field.element as HTMLInputElement).value).toBe('Kim at work')

      await w.get('.attention button').trigger('click')
      await flushPromises()
      await answer(w, 'Discard changes')
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      expect(w.get('.title').text()).toBe('Kim Visser')
      expect(document.activeElement?.closest('.server')).not.toBeNull()
      expect(requests).toEqual([])
    })

    it('asks before the attention line leaves for the provider over it, and signs in only once it may go', async () => {
      const { w } = await changedName(account('gmail', { status: 'auth_failed' }))

      await w.get('.attention button').trigger('click')
      await flushPromises()
      expect(w.get('[role="alertdialog"]').text()).toContain('Discard your changes to kim@company.example?')
      expect(requests).toEqual([])

      await answer(w, 'Discard changes')
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      expect(requests).toEqual([{ method: 'POST', path: '/api/v1/provider-authorizations', body: { provider: 'google', features: ['mail'], mailAccountId: 'work' } }])
    })

    it('lets the attention line go ahead at once when the name typed is the same', async () => {
      const w = row(account('imap', { status: 'auth_failed', statusDetail: 'Login refused' }))
      await choose(w, 'Rename')
      await w.get('input[aria-label="Display name"]').setValue('  Kim Visser ')

      await w.get('.attention button').trigger('click')
      await flushPromises()

      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect(w.find('.server').exists()).toBe(true)
    })

    it('counts as unsaved, and goes without a question only on Cancel and Escape, which the user pressed', async () => {
      const { w, field } = await changedName(account('microsoft'))
      expect(hasUnsavedChanges()).toBe(true)
      // No other way out while it is typed: the More menu makes room for Save and Cancel.
      expect(w.find('button[aria-haspopup="menu"]').exists()).toBe(false)

      await field.trigger('keydown', { key: 'Escape' })
      await flushPromises()
      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      expect(hasUnsavedChanges()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)

      await choose(w, 'Rename')
      await w.get('input[aria-label="Display name"]').setValue('Kim at work')
      await w.findAll('button').find((b) => b.text() === 'Cancel')!.trigger('click')
      await flushPromises()
      expect(w.find('[role="alertdialog"]').exists()).toBe(false)
      expect(w.get('.title').text()).toBe('Kim Visser')
      expect(hasUnsavedChanges()).toBe(false)
      expect(requests).toEqual([])
    })
  })

  describe('rename', () => {
    async function renaming(): Promise<{ w: VueWrapper; field: ReturnType<VueWrapper['get']> }> {
      const w = row(account('microsoft'))
      await choose(w, 'Rename')
      return { w, field: w.get('input[aria-label="Display name"]') }
    }

    it('saves on Enter and returns to the row with the focus on More', async () => {
      const { w, field } = await renaming()
      await field.setValue('Kim at work')
      await field.trigger('keydown', { key: 'Enter' })
      await flushPromises()

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/mail-accounts/work', body: { displayName: 'Kim at work' } }])
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('reads only while the name is saved, with what recipients see beside the field and not in it', async () => {
      let release!: () => void
      hold = new Promise((resolve) => (release = resolve))
      const { w, field } = await renaming()
      await field.setValue('Kim at work')
      expect(field.attributes('readonly')).toBeUndefined()
      await field.trigger('keydown', { key: 'Enter' })

      expect(field.attributes('readonly')).toBeDefined()
      expect(w.get('.recipients').text()).toBe('Recipients see: Kim at work <kim@company.example>')
      expect(field.element.parentElement).toBe(w.get('.recipients').element.parentElement)
      // Busy, never disabled, so the focus stays: aria-disabled while the name saves.
      expect(w.findAll('.rename-actions button').map((button) => [button.text(), button.attributes('aria-disabled'), button.attributes('disabled')])).toEqual([
        ['Save', 'true', undefined],
        ['Cancel', 'true', undefined],
      ])

      release()
      await flushPromises()
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
    })

    it('keeps the focus on Save while the name saves, and Save, Cancel and Escape do nothing meanwhile', async () => {
      let release!: () => void
      hold = new Promise((resolve) => (release = resolve))
      const observer = dropFocusWhenDisabled()
      const { w, field } = await renaming()
      await field.setValue('Kim at work')
      const save = w.findAll('.rename-actions button').find((b) => b.text() === 'Save')!
      ;(save.element as HTMLButtonElement).focus()

      await save.trigger('click')
      await flushPromises()
      expect(save.attributes('aria-disabled')).toBe('true')
      expect(save.attributes('disabled')).toBeUndefined()
      expect(document.activeElement).toBe(save.element)

      await save.trigger('click')
      await w.findAll('.rename-actions button').find((b) => b.text() === 'Cancel')!.trigger('click')
      await field.trigger('keydown', { key: 'Escape' })
      await flushPromises()
      expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(true)
      expect(document.activeElement).toBe(save.element)

      release()
      await flushPromises()
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
      observer.disconnect()
    })

    it('saves with Save too', async () => {
      const { w, field } = await renaming()
      await field.setValue('Kim at work')
      await w.findAll('button').find((b) => b.text() === 'Save')!.trigger('click')
      await flushPromises()

      expect(requests.filter((r) => r.method === 'PATCH')[0]?.body).toEqual({ displayName: 'Kim at work' })
    })

    it('cancels on Escape without saving, and gives the focus back to More', async () => {
      const { w, field } = await renaming()
      await field.setValue('Something else')
      await field.trigger('keydown', { key: 'Escape' })
      await flushPromises()

      expect(requests).toEqual([])
      expect(w.get('.title').text()).toBe('Kim Visser')
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('refuses an empty name with the usual message', async () => {
      const { w, field } = await renaming()
      await field.setValue('   ')
      await field.trigger('keydown', { key: 'Enter' })
      await flushPromises()

      expect(requests).toEqual([])
      expect(field.attributes('aria-invalid')).toBe('true')
      expect(w.text()).toContain('Enter the name people see.')
    })

    it('says why saving failed and stays in the field', async () => {
      patchStatus = 500
      const { w, field } = await renaming()
      await field.setValue('Kim at work')
      await field.trigger('keydown', { key: 'Enter' })
      await flushPromises()

      expect(w.text()).toContain('The server refused the change.')
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(true)
    })

    it('gives the focus back to the field, with the name kept, when saving from Save fails', async () => {
      patchStatus = 500
      const { w, field } = await renaming()
      await field.setValue('Kim at work')
      const save = w.findAll('button').find((b) => b.text() === 'Save')!
      ;(save.element as HTMLButtonElement).focus()
      await save.trigger('click')
      await flushPromises()

      expect(w.text()).toContain('The server refused the change.')
      expect(document.activeElement).toBe(field.element)
      expect((field.element as HTMLInputElement).value).toBe('Kim at work')
    })

    it('saves nothing for the same name with spaces around it, and returns to the row', async () => {
      const { w, field } = await renaming()
      await field.setValue('  Kim Visser  ')
      await field.trigger('keydown', { key: 'Enter' })
      await flushPromises()

      expect(requests).toEqual([])
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      expect(document.activeElement).toBe(moreButton(w).element)
    })

    it('leaves without typing through Cancel, for a pointer', async () => {
      const { w } = await renaming()
      await w.findAll('button').find((b) => b.text() === 'Cancel')!.trigger('click')
      await flushPromises()

      expect(requests).toEqual([])
      expect(w.get('.title').text()).toBe('Kim Visser')
      expect(document.activeElement).toBe(moreButton(w).element)
    })
  })

  describe('while a request runs', () => {
    it('starts nothing else from the menu: no second pause, no rename', async () => {
      let release!: () => void
      hold = new Promise((resolve) => (release = resolve))
      const w = row(account('gmail'))
      await choose(w, 'Pause syncing')
      await choose(w, 'Pause syncing')
      await choose(w, 'Rename')

      expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(false)
      // The swallowed choice hands the focus back to More, not to the page.
      expect(document.activeElement).toBe(moreButton(w).element)

      release()
      await flushPromises()
      expect(w.get('.visually-hidden[role="status"]').text()).toBe('Syncing paused.')
      await choose(w, 'Rename')
      expect(w.find('input[aria-label="Display name"]').exists()).toBe(true)
    })
  })

  describe('failures', () => {
    it('says why pausing failed', async () => {
      patchStatus = 500
      const w = row(account('gmail'))
      await choose(w, 'Pause syncing')

      expect(w.get('p.form-error[role="alert"]').text()).toBe('The server refused the change.')
      expect(w.get('.visually-hidden[role="status"]').text()).toBe('')
    })

    it('says why removing failed, and keeps the question open', async () => {
      deleteStatus = 500
      const w = row(account('gmail'))
      await choose(w, 'Remove account')
      await w.get('[role="alertdialog"]').findAll('button').find((b) => b.text() === 'Remove account')!.trigger('click')
      await flushPromises()

      expect(w.get('p.form-error[role="alert"]').text()).toBe('The account could not be removed.')
      expect(w.find('[role="alertdialog"]').exists()).toBe(true)
    })
  })

  describe('the synced time', () => {
    it('reads the clock again when the page becomes visible, so last night reads as yesterday', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 10, 27, 15, 0))
      const w = row(account('gmail', { lastSyncedAt: new Date(2026, 10, 27, 13, 1).toISOString() }))
      expect(w.get('.meta').text()).toBe('Synced 13:01')

      vi.setSystemTime(new Date(2026, 10, 28, 9, 0))
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      await w.vm.$nextTick()

      expect(w.get('.meta').text()).toBe('Synced Fri 13:01')
    })

    it('stops listening once the row is gone', () => {
      const removed = vi.spyOn(document, 'removeEventListener')
      const w = row(account('gmail'))
      w.unmount()
      wrapper = null

      expect(removed.mock.calls.some(([type]) => type === 'visibilitychange')).toBe(true)
      removed.mockRestore()
    })
  })

  it('takes the mark from the provider type, never from the name or address', () => {
    const dressedUp = row(account('imap', { displayName: 'Google', emailAddress: 'kim@gmail.com' }))
    expect(dressedUp.get('.provider-mark').classes()).toContain('mail')
    dressedUp.unmount()

    const gmail = row(account('gmail', { displayName: 'Microsoft', emailAddress: 'kim@outlook.com' }))
    expect(gmail.get('.provider-mark').classes()).toContain('google')
  })
})
