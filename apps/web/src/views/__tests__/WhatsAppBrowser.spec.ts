import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { ChatApiError, SqliteMailStore, type SyncedChatAccount } from '@tresso/core'
import { memorySql } from '@tresso/core/testing/sql'
import { isDesktop } from '@/platform/desktop'
import { chatsFromServer } from '@/platform/whatsapp'
import { useAuthStore } from '@/stores/auth'
import { useChatsStore } from '@/stores/chats'
import { useMailStore } from '@/stores/mail'
import { useWhatsAppRelayStore } from '@/stores/whatsappRelay'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { ACCOUNT_ID, FakeChatServer } from '@/stores/__tests__/chatServerFixture'
import { at, DIRECT, GROUP, NOW } from '@/stores/__tests__/chatFixtures'
import appRouter from '@/router'
import MailView from '../MailView.vue'
import SettingsAccountsView from '../SettingsAccountsView.vue'
import SettingsWhatsAppBrowserView from '../SettingsWhatsAppBrowserView.vue'

const fakes = vi.hoisted(() => ({ server: null as unknown }))
vi.mock('@/api/chats', () => ({ useChatApi: () => fakes.server }))

/** What has the focus once every microtask after a change ran: the first moment a frame could be drawn. */
async function atFirstMacrotask(): Promise<Element | null> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  return document.activeElement
}

/**
 * WhatsApp in the browser (app.gettresso.com, the WhatsApp plan's WP11): nothing of the bridge or the relay, and the
 * chats the server holds exactly while the copy has the server's WhatsApp account (a Mac relays them in "All my
 * devices"). Without one nothing of WhatsApp shows and every WhatsApp address leads elsewhere, as before.
 */
describe('WhatsApp in the browser', () => {
  let server: FakeChatServer
  let copy: SqliteMailStore
  let wrapper: VueWrapper | null = null

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    setActivePinia(createPinia())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json([])),
    )
    useAuthStore().tokens = { accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 3_600_000 }
    server = new FakeChatServer()
    fakes.server = server
    copy = await SqliteMailStore.open(await memorySql())
    const mail = useMailStore()
    vi.spyOn(mail, 'currentStore').mockImplementation(() => copy)
    vi.spyOn(mail, 'showMailbox').mockResolvedValue()
    vi.spyOn(mail, 'syncNow').mockResolvedValue()
    mail.ready = true
    mail.synced = true
    mail.confirmed = true
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /** A Mac relays the user's WhatsApp ("All my devices"), and a pull brought it into the copy. */
  async function relayed(account: Partial<SyncedChatAccount> = {}): Promise<void> {
    await server.connect({ deviceId: 'other-device', deviceName: "Kim's MacBook Pro", address: '31698765432', displayName: 'Kim', includeGroups: true, notify: false })
    server.account = { ...server.account!, ...account }
    await server.relayMessages(ACCOUNT_ID, {
      deviceId: 'other-device',
      firstImport: false,
      chats: [
        { jid: DIRECT, name: 'Bram Visser', kind: 'direct' },
        { jid: GROUP, name: 'Family', kind: 'group' },
      ],
      messages: [
        { chatJid: DIRECT, waId: 'S1', fromMe: false, sender: null, text: 'Can you bring the drill?', sentAt: at(-3), media: null },
        { chatJid: GROUP, waId: 'S2', fromMe: false, sender: { id: '31611111111', name: 'Mom' }, text: 'Dinner at 18:00?', sentAt: at(-4), media: null },
      ],
    })
    await server.deliver(copy)
    useMailStore().chatChanges++
    await vi.waitFor(() => expect(useChatsStore().enabled).toBe(true))
    server.calls.length = 0
  }

  it('takes the chats from the server in the browser only, and never turns the bridge on there', async () => {
    expect(isDesktop).toBe(false)
    expect(chatsFromServer).toBe(true)
    const wa = useWhatsAppRelayStore()
    await wa.init()
    expect(wa.available).toBe(false)
    expect(wa.connected).toBe(false)
    const chats = useChatsStore()
    await vi.waitFor(() => expect(chats.serverChecked).toBe(true))
    expect(chats.enabled).toBe(false)
    await relayed()
    expect(chats.enabled).toBe(true)
    expect(wa.available).toBe(false)
  })

  describe('addresses', () => {
    const addresses = [
      ['/settings/whatsapp', 'settings-accounts', 'settings-whatsapp'],
      ['/settings/whatsapp/connect', 'settings-accounts', 'settings-whatsapp'],
      ['/whatsapp', 'unified', 'whatsapp'],
      [`/whatsapp/chat-${DIRECT}`, 'unified', 'whatsapp-chat'],
      [`/chats/chat-${DIRECT}`, 'unified', 'unified-chat'],
    ] as const

    it('lead elsewhere without a WhatsApp account, and open with one (the connect dialog never)', async () => {
      for (const [path, without] of addresses) {
        await appRouter.push(path)
        expect({ path, lands: appRouter.currentRoute.value.name }).toEqual({ path, lands: without })
      }
      await relayed()
      for (const [path, , withAccount] of addresses) {
        await appRouter.push('/settings/accounts')
        await appRouter.push(path)
        expect({ path, lands: appRouter.currentRoute.value.name }).toEqual({ path, lands: withAccount })
      }
    })

    it('wait for the copy to open before they decide', async () => {
      const mail = useMailStore()
      await appRouter.push('/settings/accounts')
      await relayed()
      mail.ready = false
      await vi.waitFor(() => expect(useChatsStore().serverChecked).toBe(false))
      const going = appRouter.push('/whatsapp')
      await flushPromises()
      mail.ready = true
      await going
      expect(appRouter.currentRoute.value.name).toBe('whatsapp')
    })
  })

  describe('the WhatsApp list', () => {
    let router: Router

    beforeEach(() => {
      router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/', name: 'unified', component: MailView },
          { path: '/inbox/:threadId', name: 'unified-thread', component: MailView },
          { path: '/chats/:chatId', name: 'unified-chat', component: MailView },
          { path: '/whatsapp', name: 'whatsapp', component: MailView },
          { path: '/whatsapp/:chatId', name: 'whatsapp-chat', component: MailView },
          { path: '/settings/whatsapp', name: 'settings-whatsapp', component: { template: '<p />' } },
          { path: '/settings/accounts/new', name: 'settings-accounts-new', component: { template: '<p />' } },
          { path: '/calendar', name: 'calendar', component: { template: '<p />' } },
        ],
      })
    })

    async function show(path: string): Promise<VueWrapper> {
      await router.push(path)
      wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router], stubs: { MiniAgenda: true, ReadingPane: true } }, attachTo: document.body })
      await flushPromises()
      return wrapper
    }

    it('lists the chats with the notice while the relaying Mac is offline, and the Channels tabs in the Unified Inbox', async () => {
      await relayed({ relayOnline: false, relayOfflineSince: at(-60) })
      const view = await show('/whatsapp')
      await vi.waitFor(() => expect(view.findAll('.chat-row')).toHaveLength(2))
      expect(view.get('.relay-notice').text()).toMatch(/^Your Mac is offline since \d{1,2}:\d\d(?: [AP]M)?\. New WhatsApp messages show up here once it is back\. Replies wait until then\.$/)

      await router.push('/')
      await flushPromises()
      expect(view.get('[aria-label="Channels"]').text()).toContain('WhatsApp')
      expect(view.findAll('.chat-row').length).toBeGreaterThan(0)
      // The notice is for the WhatsApp tab, not for the mail.
      expect(view.find('.relay-notice').exists()).toBe(false)
      useChatsStore().channel = 'whatsapp'
      await flushPromises()
      expect(view.find('.relay-notice').exists()).toBe(true)
    })

    it('says the notice once while a chat is open: the list keeps it without a live region', async () => {
      await relayed({ relayOnline: false, relayOfflineSince: at(-60) })
      const view = await show(`/whatsapp/chat-${DIRECT}`)
      await vi.waitFor(() => expect(view.findAll('.relay-notice')).toHaveLength(2))
      const [list, pane] = view.findAll('.relay-notice')
      expect(list!.text()).toBe(pane!.text())
      expect(view.findAll('[role="status"].relay-notice')).toHaveLength(1)
      expect(view.get('.chat-pane .relay-notice').attributes('role')).toBe('status')
      expect(view.get('.list-notice').attributes('role')).toBeUndefined()
    })

    it('leads back to the Unified Inbox once the account goes', async () => {
      await relayed()
      const view = await show(`/whatsapp/chat-${DIRECT}`)
      await vi.waitFor(() => expect(view.find('.chat-pane h2').exists()).toBe(true))
      server.removeElsewhere()
      await server.deliver(copy)
      useMailStore().chatChanges++
      await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('unified'))
    })
  })

  describe('Settings', () => {
    const router = appRouter

    async function show(path: string, component: typeof SettingsAccountsView | typeof SettingsWhatsAppBrowserView): Promise<VueWrapper> {
      await router.push(path)
      wrapper = mount(component, { global: { plugins: [router] }, attachTo: document.body })
      await flushPromises()
      return wrapper
    }

    it('shows no WhatsApp card on Accounts without an account, and one that opens its settings with one', async () => {
      let view = await show('/settings/accounts', SettingsAccountsView)
      expect(view.find('[role="listitem"][aria-label="WhatsApp"]').exists()).toBe(false)
      expect(view.text()).not.toContain('WhatsApp')
      view.unmount()

      await relayed()
      view = await show('/settings/accounts', SettingsAccountsView)
      const card = view.get('[role="listitem"][aria-label="WhatsApp"]')
      expect(card.text()).toBe("WhatsApp+31698765432, via Kim's MacBook ProSettings")
      expect(card.get('a').attributes('href')).toBe('/settings/whatsapp')
      expect(card.text()).not.toContain('Connect')
    })

    it('shows the connection read only, with no connect, relay, mode or folder controls', async () => {
      await relayed({ linkedAt: at(-3 * 24 * 60) })
      const view = await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      await vi.waitFor(() => expect(view.find('h2').exists()).toBe(true))
      expect(view.get('h2').text()).toBe('WhatsApp')
      expect(view.get('.line').text()).toBe("+31698765432, via Kim's MacBook Pro")
      expect(view.find('.pill').exists()).toBe(false)
      // The real WhatsApp mark, not letters.
      expect(view.get('.header .provider-mark').classes()).toContain('whatsapp')
      expect(view.text()).toContain("WhatsApp is connected through the Tresso app on Kim's MacBook Pro.")
      const rows = view.findAll('.row').map((row) => [row.get('.label').text(), row.get('.value').text()])
      expect(rows).toEqual([
        ['Relaying Mac', "Kim's MacBook Pro, online now"],
        ['On your Mac', 'Running'],
        ['Linked to phone', 'Linked 3 days ago. WhatsApp can ask you to link again.'],
      ])
      expect(view.text()).toContain('Chats to bring inChange this on the Mac that relays WhatsApp.Direct chats and groups')
      // The controls are Notify me and removing the chats from the server.
      expect(view.findAll('button:not([role="switch"])').map((button) => button.text())).toEqual(['Remove WhatsApp from your Tresso server'])
      expect(view.findAll('[role="switch"]').map((control) => control.attributes('id'))).toEqual(['wa-notify'])
      expect(view.findAll('select')).toEqual([])
      expect(view.findAll('input')).toEqual([])
      for (const word of ['Use this Mac instead', 'Change folder', 'Disconnect', 'Connect WhatsApp', 'Where messages live', 'Show how to link', 'Take back in']) {
        expect(view.text()).not.toContain(word)
      }
    })

    it('says when the relaying Mac is offline, and what it last reported', async () => {
      await relayed({ relayOnline: false, relayOfflineSince: at(-120), bridge: 'stopped', link: 'unlinked', includeGroups: false })
      const view = await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      await vi.waitFor(() => expect(view.find('h2').exists()).toBe(true))
      expect(view.get('.pill').text()).toBe('Mac offline')
      const rows = view.findAll('.row').map((row) => row.get('.value').text())
      expect(rows).toEqual(["Kim's MacBook Pro, offline, last heard from 2 hours ago", 'Not running', 'Not linked. Nothing comes in or goes out.'])
      expect(view.text()).toContain('Both are as your Mac last reported them.')
      expect(view.text()).toContain('Direct chats only')
    })

    it('changes Notify me on the server account, and says so when the server refuses', async () => {
      await relayed()
      const view = await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      await vi.waitFor(() => expect(view.find('#wa-notify').exists()).toBe(true))
      const notify = view.get('#wa-notify')
      // The shared switch, named by its row and described by its note.
      expect(view.getComponent(ToggleSwitch).element).toBe(notify.element)
      expect(notify.attributes('role')).toBe('switch')
      expect(notify.attributes('aria-checked')).toBe('false')
      expect(view.get(`#${notify.attributes('aria-labelledby')!}`).text()).toBe('Notify me')
      expect(view.get('label[for="wa-notify"]').text()).toBe('Notify me')
      expect(notify.attributes('aria-describedby')).toBe('wa-notify-note')

      // While the server takes it, the switch shows what the server holds, and is locked: it keeps the focus, says why,
      // and a second press does nothing.
      let answer!: () => void
      server.held.set('updateAccount', new Promise<void>((resolve) => (answer = resolve)))
      ;(notify.element as HTMLButtonElement).focus()
      await notify.trigger('click')
      await flushPromises()
      expect(view.get('#wa-notify').attributes('aria-checked')).toBe('false')
      expect(view.get('#wa-notify').attributes('aria-disabled')).toBe('true')
      expect(view.get('#wa-notify').attributes('disabled')).toBeUndefined()
      expect(document.activeElement).toBe(view.get('#wa-notify').element)
      expect(view.get('#wa-notify').attributes('aria-describedby')).toBe('wa-notify-note wa-saving')
      expect(view.get('#wa-saving').text()).toBe('Your changes are being saved.')
      await view.get('#wa-notify').trigger('click')
      expect(server.callsOf('updateAccount')).toEqual([[ACCOUNT_ID, { notify: true }]])
      server.held.delete('updateAccount')
      answer()
      await flushPromises()
      expect(server.callsOf('updateAccount')).toEqual([[ACCOUNT_ID, { notify: true }]])
      await vi.waitFor(() => expect(view.get('#wa-notify').attributes('aria-checked')).toBe('true'))
      await vi.waitFor(() => expect(view.get('#wa-notify').attributes('aria-disabled')).toBeUndefined())
      expect(view.get('#wa-notify').attributes('aria-describedby')).toBe('wa-notify-note')
      expect(document.activeElement).toBe(view.get('#wa-notify').element)

      server.fail('updateAccount', new ChatApiError(503, 'Unavailable.'))
      await view.get('#wa-notify').trigger('click')
      await flushPromises()
      expect(view.get('[role="alert"]').text()).toBe('Your Tresso server could not take this change just now. Try again.')
      expect(view.get('#wa-notify').attributes('aria-checked')).toBe('true')
    })

    it('lists the chats left out, read only, with why they are taken back in on the Mac', async () => {
      await relayed()
      server.chats.get(DIRECT)!.leftOut = true
      await server.deliver(copy)
      useMailStore().chatChanges++
      const view = await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      await vi.waitFor(() => expect(view.find('.left-out').exists()).toBe(true))
      expect(view.findAll('.left-row').map((row) => row.text())).toEqual(['Bram Visser'])
      expect(view.get('.left-out').text()).toContain('Take chats back in on the Mac that relays WhatsApp: only it reads its WhatsApp messages again.')
      expect(view.get('.left-out').findAll('button')).toEqual([])
    })

    it('keeps the focus on Remove while the server removes, and there after a refusal, saying why as before', async () => {
      await relayed()
      const view = await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      await vi.waitFor(() => expect(view.find('.remove').exists()).toBe(true))
      await view.get('.remove > button').trigger('click')
      await flushPromises()
      const remove = view.get('[role="alertdialog"] .button-danger')
      let answer!: () => void
      server.held.set('removeAccount', new Promise<void>((resolve) => (answer = resolve)))
      server.fail('removeAccount', new ChatApiError(503, 'Unavailable.'))
      ;(remove.element as HTMLButtonElement).focus()
      await remove.trigger('click')
      expect(await atFirstMacrotask()).toBe(remove.element)
      expect(remove.text()).toBe('Removing…')
      expect([remove.attributes('disabled'), remove.attributes('aria-disabled'), remove.attributes('aria-busy')]).toEqual([undefined, 'true', 'true'])
      // Cancel stays off meanwhile; neither a second press nor Escape does anything.
      expect(view.get('[role="alertdialog"] .button-quiet').attributes('disabled')).toBeDefined()
      await remove.trigger('click')
      await remove.trigger('keydown', { key: 'Escape' })
      expect(server.callsOf('removeAccount')).toEqual([[ACCOUNT_ID]])
      expect(view.find('[role="alertdialog"]').exists()).toBe(true)

      server.held.delete('removeAccount')
      answer()
      expect(await atFirstMacrotask()).toBe(remove.element)
      await flushPromises()
      expect(remove.text()).toBe('Remove')
      expect([remove.attributes('aria-disabled'), remove.attributes('aria-busy')]).toEqual([undefined, undefined])
      expect(document.activeElement).toBe(remove.element)
      expect(view.get('[role="alertdialog"] [role="alert"]').text()).toBe('Your Tresso server could not take this change just now. Try again.')
    })

    it('says Loading WhatsApp… while the copy is closed, removes nothing it cannot see, and removes once it is back', async () => {
      await relayed()
      const view = await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      await vi.waitFor(() => expect(view.find('.remove').exists()).toBe(true))
      await view.get('.remove > button').trigger('click')
      await flushPromises()

      // The copy closes (it reopens): no account to show or remove, so the page says it is loading, not the old account.
      const mail = useMailStore()
      mail.ready = false
      await vi.waitFor(() => expect(view.find('.state').exists()).toBe(true))
      expect(useChatsStore().serverAccount).toBeNull()
      expect(view.get('.state').text()).toBe('Loading WhatsApp…')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)

      // Back: the question as it was, Remove free.
      mail.ready = true
      await vi.waitFor(() => expect(view.find('[role="alertdialog"]').exists()).toBe(true))
      const remove = () => view.get('[role="alertdialog"] .button-danger')
      expect([remove().text(), remove().attributes('aria-disabled'), remove().attributes('aria-busy')]).toEqual(['Remove', undefined, undefined])
      expect(view.get('[role="alertdialog"] .button-quiet').attributes('disabled')).toBeUndefined()

      // A press in the moment the copy lets go of the account removes nothing and stays free.
      useChatsStore().serverAccount = null
      remove().element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flushPromises()
      expect(server.callsOf('removeAccount')).toEqual([])
      expect(view.get('.state').text()).toBe('Loading WhatsApp…')
      mail.chatChanges++
      await vi.waitFor(() => expect(view.find('[role="alertdialog"]').exists()).toBe(true))
      expect(remove().text()).toBe('Remove')

      // With the account there, Remove removes it.
      ;(remove().element as HTMLButtonElement).focus()
      await remove().trigger('click')
      await flushPromises()
      expect(server.callsOf('removeAccount')).toEqual([[ACCOUNT_ID]])
      await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('settings-accounts'))
    })

    it('removes WhatsApp from the server after a confirmation, then leaves for Accounts', async () => {
      await relayed()
      const view = await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      await vi.waitFor(() => expect(view.find('.remove').exists()).toBe(true))
      const button = view.get<HTMLButtonElement>('.remove > button')
      button.element.focus()
      await button.trigger('click')
      await flushPromises()
      const dialog = view.get('[role="alertdialog"]')
      expect(dialog.attributes('aria-labelledby')).toBe('wa-remove-title')
      expect(dialog.get('#wa-remove-title').text()).toBe('Remove WhatsApp from your Tresso server?')
      expect(dialog.get('#wa-remove-body').text()).toBe(
        "Your chats, messages and waiting replies are removed from your Tresso server and from every device; waiting replies are not sent. Your Mac disconnects WhatsApp in Tresso when it is next online, and unlinks itself from your phone. WhatsApp on your phone keeps everything.",
      )
      expect(dialog.findAll('button').map((item) => item.text())).toEqual(['Remove', 'Cancel'])
      expect(document.activeElement?.textContent).toBe('Cancel')
      // Cancel removes nothing and gives the focus back.
      await dialog.findAll('button')[1]!.trigger('click')
      await flushPromises()
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      expect(document.activeElement).toBe(view.get('.remove > button').element)
      expect(server.callsOf('removeAccount')).toEqual([])

      // Refused: said, and nothing goes.
      await view.get('.remove > button').trigger('click')
      await flushPromises()
      server.fail('removeAccount', new ChatApiError(503, 'Unavailable.'))
      await view.get('[role="alertdialog"] .button-danger').trigger('click')
      await flushPromises()
      expect(view.get('[role="alertdialog"] [role="alert"]').text()).toBe('Your Tresso server could not take this change just now. Try again.')
      expect(useChatsStore().enabled).toBe(true)

      // The pull after it fails: the page leaves all the same, the chats gone from this device. Until it has, the page
      // stays as it was, with Remove busy and the focus on it: no "Loading WhatsApp…" after a removal.
      vi.mocked(useMailStore().syncNow).mockResolvedValue()
      const remove = view.get('[role="alertdialog"] .button-danger')
      ;(remove.element as HTMLButtonElement).focus()
      await remove.trigger('click')
      expect(await atFirstMacrotask()).toBe(remove.element)
      await flushPromises()
      expect(server.callsOf('removeAccount')).toEqual([[ACCOUNT_ID], [ACCOUNT_ID]])
      expect(server.account).toBeNull()
      expect(await copy.chatAccounts()).toEqual([])
      await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('settings-accounts'))
      expect(useChatsStore().enabled).toBe(false)
      expect(view.find('.state').exists()).toBe(false)
      expect(view.get('h2').text()).toBe('WhatsApp')
      expect([remove.text(), remove.attributes('aria-disabled'), remove.attributes('aria-busy')]).toEqual(['Removing…', 'true', 'true'])
      expect(document.activeElement).toBe(remove.element)
    }, 10_000)

    it('goes back to Accounts once the account goes', async () => {
      await relayed()
      await show('/settings/whatsapp', SettingsWhatsAppBrowserView)
      server.removeElsewhere()
      await server.deliver(copy)
      useMailStore().chatChanges++
      await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('settings-accounts'))
    })
  })
})
