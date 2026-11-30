import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { useAccountsStore } from '@/stores/accounts'
import { useAuthStore } from '@/stores/auth'
import { useChatsStore } from '@/stores/chats'
import { useWhatsAppRelayStore } from '@/stores/whatsappRelay'
import SettingsAccountsView from '../SettingsAccountsView.vue'

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('SettingsAccountsView', () => {
  const requests: { method: string; path: string; body: unknown }[] = []
  let connectError: string | null
  let answer: Record<string, unknown>
  let accounts: unknown[]

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    connectError = null
    answer = {}
    accounts = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        requests.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined })
        if (url.pathname === '/api/v1/provider-connections' && method === 'POST') {
          return Response.json({
            provider: 'microsoft',
            connected: connectError === null ? 'acc-m' : null,
            grant: null,
            connectError,
            requested: ['mail'],
            missing: [],
            existing: false,
            approvalUrl: null,
            ...answer,
          })
        }
        if (url.pathname === '/api/v1/mail-accounts') {
          return Response.json(accounts)
        }
        if (url.pathname.startsWith('/api/v1/mail-accounts/') && method === 'DELETE') {
          return new Response(null, { status: 204 })
        }
        return Response.json({ detail: 'Unexpected request' }, { status: 500 })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })

  async function mountView(path: string, attach = false) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/accounts', name: 'settings-accounts', component: SettingsAccountsView },
        { path: '/settings/accounts/new', name: 'settings-accounts-new', component: { template: '<div />' } },
        { path: '/settings/accounts/import/:importId?', name: 'settings-accounts-import', component: { template: '<div />' } },
        { path: '/settings/whatsapp', name: 'settings-whatsapp', component: { template: '<div />' } },
        { path: '/settings/whatsapp/connect', name: 'settings-whatsapp-connect', component: { template: '<div />' } },
      ],
    })
    await router.push(path)
    await router.isReady()

    // In its route, as in the app: an account's open Server settings ask before the page is left.
    const wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, ...(attach ? { attachTo: document.body } : {}) })
    return Object.assign(wrapper, { router })
  }

  const KIM = { id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', emailAddress: 'kim@company.example', displayName: 'Kim', provider: 'imap', status: 'active', statusDetail: null, username: 'kim', imap: { host: 'imap.company.example', port: 993, security: 'tls' }, smtp: { host: 'smtp.company.example', port: 465, security: 'tls' }, calendarUrl: null, calendarStatus: 'unknown', calendarStatusDetail: null, lastSyncedAt: null, createdAt: '2026-10-19T08:00:00+00:00', defaultSignatureId: null }

  it('has one heading, one sentence and the two ways to add accounts, the second the only ink button', async () => {
    const wrapper = await mountView('/settings/accounts')
    await settle()

    expect(wrapper.findAll('h1, h2, h3').map((h) => h.text())).toEqual(['Accounts'])
    expect(wrapper.get('h2').text()).toBe('Accounts')
    expect(wrapper.get('header p').text()).toBe('Mail stays with your provider. Sign-ins are stored encrypted.')
    expect(wrapper.text()).not.toContain('mail account.')
    const links = wrapper.findAll('header a')
    expect(links.map((a) => a.text())).toEqual(['Add several', 'Add account'])
    expect(links[0]!.attributes('href')).toBe('/settings/accounts/import')
    expect(links[0]!.classes()).toContain('button-quiet')
    expect(links[1]!.attributes('href')).toBe('/settings/accounts/new')
    expect(links[1]!.classes()).toContain('button-primary')
    expect(wrapper.findAll('.button-primary')).toHaveLength(1)
  })

  it('says there are no accounts yet, without an empty card', async () => {
    const wrapper = await mountView('/settings/accounts')
    await settle()

    expect(wrapper.get('p.state').text()).toBe('No mail accounts yet. Add one to see your mail in Tresso.')
    expect(wrapper.find('[role="list"]').exists()).toBe(false)
  })

  it('puts the accounts in one list', async () => {
    accounts = [KIM, { ...KIM, id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c', emailAddress: 'kim@home.example' }]
    const wrapper = await mountView('/settings/accounts')
    await settle()

    const lists = wrapper.findAll('[role="list"]')
    expect(lists).toHaveLength(1)
    expect(lists[0]!.attributes('aria-label')).toBe('Accounts')
    expect(lists[0]!.find(`#account-${KIM.id}`).exists()).toBe(true)
    expect(lists[0]!.find('#account-0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c').exists()).toBe(true)
  })

  describe('the one ink button while Server settings are open', () => {
    type View = Awaited<ReturnType<typeof mountView>>
    const HOME = { ...KIM, id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c', emailAddress: 'kim@home.example' }

    /** Chooses Server settings in an account's More menu (the menu is on the body). */
    async function openServerSettings(wrapper: View, accountId: string): Promise<void> {
      await wrapper.get(`#account-${accountId} button[aria-haspopup="menu"]`).trigger('click')
      await flushPromises()
      const item = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent?.trim() === 'Server settings')
      expect(item, 'the menu item Server settings').toBeDefined()
      item!.click()
      await settle()
    }

    async function closeServerSettings(wrapper: View, accountId: string): Promise<void> {
      await wrapper.get(`#account-${accountId} .server`).findAll('button').find((button) => button.text() === 'Close')!.trigger('click')
      await settle()
    }

    /** The words of every ink button on the page. */
    function inkButtons(wrapper: View): string[] {
      return wrapper.findAll('.button-primary').map((button) => button.text())
    }

    function addAccount(wrapper: View) {
      return wrapper.findAll('header a').find((link) => link.text() === 'Add account')!
    }

    function saveChanges(wrapper: View, accountId: string) {
      return wrapper.get(`#account-${accountId} .server button[type="submit"]`)
    }

    it('gives it to Save changes while the settings are open, with Add account quiet until they close', async () => {
      accounts = [KIM]
      const wrapper = await mountView('/settings/accounts', true)
      await settle()
      expect(inkButtons(wrapper)).toEqual(['Add account'])

      await openServerSettings(wrapper, KIM.id)

      expect(inkButtons(wrapper)).toEqual(['Save changes'])
      expect(addAccount(wrapper).classes()).toContain('button-quiet')
      expect(addAccount(wrapper).classes()).not.toContain('button-primary')

      await closeServerSettings(wrapper, KIM.id)

      expect(inkButtons(wrapper)).toEqual(['Add account'])
      expect(addAccount(wrapper).classes()).not.toContain('button-quiet')
      wrapper.unmount()
    })

    it('gives it to the Save changes of the settings used last when two accounts have theirs open', async () => {
      accounts = [KIM, HOME]
      const wrapper = await mountView('/settings/accounts', true)
      await settle()

      await openServerSettings(wrapper, KIM.id)
      await openServerSettings(wrapper, HOME.id)

      // Opened last: the home account's Save changes is the one ink button; the work account's is quiet, and there.
      expect(inkButtons(wrapper)).toEqual(['Save changes'])
      expect(saveChanges(wrapper, HOME.id).classes()).toContain('button-primary')
      expect(saveChanges(wrapper, KIM.id).classes()).toContain('button-quiet')
      // A screen reader tells them apart: each region, and each Save changes, names its account.
      const titleOf = (id: string) => document.getElementById(wrapper.get(`#account-${id} section.server`).attributes('aria-labelledby')!)!.textContent?.trim()
      expect([titleOf(KIM.id), titleOf(HOME.id)]).toEqual(['Server settings for kim@company.example', 'Server settings for kim@home.example'])
      expect(document.getElementById(saveChanges(wrapper, HOME.id).attributes('aria-describedby')!)?.textContent?.trim()).toBe('Server settings for kim@home.example')

      // Back in the work account's settings: its Save changes takes the ink.
      wrapper.get<HTMLInputElement>(`#account-${KIM.id} .server input[type="password"]`).element.focus()
      await settle()
      expect(inkButtons(wrapper)).toEqual(['Save changes'])
      expect(saveChanges(wrapper, KIM.id).classes()).toContain('button-primary')
      expect(saveChanges(wrapper, HOME.id).classes()).toContain('button-quiet')

      // Closed, the ink goes to the settings still open, and with none open back to Add account.
      await closeServerSettings(wrapper, KIM.id)
      expect(inkButtons(wrapper)).toEqual(['Save changes'])
      expect(saveChanges(wrapper, HOME.id).classes()).toContain('button-primary')
      await closeServerSettings(wrapper, HOME.id)
      expect(inkButtons(wrapper)).toEqual(['Add account'])
      wrapper.unmount()
    })
  })

  describe('unsaved changes in an account', () => {
    type View = Awaited<ReturnType<typeof mountView>>

    /** Opens the account's Server settings from its More menu and types a new name there. */
    async function editing(wrapper: View): Promise<void> {
      await wrapper.get(`#account-${KIM.id} button[aria-haspopup="menu"]`).trigger('click')
      await flushPromises()
      ;[...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent?.trim() === 'Server settings')!.click()
      await settle()
      await wrapper.get(`#account-${KIM.id} .server input`).setValue('Kim at work')
    }

    function nameField(wrapper: View): HTMLInputElement {
      return wrapper.get<HTMLInputElement>(`#account-${KIM.id} .server input`).element
    }

    it('asks before the page is left: Keep editing stays with them, Discard changes leaves', async () => {
      accounts = [KIM]
      const wrapper = await mountView('/settings/accounts', true)
      await settle()
      await editing(wrapper)

      const staying = wrapper.router.push('/settings/accounts/new')
      await settle()
      const question = wrapper.get(`#account-${KIM.id} [role="alertdialog"]`)
      expect(question.text()).toContain('Discard your changes to kim@company.example?')
      expect(wrapper.router.currentRoute.value.path).toBe('/settings/accounts')

      await question.findAll('button').find((button) => button.text() === 'Keep editing')!.trigger('click')
      await staying
      await settle()
      expect(wrapper.router.currentRoute.value.path).toBe('/settings/accounts')
      expect(nameField(wrapper).value).toBe('Kim at work')

      const leaving = wrapper.router.push('/settings/accounts/new')
      await settle()
      await wrapper.get(`#account-${KIM.id} [role="alertdialog"]`).findAll('button').find((button) => button.text() === 'Discard changes')!.trigger('click')
      await leaving
      expect(wrapper.router.currentRoute.value.path).toBe('/settings/accounts/new')
      wrapper.unmount()
    })

    it('asks before the page is left with a changed name: Keep editing stays with it, Discard changes leaves', async () => {
      accounts = [KIM]
      const wrapper = await mountView('/settings/accounts', true)
      await settle()
      await wrapper.get(`#account-${KIM.id} button[aria-haspopup="menu"]`).trigger('click')
      await flushPromises()
      ;[...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent?.trim() === 'Rename')!.click()
      await settle()
      const name = wrapper.get<HTMLInputElement>(`#account-${KIM.id} input[aria-label="Display name"]`)
      await name.setValue('Kim at work')

      const staying = wrapper.router.push('/settings/accounts/new')
      await settle()
      const question = wrapper.get(`#account-${KIM.id} [role="alertdialog"]`)
      expect(question.text()).toContain('Discard your changes to kim@company.example?')
      await question.findAll('button').find((button) => button.text() === 'Keep editing')!.trigger('click')
      await staying
      await settle()
      expect(wrapper.router.currentRoute.value.path).toBe('/settings/accounts')
      expect(name.element.value).toBe('Kim at work')

      const leaving = wrapper.router.push('/settings/accounts/new')
      await settle()
      await wrapper.get(`#account-${KIM.id} [role="alertdialog"]`).findAll('button').find((button) => button.text() === 'Discard changes')!.trigger('click')
      await leaving
      expect(wrapper.router.currentRoute.value.path).toBe('/settings/accounts/new')
      wrapper.unmount()
    })

    it('keeps them when the page reads the accounts again, as it does after a sync', async () => {
      accounts = [KIM]
      const wrapper = await mountView('/settings/accounts', true)
      await settle()
      await editing(wrapper)

      // A sync changed the account's status: the page reads the accounts again, and every account is a new copy.
      accounts = [{ ...KIM, status: 'error', statusDetail: 'Login refused' }]
      await useAccountsStore().load()
      await settle()

      expect(nameField(wrapper).value).toBe('Kim at work')
      expect(wrapper.get(`#account-${KIM.id} .attention`).text()).toContain('Syncing failed')
      wrapper.unmount()
    })
  })

  describe('removing an account', () => {
    type View = Awaited<ReturnType<typeof mountView>>
    const HOME = { ...KIM, id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c', emailAddress: 'kim@home.example' }
    const SHOP = { ...KIM, id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d', emailAddress: 'kim@shop.example' }

    function moreOf(wrapper: View, id: string) {
      return wrapper.get(`#account-${id} button[aria-haspopup="menu"]`)
    }

    /** Removes an account through its More menu and its question, with the focus on Remove account as a keyboard leaves it. */
    async function remove(wrapper: View, id: string): Promise<void> {
      await moreOf(wrapper, id).trigger('click')
      await flushPromises()
      ;[...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent?.trim() === 'Remove account')!.click()
      await settle()
      const confirm = wrapper.get(`#account-${id} [role="alertdialog"]`).findAll('button').find((button) => button.text() === 'Remove account')!
      ;(confirm.element as HTMLButtonElement).focus()
      await confirm.trigger('click')
      await settle()
    }

    function status(wrapper: View): string {
      return wrapper.get('section.accounts > p.visually-hidden[role="status"]').text()
    }

    it('says it was removed, and moves the focus to the next account, else the one before it, else Add account', async () => {
      accounts = [KIM, HOME, SHOP]
      const wrapper = await mountView('/settings/accounts', true)
      await settle()

      await remove(wrapper, HOME.id)
      expect(wrapper.find(`#account-${HOME.id}`).exists()).toBe(false)
      expect(status(wrapper)).toBe('Removed.')
      expect(document.activeElement).toBe(moreOf(wrapper, SHOP.id).element)

      // The last one goes: the one before it takes the focus.
      await remove(wrapper, SHOP.id)
      expect(status(wrapper)).toBe('Removed.')
      expect(document.activeElement).toBe(moreOf(wrapper, KIM.id).element)

      // None left: Add account takes it.
      await remove(wrapper, KIM.id)
      expect(status(wrapper)).toBe('Removed.')
      expect(document.activeElement?.textContent?.trim()).toBe('Add account')
      expect(requests.filter((request) => request.method === 'DELETE').map((request) => request.path)).toEqual([HOME, SHOP, KIM].map((account) => `/api/v1/mail-accounts/${account.id}`))
      wrapper.unmount()
    })
  })

  it('shows no WhatsApp row where WhatsApp is not turned on and no Mac relays it', async () => {
    const wrapper = await mountView('/settings/accounts')
    await settle()

    expect(wrapper.find('[aria-label="WhatsApp"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('WhatsApp')
  })

  it('offers to connect WhatsApp on a Mac where it is turned on but not connected', async () => {
    const whatsapp = useWhatsAppRelayStore()
    whatsapp.available = true
    whatsapp.configLoaded = true
    const wrapper = await mountView('/settings/accounts')
    await settle()

    const row = wrapper.get('[role="listitem"][aria-label="WhatsApp"]')
    expect(row.find('.provider-mark.whatsapp').exists()).toBe(true)
    expect(row.find('.wa-mark').exists()).toBe(false)
    expect(row.get('.title').text()).toBe('WhatsApp')
    expect(row.get('.line').text()).toBe('Chats next to your mail, on this Mac.')
    const action = row.get('.action a')
    expect(action.text()).toBe('Connect WhatsApp')
    expect(action.attributes('href')).toBe('/settings/whatsapp/connect')
    expect(row.findAll('a')).toHaveLength(1)
  })

  it('puts WhatsApp as the last row of the accounts card, under a hairline', async () => {
    accounts = [KIM]
    useWhatsAppRelayStore().available = true
    const wrapper = await mountView('/settings/accounts')
    await settle()

    const lists = wrapper.findAll('[role="list"]')
    expect(lists).toHaveLength(1)
    const rows = lists[0]!.element.children
    expect(rows).toHaveLength(2)
    expect(rows[0]!.id).toBe(`account-${KIM.id}`)
    expect(rows[1]!.getAttribute('aria-label')).toBe('WhatsApp')
    expect(rows[1]!.getAttribute('role')).toBe('listitem')
    expect(rows[1]!.classList.contains('after-accounts')).toBe(true)
  })

  it('holds only the WhatsApp row, under the sentence about no accounts, while there are no mail accounts', async () => {
    useWhatsAppRelayStore().available = true
    const wrapper = await mountView('/settings/accounts')
    await settle()

    const list = wrapper.get('[role="list"][aria-label="Accounts"]')
    expect(list.element.children).toHaveLength(1)
    expect(list.get('[role="listitem"]').attributes('aria-label')).toBe('WhatsApp')
    expect(list.get('[role="listitem"]').classes()).not.toContain('after-accounts')
    const empty = wrapper.get('p.state')
    expect(empty.text()).toBe('No mail accounts yet. Add one to see your mail in Tresso.')
    expect(empty.element.compareDocumentPosition(list.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('offers no button while it is not yet known whether WhatsApp is connected', async () => {
    useWhatsAppRelayStore().available = true
    const wrapper = await mountView('/settings/accounts')
    await settle()

    const row = wrapper.get('[role="listitem"][aria-label="WhatsApp"]')
    expect(row.find('a').exists()).toBe(false)
  })

  it('shows the linked number and the settings of WhatsApp once it is connected on this Mac', async () => {
    const whatsapp = useWhatsAppRelayStore()
    whatsapp.available = true
    whatsapp.configLoaded = true
    whatsapp.config = { mode: 'local' } as never
    whatsapp.identity = { number: '31698765432', name: null }
    const wrapper = await mountView('/settings/accounts')
    await settle()

    const row = wrapper.get('[role="listitem"][aria-label="WhatsApp"]')
    expect(row.find('.provider-mark.whatsapp').exists()).toBe(true)
    expect(row.find('.wa-mark').exists()).toBe(false)
    expect(row.get('.line').text()).toMatch(/^\+31.*, via this Mac$/)
    const action = row.get('.action a')
    expect(action.text()).toBe('Settings')
    expect(action.attributes('href')).toBe('/settings/whatsapp')
  })

  it('shows the WhatsApp row in the browser while a Mac relays the chats', async () => {
    useChatsStore().serverAccount = { id: 'wa-1', address: '31698765432', relayDeviceId: 'mac-1', relayDeviceName: 'Kim\'s MacBook' } as never
    const wrapper = await mountView('/settings/accounts')
    await settle()

    const row = wrapper.get('[role="listitem"][aria-label="WhatsApp"]')
    expect(row.find('.provider-mark.whatsapp').exists()).toBe(true)
    expect(row.get('.line').text()).toMatch(/, via Kim's MacBook$/)
    expect(row.get('.action a').text()).toBe('Settings')
    expect(row.get('.action a').attributes('href')).toBe('/settings/whatsapp')
  })

  it('opens at the account a link names (#account-<id>), focused, as reconnect_mail_account links to it', async () => {
    const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
    accounts = [
      { id, emailAddress: 'kim@company.example', displayName: 'Kim', provider: 'imap', status: 'auth_failed', statusDetail: 'Login refused', username: 'kim', imap: { host: 'imap.company.example', port: 993, security: 'tls' }, smtp: { host: 'smtp.company.example', port: 465, security: 'tls' }, calendarUrl: null, calendarStatus: 'unknown', calendarStatusDetail: null, lastSyncedAt: null, createdAt: '2026-10-19T08:00:00+00:00', defaultSignatureId: null },
    ]
    const scrolled = vi.fn<() => void>()
    Element.prototype.scrollIntoView = scrolled
    const wrapper = await mountView(`/settings/accounts#account-${id}`, true)
    await settle()

    const card = wrapper.get(`#account-${id}`)
    expect(card.attributes('tabindex')).toBe('-1')
    expect(scrolled).toHaveBeenCalled()
    expect(document.activeElement).toBe(card.element)
    wrapper.unmount()
  })

  it('goes to the account a link names while the page is already open', async () => {
    const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
    accounts = [
      { id, emailAddress: 'kim@company.example', displayName: 'Kim', provider: 'imap', status: 'auth_failed', statusDetail: 'Login refused', username: 'kim', imap: { host: 'imap.company.example', port: 993, security: 'tls' }, smtp: { host: 'smtp.company.example', port: 465, security: 'tls' }, calendarUrl: null, calendarStatus: 'unknown', calendarStatusDetail: null, lastSyncedAt: null, createdAt: '2026-10-19T08:00:00+00:00', defaultSignatureId: null },
    ]
    const scrolled = vi.fn<() => void>()
    Element.prototype.scrollIntoView = scrolled
    const wrapper = await mountView('/settings/accounts', true)
    await settle()
    expect(scrolled).not.toHaveBeenCalled()

    await wrapper.router.push(`/settings/accounts#account-${id}`)
    await settle()

    expect(scrolled).toHaveBeenCalled()
    expect(document.activeElement).toBe(wrapper.get(`#account-${id}`).element)
    wrapper.unmount()
  })

  it('finishes signing in again with its own token, so the user stays signed in to Tresso', async () => {
    const wrapper = await mountView('/settings/accounts?provider=microsoft&state=state-1&code=code-1')
    await settle()

    expect(requests.find((r) => r.path === '/api/v1/provider-connections')?.body).toEqual({ provider: 'microsoft', state: 'state-1', code: 'code-1' })
    expect(wrapper.get('[role="status"]').text()).toBe('Signed in with Microsoft again. The account syncs again.')
    expect(wrapper.router.currentRoute.value.query).toEqual({})
    expect(useAuthStore().isAuthenticated).toBe(true)
  })

  it('does not report success when the calendars were not allowed at the provider', async () => {
    answer = { requested: ['mail', 'calendar'], missing: ['calendar'] }
    const wrapper = await mountView('/settings/accounts?provider=microsoft&state=state-1&code=code-1')
    await settle()

    // Nothing is said politely: the page's own status line stays empty.
    expect(wrapper.findAll('[role="status"]').map((status) => status.text())).toEqual([''])
    expect(wrapper.get('p[role="alert"]').text()).toBe('Calendars were not allowed at Microsoft, so they still do not sync. Mail is not affected.')
  })

  it('says the calendars follow once calendar access was allowed', async () => {
    answer = { requested: ['mail', 'calendar'] }
    const wrapper = await mountView('/settings/accounts?provider=microsoft&state=state-1&code=code-1')
    await settle()

    expect(wrapper.get('[role="status"]').text()).toBe('Signed in with Microsoft. Mail and calendars sync; calendars show up within a minute.')
  })

  it("offers the link for the organization's administrator when the organization has to approve Tresso", async () => {
    const approvalUrl = 'https://login.microsoftonline.com/company.example/adminconsent?client_id=c'
    connectError = 'admin_approval_required'
    answer = { requested: ['mail', 'calendar'], approvalUrl }
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const wrapper = await mountView('/settings/accounts?provider=microsoft&state=state-1&code=code-1')
    await settle()

    expect(wrapper.get('p[role="alert"]').text()).toBe('Your organization has to approve Tresso before you can connect this Microsoft account. Ask your IT team, then try again.')
    expect(wrapper.get('.approval-link .url').text()).toBe(approvalUrl)
    await wrapper.get('.approval-link button').trigger('click')
    await settle()

    expect(writeText).toHaveBeenCalledWith(approvalUrl)
    expect(wrapper.get('.approval-link button').text()).toBe('Copied')
  })

  it('says why signing in again did not work', async () => {
    connectError = 'wrong_account'
    const wrapper = await mountView('/settings/accounts?provider=microsoft&state=state-1&code=code-1')
    await settle()

    expect(wrapper.get('p[role="alert"]').text()).toBe('You signed in with a different Microsoft account than this one. Sign in again with the address of this account.')
  })
})
