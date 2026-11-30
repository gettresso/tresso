import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { BridgeState, WhatsAppConfig } from '@/platform/whatsapp'
import { REMOVED_ELSEWHERE, useWhatsAppRelayStore, type WhatsAppTask } from '@/stores/whatsappRelay'
import { FAILURES, MOVED_TEXT, COPY_BODY, COPY_TITLE, GROUPS_WOULD_GO, LEFT_OUT_KEPT, REMOVE_BODY, REMOVE_TITLE } from '@/components/chat/whatsappTexts'
import type { SyncedChatAccount } from '@tresso/core'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import SettingsWhatsAppView from '../SettingsWhatsAppView.vue'

// The desktop app's chats: these tests turn WhatsApp on for a Mac (the browser's are in the *Browser specs).
vi.mock('@/platform/whatsapp', async (original) => ({ ...(await original<typeof import('@/platform/whatsapp')>()), chatsFromServer: false }))

const NOW = Date.parse('2026-11-12T10:00:00Z')
const STOPPED: BridgeState = { process: 'stopped', port: null, loopbackOnly: null, link: 'unknown', qr: null, error: null }
const LINKED: BridgeState = { process: 'owned', port: 8741, loopbackOnly: true, link: 'linked', qr: null, error: null }
const CONFIG: WhatsAppConfig = {
  mode: 'local',
  deviceId: '0193a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b',
  deviceName: "Kim's MacBook Pro",
  linkedAt: '2026-10-26T09:00:00.000Z',
  importSince: '2026-10-13T10:00:00.000Z',
  includeGroups: true,
  notify: false,
  leftOut: [],
  moved: false,
}
/** The server's account of "All my devices", relayed by this Mac. */
const ACCOUNT: SyncedChatAccount = {
  id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4aa0',
  channel: 'whatsapp',
  address: null,
  displayName: null,
  relayDeviceId: CONFIG.deviceId,
  relayDeviceName: "Kim's MacBook Pro",
  relayOnline: true,
  relayOfflineSince: null,
  bridge: 'running',
  link: 'linked',
  linkedAt: null,
  loopbackOnly: true,
  includeGroups: true,
  notify: false,
}
/** The same account while another Mac relays it. */
const OTHER_RELAY: SyncedChatAccount = { ...ACCOUNT, relayDeviceId: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f', relayDeviceName: 'Office iMac' }
/** Words Settings never says: Tresso for Mac carries its own link to WhatsApp. */
const UNSAID = /whatsapp-mcp|bridge|folder|\bport\b|install whatsapp|terminal/i

/** A row of the Connection section by its label: what it says and its action. */
function row(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll('.row').find((candidate) => candidate.get('.label').text() === label)
  if (found === undefined) {
    throw new Error(`No row ${label}`)
  }
  return { value: found.get('.value').text(), ok: found.get('.dot').classes().includes('ok'), text: found.text(), element: found }
}

describe('SettingsWhatsAppView', () => {
  let wa: ReturnType<typeof useWhatsAppRelayStore>
  let router: Router

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(NOW)
    setActivePinia(createPinia())
    wa = useWhatsAppRelayStore()
    wa.available = true
    wa.configLoaded = true
    wa.config = CONFIG
    wa.bridge = LINKED
    wa.identity = { number: '31698765432', name: 'Kim Visser' }
    wa.deviceName = "Kim's MacBook Pro"
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/accounts', name: 'settings-accounts', component: { template: '<p>Accounts</p>' } },
        { path: '/settings/whatsapp', name: 'settings-whatsapp', component: SettingsWhatsAppView },
        { path: '/settings/whatsapp/connect', name: 'settings-whatsapp-connect', component: SettingsWhatsAppView },
      ],
    })
    await router.push('/settings/whatsapp')
    return () => vi.useRealTimers()
  })

  function open() {
    return mount(SettingsWhatsAppView, { global: { plugins: [router] }, attachTo: document.body })
  }

  it('shows the connection as the board does, for "Only this Mac"', () => {
    wa.lastMessageAt = '2026-11-12T09:58:00.000Z'
    const wrapper = open()

    expect(wrapper.get('h2').text()).toBe('WhatsApp')
    expect(wrapper.get('.line').text()).toBe("+31698765432, on Kim's MacBook Pro")
    expect(wrapper.find('.pill').exists()).toBe(false)
    expect(wrapper.get('a[aria-label="Back to accounts"]').attributes('href')).toBe('/settings/accounts')
    expect(row(wrapper, 'Relaying Mac')).toMatchObject({ value: "Kim's MacBook Pro, this Mac", ok: true })
    expect(wrapper.findAll('.row .label').map((label) => label.text())).toEqual(['Relaying Mac', 'On this Mac', 'Linked to phone'])
    expect(row(wrapper, 'On this Mac')).toMatchObject({ value: 'Connected, last message 2 minutes ago', ok: true })
    expect(row(wrapper, 'Linked to phone')).toMatchObject({ value: 'Linked 17 days ago. WhatsApp can ask you to link again.', ok: true })

    // No smart inboxes; Notify me is there, off by default; "Only this Mac" is the place, "All my devices" can be chosen.
    expect(wrapper.text()).not.toContain('Sort into smart inboxes')
    expect(wrapper.text()).not.toContain('Your chats will show')
    expect(wrapper.get('label[for="wa-notify"]').text()).toBe('Notify me')
    expect(wrapper.get('#wa-notify-note').text()).toBe('Desktop notifications for new WhatsApp messages on this Mac.')
    expect(wrapper.get('#wa-notify').attributes('aria-checked')).toBe('false')
    expect(wrapper.get('#wa-groups-note').text()).toBe('Group chats can be busy. Leave chats out one by one from the chat itself.')
    expect(wrapper.find('[aria-labelledby="wa-left-out"]').exists()).toBe(false)
    expect(wrapper.get<HTMLSelectElement>('#wa-place').element.disabled).toBe(false)
    expect(wrapper.get<HTMLSelectElement>('#wa-place').element.value).toBe('local')
    expect(wrapper.get<HTMLOptionElement>('#wa-place option[value="all"]').element.disabled).toBe(false)
    expect(wrapper.get('#wa-place-note').text()).toBe('All my devices: this Mac copies chats to your Tresso server so web and mobile show them. Only this Mac: chats never leave this computer.')
    expect(wrapper.text()).not.toContain('later version')
    expect(wrapper.get<HTMLSelectElement>('#wa-groups').element.value).toBe('all')
    expect(wrapper.text()).toContain('Disconnecting removes the WhatsApp chats Tresso copied, unlinks this Mac from your phone and removes everything Tresso keeps of WhatsApp on this Mac. WhatsApp on your phone keeps everything.')
    expect(wrapper.text()).not.toMatch(UNSAID)
  })

  it('shows whether WhatsApp runs on this Mac in plain words, with Try again', async () => {
    const start = vi.spyOn(wa, 'start').mockResolvedValue(true)
    const wrapper = open()

    // The normal state has no pill: the row says it.
    expect(row(wrapper, 'On this Mac')).toMatchObject({ value: 'Connected, no messages yet', ok: true })
    expect(wrapper.find('.pill').exists()).toBe(false)

    wa.bridge = { ...LINKED, port: null, link: 'unknown' }
    await flushPromises()
    expect(row(wrapper, 'On this Mac').value).toBe('Starting')
    expect(wrapper.get('.pill').text()).toBe('Starting')

    // A restart planned after an unexpected exit: on its way, not a failure.
    wa.bridge = { ...STOPPED, restarting: true }
    await flushPromises()
    expect(row(wrapper, 'On this Mac').value).toBe('Starting again')
    expect(row(wrapper, 'On this Mac').element.find('button').exists()).toBe(false)

    wa.bridge = STOPPED
    await flushPromises()
    expect(row(wrapper, 'On this Mac')).toMatchObject({ value: 'Stopped', ok: false })
    expect(wrapper.get('.pill').text()).toBe('Stopped')
    await row(wrapper, 'On this Mac').element.get('button').trigger('click')
    expect(start).toHaveBeenCalledTimes(1)
    // Settings' own start never shows a code: it starts a linked store only.
    expect(start).toHaveBeenLastCalledWith()

    // Each failure by its own title and sentence; Try again only where starting again can help.
    for (const failure of ['missing', 'store', 'offline', 'pair_failed', 'outdated', 'replaced', 'banned', 'exited'] as const) {
      wa.bridge = { ...STOPPED, error: failure }
      await flushPromises()
      const shown = row(wrapper, 'On this Mac')
      expect(shown.value).toBe(FAILURES[failure].title)
      expect(shown.element.find('button').exists()).toBe(failure !== 'missing')
      expect(wrapper.text()).not.toMatch(UNSAID)
    }
    expect(row(wrapper, 'On this Mac').text).toContain('WhatsApp stopped several times on this Mac. Try again in a moment.')
    wa.bridge = { ...STOPPED, error: 'offline' }
    await flushPromises()
    expect(row(wrapper, 'On this Mac').text).toContain('Check that this Mac is online, then try again.')
    expect(wrapper.get('.pill').text()).toBe('Offline')
    wa.bridge = { ...STOPPED, error: 'missing' }
    await flushPromises()
    expect(row(wrapper, 'On this Mac').text).toContain('A part of Tresso that WhatsApp needs is missing. Install Tresso again.')
  })

  it('shows each state of the link, and sends linking again through the connect dialog', async () => {
    const start = vi.spyOn(wa, 'start').mockResolvedValue(true)
    const wrapper = open()

    wa.config = { ...CONFIG, linkedAt: null }
    await flushPromises()
    expect(row(wrapper, 'Linked to phone').value).toBe('Linked.')
    expect(wrapper.find('#wa-link').exists()).toBe(false)
    await row(wrapper, 'Linked to phone').element.get('button').trigger('click')
    expect(wrapper.get('#wa-link').text()).toContain('To link another phone, disconnect WhatsApp here')

    // Not linked: no code here, a way to the dialog.
    wa.bridge = { ...STOPPED, link: 'unlinked' }
    wa.identity = null
    await flushPromises()
    expect(wrapper.get('.pill').text()).toBe('Not linked')
    expect(row(wrapper, 'Linked to phone')).toMatchObject({ value: 'Not linked. Nothing comes in or goes out.', ok: false })
    expect(wrapper.find('svg[aria-label="QR code to scan with WhatsApp on your phone"]').exists()).toBe(false)
    expect(row(wrapper, 'Linked to phone').element.get('a').text()).toBe('Link again')
    expect(row(wrapper, 'Linked to phone').element.get('a').attributes('href')).toBe('/settings/whatsapp/connect')
    expect(wrapper.get('.line').text()).toBe("On Kim's MacBook Pro")

    // The phone removed this Mac: said as the dialog says it.
    wa.bridge = { ...STOPPED, link: 'unlinked', error: 'logged_out' }
    await flushPromises()
    expect(row(wrapper, 'Linked to phone').value).toBe(`${FAILURES.logged_out.title}. ${FAILURES.logged_out.text}`)
    expect(row(wrapper, 'Linked to phone').element.get('a').text()).toBe('Link again')
    expect(start).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toMatch(UNSAID)
  })

  it('asks a connection of an earlier version to link the phone again, through the dialog', async () => {
    const start = vi.spyOn(wa, 'start').mockResolvedValue(true)
    wa.config = { ...CONFIG, linkedAt: null, moved: true }
    wa.identity = null
    // Resumed at launch without a session: nothing started, no code made.
    wa.bridge = { ...STOPPED, link: 'unlinked' }
    const wrapper = open()
    expect(wrapper.get('.pill').text()).toBe('Link again')
    expect(row(wrapper, 'Linked to phone').value).toBe(MOVED_TEXT)
    expect(MOVED_TEXT).toBe('WhatsApp now runs inside Tresso. Link your phone again.')
    expect(row(wrapper, 'On this Mac').value).toBe('Not linked')
    expect(row(wrapper, 'On this Mac').element.find('button').exists()).toBe(false)
    expect(row(wrapper, 'Linked to phone').element.get('a').attributes('href')).toBe('/settings/whatsapp/connect')
    expect(start).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toMatch(UNSAID)
  })

  it('tells the first import, counts only, and a stuck one', async () => {
    const wrapper = open()
    wa.importState = 'reading'
    wa.progress = { chats: 3, stored: 120, known: 0, leftOut: 0, refused: 0, skipped: { not_a_chat: 0, groups_off: 0, left_out: 0, before_import: 0, no_time: 0, bad_time: 0, bad_id: 0, nothing_to_show: 0 }, firstImport: true }
    await flushPromises()
    const since = new Date('2026-10-13T10:00:00.000Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    expect(wrapper.get('.import').text()).toBe(`Bringing in your chats since ${since}.120 messages from 3 chats so far.`)
    expect(wrapper.get('[role="status"]').text()).toBe('Bringing in your recent chats.')

    wa.importState = 'stuck'
    wa.stuckRefused = 2
    await flushPromises()
    expect(wrapper.get('.import').text()).toContain('Bringing in your chats is stuck.')
    expect(wrapper.get('.import').text()).toContain('2 messages could not be stored')

    wa.importState = 'done'
    wa.relayFailing = 'read'
    await flushPromises()
    expect(wrapper.find('.import').exists()).toBe(false)
    expect(wrapper.get('.import-failing').text()).toBe('Reading WhatsApp messages failed just now. Tresso tries again in a moment.')
    expect(wrapper.get('[role="status"]').text()).toBe('Your recent chats are in.')
  })

  it('asks before disconnecting, says what stays, and disconnects', async () => {
    const disconnect = vi.spyOn(wa, 'disconnect').mockResolvedValue(true)
    const wrapper = open()

    await wrapper.get('.disconnect > button').trigger('click')
    const confirm = wrapper.get('[role="alertdialog"]')
    expect(confirm.get('#wa-disconnect-title').text()).toBe('Disconnect WhatsApp?')
    expect(confirm.text()).toContain('Tresso unlinks this Mac from your phone, so it leaves Linked devices there, and removes WhatsApp from this Mac: the chats it copied and the messages it kept.')
    expect(confirm.text()).not.toMatch(UNSAID)
    await flushPromises()
    expect(document.activeElement?.textContent).toBe('Cancel')

    await confirm.findAll('button')[1]!.trigger('click')
    expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
    expect(disconnect).not.toHaveBeenCalled()

    await wrapper.get('.disconnect > button').trigger('click')
    await wrapper.get('[role="alertdialog"] button').trigger('click')
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it('asks before removing the group chats, and turns them on without asking', async () => {
    const groups = vi.spyOn(wa, 'setIncludeGroups').mockResolvedValue(true)
    const wrapper = open()

    await wrapper.get('#wa-groups').setValue('direct')
    expect(groups).not.toHaveBeenCalled()
    expect(wrapper.get('#wa-groups-title').text()).toBe('Remove the group chats Tresso copied?')
    expect(wrapper.get<HTMLSelectElement>('#wa-groups').element.value).toBe('all')
    await wrapper.get('[role="alertdialog"] .button-danger').trigger('click')
    expect(groups).toHaveBeenCalledWith(false)

    wa.config = { ...CONFIG, includeGroups: false }
    await flushPromises()
    await wrapper.get('#wa-groups').setValue('all')
    expect(groups).toHaveBeenLastCalledWith(true)
  })

  it('shows the disconnect waiting, with Cancel off and the pill following', async () => {
    let finish!: (done: boolean) => void
    vi.spyOn(wa, 'disconnect').mockImplementation(() => {
      wa.busy = 'disconnect'
      return new Promise((resolve) => (finish = resolve))
    })
    const wrapper = open()
    await wrapper.get('.disconnect > button').trigger('click')
    await wrapper.get('[role="alertdialog"] .button-danger').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alertdialog"] .button-danger').text()).toBe('Disconnecting…')
    expect(wrapper.get<HTMLButtonElement>('[role="alertdialog"] .button-quiet').element.disabled).toBe(true)
    expect(wrapper.get('.pill').text()).toBe('Disconnecting')
    expect(wrapper.get('.waiting').text()).toBe('Disconnecting… A reply being sent goes out first; this can take up to two minutes.')
    wa.busy = null
    finish(true)
  })

  it('offers to connect while not connected, and shows the dialog over itself on its address', async () => {
    wa.config = null
    wa.bridge = STOPPED
    const wrapper = open()
    expect(wrapper.get('.line').text()).toBe('Not connected')
    const link = wrapper.get('a.button-primary')
    expect(link.text()).toBe('Connect WhatsApp')
    expect(link.attributes('href')).toBe('/settings/whatsapp/connect')
    expect(wrapper.find('dialog').exists()).toBe(false)

    await router.push('/settings/whatsapp/connect')
    await flushPromises()
    expect(wrapper.get('dialog h1').text()).toBe('Connect WhatsApp')

    const cancel = vi.spyOn(wa, 'cancel').mockResolvedValue(true)
    await wrapper.get('dialog button[aria-label="Close"]').trigger('click')
    await flushPromises()
    expect(cancel).toHaveBeenCalled()
    expect(router.currentRoute.value.name).toBe('settings-whatsapp')
    expect(wrapper.find('dialog').exists()).toBe(false)
  })

  it('turns Notify me on and off through the store', async () => {
    const setNotify = vi.spyOn(wa, 'setNotify').mockResolvedValue(true)
    const wrapper = open()
    await wrapper.get('#wa-notify').trigger('click')
    expect(setNotify).toHaveBeenCalledWith(true)
    wa.config = { ...CONFIG, notify: true }
    await flushPromises()
    expect(wrapper.get('#wa-notify').attributes('aria-checked')).toBe('true')
    await wrapper.get('#wa-notify').trigger('click')
    expect(setNotify).toHaveBeenLastCalledWith(false)
    // The row's label works as the checkbox's did: a click on "Notify me" switches it too.
    await flushPromises()
    await wrapper.get('label[for="wa-notify"]').trigger('click')
    expect(setNotify).toHaveBeenCalledTimes(3)
  })

  it('draws Notify me with the shared switch, named by its row and described by its note', () => {
    const wrapper = open()
    const notify = wrapper.get('#wa-notify')
    expect(wrapper.getComponent(ToggleSwitch).element).toBe(notify.element)
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(notify.element.tagName).toBe('BUTTON')
    expect(notify.attributes('role')).toBe('switch')
    expect(wrapper.get(`#${notify.attributes('aria-labelledby')!}`).text()).toBe('Notify me')
    expect(notify.attributes('aria-describedby')).toBe('wa-notify-note')
  })

  it('keeps the focus on Notify me while it is saved: moved at once, locked and saying why, then as saved', async () => {
    let finish!: (saved: boolean) => void
    const setNotify = vi.spyOn(wa, 'setNotify').mockImplementation(() => {
      wa.busy = 'notify'
      return new Promise((resolve) => (finish = resolve))
    })
    const wrapper = open()
    const notify = () => wrapper.get('#wa-notify')
    ;(notify().element as HTMLButtonElement).focus()
    await notify().trigger('click')
    expect(setNotify).toHaveBeenCalledWith(true)
    expect(notify().attributes('aria-checked')).toBe('true')
    // Locked, not disabled: it keeps the focus, says why, and a second press does nothing.
    expect(notify().attributes('aria-disabled')).toBe('true')
    expect(notify().attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(notify().element)
    expect(notify().attributes('aria-describedby')).toBe('wa-notify-note wa-saving')
    expect(wrapper.get('#wa-saving').text()).toBe('Your changes are being saved.')
    expect(wrapper.get('#wa-saving').attributes('hidden')).toBeDefined()
    await notify().trigger('click')
    expect(setNotify).toHaveBeenCalledTimes(1)
    expect(notify().attributes('aria-checked')).toBe('true')

    // Saved: as saved, free again, and the focus is where it was.
    wa.config = { ...CONFIG, notify: true }
    wa.busy = null
    finish(true)
    await flushPromises()
    expect(notify().attributes('aria-checked')).toBe('true')
    expect(notify().attributes('aria-disabled')).toBeUndefined()
    expect(notify().attributes('aria-describedby')).toBe('wa-notify-note')
    expect(document.activeElement).toBe(notify().element)

    // Refused: the switch goes back to the setting as it is saved, and the page says why.
    await notify().trigger('click')
    expect(setNotify).toHaveBeenLastCalledWith(false)
    expect(notify().attributes('aria-checked')).toBe('false')
    wa.busy = null
    wa.error = 'Tresso could not save this just now.'
    finish(false)
    await flushPromises()
    expect(notify().attributes('aria-checked')).toBe('true')
    expect(notify().attributes('aria-disabled')).toBeUndefined()
    expect(document.activeElement).toBe(notify().element)
    expect(wrapper.get('.form-error').text()).toBe('Tresso could not save this just now.')
  })

  it('turns the selects and the switch off while another change runs, and keeps their words beside them as they are', async () => {
    const wrapper = open()
    const words = () => wrapper.findAll('.option-text').map((text) => text.text())
    const before = words()
    const controls = () => wrapper.findAll('select, #wa-notify').map((control) => [control.attributes('disabled'), control.attributes('aria-disabled')])
    expect(controls()).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ])

    // Not their own change: the focus is on the control that started it, so these leave the tab order.
    wa.busy = 'take-over'
    await flushPromises()
    expect(controls()).toEqual([
      ['', undefined],
      ['', undefined],
      ['', undefined],
    ])
    expect(words()).toEqual(before)
    // The words sit beside the control in each row, never inside it.
    for (const option of wrapper.findAll('.option')) {
      expect(option.get('select, #wa-notify').element.contains(option.get('.option-text').element)).toBe(false)
    }
    wa.busy = null
  })

  it('keeps the focus on "Chats to bring in" while groups are turned on: showing the pick, locked, saying why', async () => {
    let finish!: (saved: boolean) => void
    const setIncludeGroups = vi.spyOn(wa, 'setIncludeGroups').mockImplementation(() => {
      wa.busy = 'groups'
      return new Promise((resolve) => (finish = resolve))
    })
    wa.config = { ...CONFIG, includeGroups: false }
    const wrapper = open()
    const groups = () => wrapper.get<HTMLSelectElement>('#wa-groups')
    groups().element.focus()
    await groups().setValue('all')
    expect(setIncludeGroups).toHaveBeenCalledWith(true)
    // It reads what is being saved, not the old value, and keeps the focus while locked.
    expect(groups().element.value).toBe('all')
    expect(groups().attributes('aria-disabled')).toBe('true')
    expect(groups().attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(groups().element)
    expect(groups().attributes('aria-describedby')).toBe('wa-groups-note wa-saving')
    // A pick while it is saved is put back to what is being saved, and starts nothing (no question either).
    await groups().setValue('direct')
    expect(groups().element.value).toBe('all')
    expect(setIncludeGroups).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)

    // Refused: back to the saved setting, free again, the focus where it was, and the page says why.
    wa.busy = null
    wa.error = 'Tresso could not save this just now.'
    finish(false)
    await flushPromises()
    expect(groups().element.value).toBe('direct')
    expect(groups().attributes('aria-disabled')).toBeUndefined()
    expect(groups().attributes('aria-describedby')).toBe('wa-groups-note')
    expect(document.activeElement).toBe(groups().element)
    expect(wrapper.get('.form-error').text()).toBe('Tresso could not save this just now.')

    // Saved: the setting as saved.
    await groups().setValue('all')
    expect(groups().element.value).toBe('all')
    wa.config = { ...CONFIG, includeGroups: true }
    wa.busy = null
    finish(true)
    await flushPromises()
    expect(groups().element.value).toBe('all')
    expect(groups().attributes('aria-disabled')).toBeUndefined()
    expect(document.activeElement).toBe(groups().element)
  })

  it('shows "Direct chats only" while the removal of the group chats is saved, and the saved setting after a failure', async () => {
    let finish!: (saved: boolean) => void
    const setIncludeGroups = vi.spyOn(wa, 'setIncludeGroups').mockImplementation(() => {
      wa.busy = 'groups'
      return new Promise((resolve) => (finish = resolve))
    })
    const wrapper = open()
    const groups = () => wrapper.get<HTMLSelectElement>('#wa-groups')
    await groups().setValue('direct')
    // Asked first: the saved setting until the answer.
    expect(groups().element.value).toBe('all')
    await wrapper.get('[role="alertdialog"] .button-danger').trigger('click')
    expect(setIncludeGroups).toHaveBeenCalledWith(false)
    expect(groups().element.value).toBe('direct')
    expect(groups().attributes('aria-disabled')).toBe('true')

    wa.busy = null
    finish(false)
    await flushPromises()
    expect(groups().element.value).toBe('all')
    expect(groups().attributes('aria-disabled')).toBeUndefined()
  })

  it('lists the chats left out, and takes one back in', async () => {
    const takeBackIn = vi.spyOn(wa, 'takeBackIn').mockResolvedValue(true)
    wa.config = { ...CONFIG, leftOut: ['31612345678@s.whatsapp.net', '120363000000000001@g.us'] }
    const wrapper = open()
    await flushPromises()
    const section = wrapper.get('[aria-labelledby="wa-left-out"]')
    expect(section.get('h3').text()).toBe('Chats left out')
    // The copy does not name them here (no chats store data): the number, and a group's kind.
    expect(section.findAll('.left-name').map((name) => name.text())).toEqual(['+31612345678', 'Group'])
    await section.findAll('button')[0]!.trigger('click')
    expect(takeBackIn).toHaveBeenCalledWith('31612345678@s.whatsapp.net')
  })

  it('has every id once while the connect dialog is open over the page, so each name reads its own words', async () => {
    vi.spyOn(wa, 'cancel').mockResolvedValue(true)
    await router.push('/settings/whatsapp/connect')
    const wrapper = open()
    await flushPromises()
    // The dialog shows its places (linked and connected) over the page with its own place select.
    expect(wrapper.find('dialog [role="radiogroup"]').exists()).toBe(true)
    const ids = wrapper.findAll('[id]').map((element) => element.attributes('id')!)
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
    expect(wrapper.get('#wa-place').element.tagName).toBe('SELECT')
    expect(wrapper.get(`#${wrapper.get('dialog [role="radiogroup"]').attributes('aria-labelledby')!}`).text()).toBe('Where your WhatsApp messages live')
  })

  it('leads Done of the connect dialog to the WhatsApp list', async () => {
    router.addRoute({ path: '/whatsapp', name: 'whatsapp', component: { template: '<p>Chats</p>' } })
    vi.spyOn(wa, 'cancel').mockResolvedValue(true)
    await router.push('/settings/whatsapp/connect')
    const wrapper = open()
    await flushPromises()
    wrapper.findComponent({ name: 'ConnectWhatsApp' }).vm.$emit('done')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('whatsapp')
  })

  describe('where messages live', () => {
    it('asks before copying the chats to the server, and switches only on Copy', async () => {
      const switchMode = vi.spyOn(wa, 'switchMode').mockResolvedValue(true)
      const wrapper = open()
      const select = wrapper.get<HTMLSelectElement>('#wa-place')

      await select.setValue('all')
      // The saved place shows until the user answered.
      expect(select.element.value).toBe('local')
      const confirm = wrapper.get('[role="alertdialog"]')
      expect(confirm.get('#wa-mode-title').text()).toBe(COPY_TITLE)
      expect(COPY_TITLE).toBe('Copy your WhatsApp chats to your Tresso server? Web and mobile will show them.')
      expect(confirm.get('#wa-mode-body').text()).toBe(`${COPY_BODY} ${LEFT_OUT_KEPT}`)
      expect(LEFT_OUT_KEPT).toBe('Chats you left out stay out on every device: Tresso keeps only their WhatsApp address on your server, sealed, to recognise them.')
      await flushPromises()
      expect(document.activeElement?.textContent).toBe('Cancel')
      expect(confirm.findAll('button').map((button) => button.text())).toEqual(['Copy', 'Cancel'])

      await confirm.findAll('button')[1]!.trigger('click')
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
      expect(switchMode).not.toHaveBeenCalled()

      await select.setValue('all')
      await wrapper.get('[role="alertdialog"]').findAll('button')[0]!.trigger('click')
      await flushPromises()
      expect(switchMode).toHaveBeenCalledWith('all', { copy: true, keepGroups: false })
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
    })

    it('shows the place being saved in its select, locked while Copy saves, and focuses it again once switched', async () => {
      let finish!: (switched: boolean) => void
      const switchMode = vi.spyOn(wa, 'switchMode').mockImplementation(() => {
        wa.busy = 'mode'
        return new Promise((resolve) => (finish = resolve))
      })
      const wrapper = open()
      const place = () => wrapper.get<HTMLSelectElement>('#wa-place')
      place().element.focus()
      await place().setValue('all')
      await flushPromises()
      // Asked first: the saved place until the answer.
      expect(place().element.value).toBe('local')
      await wrapper.get('[role="alertdialog"]').findAll('button')[0]!.trigger('click')
      expect(switchMode).toHaveBeenCalledWith('all', { copy: true, keepGroups: false })
      // Its own change is saved: it reads the place being saved, locked, saying why.
      expect(place().element.value).toBe('all')
      expect(place().attributes('aria-disabled')).toBe('true')
      expect(place().attributes('disabled')).toBeUndefined()
      expect(place().attributes('aria-describedby')).toBe('wa-place-note wa-saving')
      // A pick meanwhile is put back to the place being saved, and asks nothing more.
      await place().setValue('local')
      await flushPromises()
      expect(place().element.value).toBe('all')
      expect(wrapper.findAll('[role="alertdialog"]')).toHaveLength(1)

      // Switched: the question closes and the focus is back on the place, free again.
      wa.config = { ...CONFIG, mode: 'all' }
      wa.busy = null
      finish(true)
      await flushPromises()
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
      expect(document.activeElement).toBe(place().element)
      expect(place().element.value).toBe('all')
      expect(place().attributes('aria-disabled')).toBeUndefined()
      expect(place().attributes('aria-describedby')).toBe('wa-place-note')
      expect(switchMode).toHaveBeenCalledTimes(1)
    })

    it('shows the saved place again when the server did not take the switch yet, locked while it is under way', async () => {
      let finish!: (switched: boolean) => void
      vi.spyOn(wa, 'switchMode').mockImplementation(() => {
        wa.busy = 'mode'
        return new Promise((resolve) => (finish = resolve))
      })
      const wrapper = open()
      const place = () => wrapper.get<HTMLSelectElement>('#wa-place')
      await place().setValue('all')
      await flushPromises()
      await wrapper.get('[role="alertdialog"]').findAll('button')[0]!.trigger('click')
      expect(place().element.value).toBe('all')

      // Not taken yet: the switch stays marked and is tried again, so the place reads as saved and says what is under way.
      wa.modeSwitch = { to: 'all', accountId: null, copy: true }
      wa.busy = null
      finish(false)
      await flushPromises()
      expect(place().element.value).toBe('local')
      expect(place().attributes('aria-disabled')).toBe('true')
      expect(place().attributes('aria-describedby')).toBe('wa-place-note wa-switching')
      expect(wrapper.get('#wa-switching').text()).toBe('Moving your WhatsApp chats to your Tresso server.')
      await place().setValue('all')
      await flushPromises()
      expect(place().element.value).toBe('local')

      wa.modeSwitch = null
      await flushPromises()
      expect(place().attributes('aria-disabled')).toBeUndefined()
      expect(place().attributes('aria-describedby')).toBe('wa-place-note')
    })

    it('asks before removing the chats from the server, saying what goes', async () => {
      const switchMode = vi.spyOn(wa, 'switchMode').mockResolvedValue(true)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = ACCOUNT
      const wrapper = open()
      expect(row(wrapper, 'Relaying Mac')).toMatchObject({ value: "Kim's MacBook Pro, this Mac", ok: true })
      expect(wrapper.text()).toContain('Disconnecting removes your WhatsApp chats from your Tresso server and from every device, unlinks this Mac from your phone')

      await wrapper.get<HTMLSelectElement>('#wa-place').setValue('local')
      const confirm = wrapper.get('[role="alertdialog"]')
      expect(confirm.get('#wa-mode-title').text()).toBe(REMOVE_TITLE)
      expect(REMOVE_TITLE).toBe('Remove your WhatsApp chats from your Tresso server? Web and mobile will stop showing them.')
      expect(confirm.get('#wa-mode-body').text()).toBe(REMOVE_BODY)
      expect(confirm.findAll('button').map((button) => button.text())).toEqual(['Remove', 'Cancel'])
      await confirm.findAll('button')[0]!.trigger('click')
      expect(switchMode).toHaveBeenCalledWith('local', { copy: false, keepGroups: false })
    })

    it('names the Mac that relays, with Use this Mac instead', async () => {
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockResolvedValue(true)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = { ...ACCOUNT, relayDeviceId: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f', relayDeviceName: 'Office iMac', relayOnline: false, relayOfflineSince: '2026-11-12T09:00:00Z' }
      const wrapper = open()
      const relay = row(wrapper, 'Relaying Mac')
      expect(relay).toMatchObject({ value: 'Office iMac, offline, last heard from 1 hour ago', ok: false })
      // Group chats and taking chats back in are for the Mac that reads the bridge.
      expect(wrapper.get<HTMLSelectElement>('#wa-groups').element.disabled).toBe(true)
      expect(wrapper.get('#wa-groups-note').text()).toContain('Change this on the Mac that relays WhatsApp.')
      await relay.element.get('button').trigger('click')
      expect(relay.element.get('button').text()).toBe('Use this Mac instead')
      expect(useThisMac).toHaveBeenCalled()
    })

    it('offers a Mac in "Only this Mac" to relay for every device instead, asking to copy first', async () => {
      const switchMode = vi.spyOn(wa, 'switchMode').mockResolvedValue(true)
      wa.serverAccount = { ...ACCOUNT, relayDeviceId: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f', relayDeviceName: 'Office iMac' }
      const wrapper = open()
      const relay = row(wrapper, 'Relaying Mac')
      expect(relay.value).toBe("Kim's MacBook Pro, this Mac")
      expect(relay.text).toContain('Your other devices show WhatsApp through Office iMac, online now.')
      await relay.element.get('button').trigger('click')
      expect(wrapper.get('#wa-mode-title').text()).toBe(COPY_TITLE)
      await wrapper.get('[role="alertdialog"]').findAll('button')[0]!.trigger('click')
      expect(switchMode).toHaveBeenCalledWith('all', { copy: true, keepGroups: false })
    })

    it('leads a Mac not connected to the connect dialog to take the relay over', async () => {
      wa.config = null
      wa.serverAccount = { ...ACCOUNT, relayDeviceId: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f', relayDeviceName: 'Office iMac' }
      const wrapper = open()
      expect(wrapper.text()).toContain('Your WhatsApp chats are on your Tresso server, relayed by Office iMac.')
      const link = wrapper.findAll('a').find((anchor) => anchor.text() === 'Use this Mac instead')!
      expect(link.attributes('href')).toBe('/settings/whatsapp/connect?mode=all')
    })

    it('says a switch under way, the replies carried over and the messages the server refused, in counts', async () => {
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = ACCOUNT
      wa.modeSwitch = { to: 'all', accountId: null, copy: true }
      wa.carried = [{ jid: '31612345678@s.whatsapp.net', text: 'Secret', id: null }]
      wa.carryCounts = { lost: 1, cancelled: 0, unsure: 0, notSent: 0 }
      wa.serverRefused = 2
      const wrapper = open()
      expect(wrapper.text()).toContain('Moving your WhatsApp chats to your Tresso server.')
      // Locked while the switch is under way: it keeps a focus it has, takes no pick, and says what runs.
      expect(wrapper.get('#wa-place').attributes('aria-disabled')).toBe('true')
      expect(wrapper.get('#wa-place').attributes('disabled')).toBeUndefined()
      expect(wrapper.get('#wa-place').attributes('aria-describedby')).toBe('wa-place-note wa-switching')
      expect(wrapper.text()).toContain('1 reply written on this Mac before the switch goes to your Tresso server once its chat is there.')
      expect(wrapper.text()).toContain('could not be carried over')
      expect(wrapper.text()).toContain('2 messages could not be copied to your Tresso server')
      expect(wrapper.text()).not.toContain('Secret')
    })

    it('asks whether to relay when a WhatsApp number is not known, and takes over with that yes', async () => {
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockResolvedValue(true)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = { ...ACCOUNT, relayDeviceId: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f' }
      wa.askNumber = 'take-over'
      wa.error = 'Tresso cannot tell whether this Mac is linked to the same WhatsApp number as your Tresso server.'
      const wrapper = open()
      const ask = wrapper.get('[aria-labelledby="wa-number-title"]')
      expect(ask.text()).toContain('Tresso cannot tell whether')
      expect(wrapper.find('.form-error').exists()).toBe(false)
      await ask.findAll('button')[0]!.trigger('click')
      expect(useThisMac).toHaveBeenCalledWith({ number: true, keepGroups: false })
    })

    it('offers to stay on "Only this Mac" while a switch cannot finish', async () => {
      const stayLocal = vi.spyOn(wa, 'stayLocal').mockResolvedValue(true)
      wa.modeSwitch = { to: 'all', accountId: null, copy: true }
      wa.switchFailing = true
      const wrapper = open()
      const button = wrapper.findAll('button').find((candidate) => candidate.text() === 'Stay on Only this Mac')!
      await button.trigger('click')
      expect(stayLocal).toHaveBeenCalled()
    })

    it('says what became of replies not carried over until it is dismissed, and names those not sent in the confirmation', async () => {
      const dismiss = vi.spyOn(wa, 'dismissCarryCounts').mockResolvedValue()
      vi.spyOn(wa, 'notCarried').mockResolvedValue(2)
      wa.carryCounts = { lost: 0, cancelled: 1, unsure: 0, notSent: 0 }
      const wrapper = open()
      expect(wrapper.text()).toContain('1 reply was cancelled on another device and was not sent.')
      await wrapper.findAll('button').find((candidate) => candidate.text() === 'Dismiss')!.trigger('click')
      expect(dismiss).toHaveBeenCalled()

      await wrapper.get<HTMLSelectElement>('#wa-place').setValue('all')
      await flushPromises()
      expect(wrapper.get('[role="alertdialog"]').text()).toContain('2 replies on this Mac that were not sent are not carried over: they go with the chats on this Mac.')
    })

    it('shows the server account\'s settings in "All my devices", not this Mac\'s config', () => {
      wa.config = { ...CONFIG, mode: 'all', includeGroups: true, notify: false }
      wa.serverAccount = { ...ACCOUNT, includeGroups: false, notify: true }
      const wrapper = open()
      expect(wrapper.get<HTMLSelectElement>('#wa-groups').element.value).toBe('direct')
      expect(wrapper.get('#wa-notify').attributes('aria-checked')).toBe('true')
    })

    it('says how long the relay waits when the server asked it to', () => {
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = ACCOUNT
      wa.importState = 'done'
      wa.relayFailing = 'store'
      wa.relayPauseMs = 10 * 60_000
      const wrapper = open()
      expect(wrapper.get('.import-failing').text()).toBe('Your Tresso server asked Tresso to wait; it tries again in about 10 minutes.')
    })

    it('says before a takeover that the group chats would go, and keeps them when asked', async () => {
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockResolvedValue(true)
      wa.config = { ...CONFIG, mode: 'all', includeGroups: false }
      wa.serverAccount = { ...ACCOUNT, relayDeviceId: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f', relayDeviceName: 'Office iMac', includeGroups: true }
      const wrapper = open()
      await row(wrapper, 'Relaying Mac').element.get('button').trigger('click')
      expect(useThisMac).not.toHaveBeenCalled()
      const confirm = wrapper.get('[aria-labelledby="wa-takeover-title"]')
      expect(confirm.text()).toContain(GROUPS_WOULD_GO)
      expect(GROUPS_WOULD_GO).toBe('Group chats will be removed from your Tresso server, because this Mac leaves groups out.')
      await confirm.get('input[type="checkbox"]').setValue(true)
      await confirm.findAll('button')[0]!.trigger('click')
      expect(useThisMac).toHaveBeenCalledWith({ keepGroups: true })
    })

    it('says when WhatsApp was disconnected on another device', () => {
      wa.config = null
      wa.notice = REMOVED_ELSEWHERE
      const wrapper = open()
      expect(wrapper.get('.notice').text()).toBe(wa.notice)
    })
  })

  describe('keeps the focus on the control whose task runs', () => {
    const NUMBER_QUESTION = 'Tresso cannot tell whether this Mac is linked to the same WhatsApp number as your Tresso server.'
    const BUSY = { disabled: undefined, ariaDisabled: 'true', ariaBusy: 'true' }
    const FREE = { disabled: undefined, ariaDisabled: undefined, ariaBusy: undefined }

    /** A store action that runs as `task` until the test answers it, busy meanwhile, as the store's run() is. */
    function held(task: WhatsAppTask) {
      let answer: (done: boolean) => void = () => undefined
      return {
        run: () => {
          wa.askNumber = null
          wa.busy = task
          return new Promise<boolean>((resolve) => {
            answer = (done) => {
              wa.busy = null
              resolve(done)
            }
          })
        },
        finish: (done: boolean) => answer(done),
      }
    }

    function busyState(control: Pick<DOMWrapper<Element>, 'attributes'>) {
      return { disabled: control.attributes('disabled'), ariaDisabled: control.attributes('aria-disabled'), ariaBusy: control.attributes('aria-busy') }
    }

    function button(wrapper: VueWrapper, label: string): DOMWrapper<HTMLButtonElement> {
      const found = wrapper.findAll<HTMLButtonElement>('button').find((candidate) => candidate.text() === label)
      if (found === undefined) {
        throw new Error(`No button ${label}`)
      }
      return found
    }

    /** What has the focus once every microtask after a change ran: the first moment a frame could be drawn. */
    async function atFirstMacrotask(): Promise<Element | null> {
      await new Promise((resolve) => setTimeout(resolve, 0))
      return document.activeElement
    }

    /** A store action that runs as `task` and stops at the number question, as the store's run() does for an unknown number. */
    function refusedForNumber(task: 'take-over' | 'mode') {
      let answer: () => void = () => undefined
      return {
        run: () => {
          wa.askNumber = null
          wa.busy = task
          return new Promise<boolean>((resolve) => {
            answer = () => {
              wa.busy = null
              wa.error = NUMBER_QUESTION
              wa.askNumber = task
              resolve(false)
            }
          })
        },
        refuse: () => answer(),
      }
    }

    /** Presses a button the way a keyboard user does: with the focus on it. */
    async function press(control: Pick<DOMWrapper<Element>, 'element' | 'trigger'>): Promise<void> {
      ;(control.element as HTMLElement).focus()
      await control.trigger('click')
    }

    it('keeps it on Copy while the place is saved, and gives it to the place once the question closes', async () => {
      const task = held('mode')
      const switchMode = vi.spyOn(wa, 'switchMode').mockImplementation(task.run)
      const wrapper = open()
      await wrapper.get('#wa-place').setValue('all')
      await flushPromises()
      const copy = wrapper.get('[role="alertdialog"]').findAll('button')[0]!
      await press(copy)
      expect(copy.text()).toBe('Copying…')
      expect(busyState(copy)).toEqual(BUSY)
      expect(document.activeElement).toBe(copy.element)
      // The question's Cancel stays off meanwhile, as before.
      expect(wrapper.get('[role="alertdialog"]').findAll('button')[1]!.attributes('disabled')).toBeDefined()
      await copy.trigger('click')
      expect(switchMode).toHaveBeenCalledTimes(1)

      wa.config = { ...CONFIG, mode: 'all' }
      task.finish(true)
      await flushPromises()
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper.get('#wa-place').element)
    })

    it('keeps it on Remove while the chats leave the server, and there when that fails, saying why as before', async () => {
      const task = held('mode')
      const switchMode = vi.spyOn(wa, 'switchMode').mockImplementation(task.run)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = ACCOUNT
      const wrapper = open()
      await wrapper.get('#wa-place').setValue('local')
      await flushPromises()
      const remove = wrapper.get('[role="alertdialog"]').findAll('button')[0]!
      await press(remove)
      expect(remove.text()).toBe('Removing…')
      expect(busyState(remove)).toEqual(BUSY)
      expect(document.activeElement).toBe(remove.element)
      await remove.trigger('click')
      expect(switchMode).toHaveBeenCalledTimes(1)

      wa.error = 'Your Tresso server could not take this change just now. Try again.'
      task.finish(false)
      await flushPromises()
      expect(remove.text()).toBe('Remove')
      expect(busyState(remove)).toEqual(FREE)
      expect(document.activeElement).toBe(remove.element)
      expect(wrapper.get('[role="alert"]').text()).toBe('Your Tresso server could not take this change just now. Try again.')
    })

    it('keeps it on Remove while the group chats go, and gives it to the select once the question closes', async () => {
      const task = held('groups')
      const setIncludeGroups = vi.spyOn(wa, 'setIncludeGroups').mockImplementation(task.run)
      const wrapper = open()
      await wrapper.get('#wa-groups').setValue('direct')
      await flushPromises()
      const remove = wrapper.get('[role="alertdialog"] .button-danger')
      await press(remove)
      expect(busyState(remove)).toEqual(BUSY)
      expect(document.activeElement).toBe(remove.element)
      await remove.trigger('click')
      expect(setIncludeGroups).toHaveBeenCalledTimes(1)

      wa.config = { ...CONFIG, includeGroups: false }
      task.finish(true)
      await flushPromises()
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper.get('#wa-groups').element)
    })

    it('keeps it on Use this Mac instead while this Mac takes over, then gives it to the row that says so', async () => {
      const task = held('take-over')
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockImplementation(task.run)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = OTHER_RELAY
      const wrapper = open()
      const takeOver = row(wrapper, 'Relaying Mac').element.get('button')
      await press(takeOver)
      expect(takeOver.text()).toBe('Taking over…')
      expect(busyState(takeOver)).toEqual(BUSY)
      expect(document.activeElement).toBe(takeOver.element)
      await takeOver.trigger('click')
      expect(useThisMac).toHaveBeenCalledTimes(1)
      // Every other control that starts something is off meanwhile, as before.
      expect(wrapper.get('.disconnect > button').attributes('disabled')).toBeDefined()

      // This Mac relays: the button goes, and the row that says so has the focus at once.
      wa.serverAccount = ACCOUNT
      await flushPromises()
      const relay = row(wrapper, 'Relaying Mac')
      expect(relay.element.find('button').exists()).toBe(false)
      expect(relay.value).toBe("Kim's MacBook Pro, this Mac")
      expect(document.activeElement).toBe(relay.element.get('.value').element)
      task.finish(true)
      await flushPromises()
      expect(document.activeElement).toBe(row(wrapper, 'Relaying Mac').element.get('.value').element)
    })

    it('keeps it on Use this Mac while it takes over, and gives it to the relay row once the question closes', async () => {
      const task = held('take-over')
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockImplementation(task.run)
      wa.config = { ...CONFIG, mode: 'all', includeGroups: false }
      wa.serverAccount = { ...OTHER_RELAY, includeGroups: true }
      const wrapper = open()
      await row(wrapper, 'Relaying Mac').element.get('button').trigger('click')
      await flushPromises()
      const yes = button(wrapper, 'Use this Mac')
      await press(yes)
      expect(busyState(yes)).toEqual(BUSY)
      expect(document.activeElement).toBe(yes.element)
      await yes.trigger('click')
      expect(useThisMac).toHaveBeenCalledTimes(1)
      expect(useThisMac).toHaveBeenCalledWith({ keepGroups: false })

      wa.serverAccount = { ...ACCOUNT, includeGroups: true }
      task.finish(true)
      await flushPromises()
      expect(wrapper.find('[aria-labelledby="wa-takeover-title"]').exists()).toBe(false)
      expect(document.activeElement).toBe(row(wrapper, 'Relaying Mac').element.get('.value').element)
    })

    it('keeps it on Try again while WhatsApp starts, then gives it to the row that says how it goes', async () => {
      const task = held('start')
      const start = vi.spyOn(wa, 'start').mockImplementation(task.run)
      wa.bridge = STOPPED
      const wrapper = open()
      const tryAgain = row(wrapper, 'On this Mac').element.get('button')
      await press(tryAgain)
      expect(busyState(tryAgain)).toEqual(BUSY)
      expect(document.activeElement).toBe(tryAgain.element)
      await tryAgain.trigger('click')
      expect(start).toHaveBeenCalledTimes(1)
      expect(start).toHaveBeenLastCalledWith()

      wa.bridge = { ...LINKED, port: null, link: 'unknown' }
      await flushPromises()
      const status = row(wrapper, 'On this Mac')
      expect(status.element.find('button').exists()).toBe(false)
      expect(status.value).toBe('Starting')
      expect(document.activeElement).toBe(status.element.get('.value').element)
      task.finish(true)
      await flushPromises()
    })

    it('keeps it on Take back in while the chat comes back, then on the next chat, and on Messages after the last', async () => {
      const first = held('take-back')
      const takeBackIn = vi.spyOn(wa, 'takeBackIn').mockImplementation(first.run)
      wa.config = { ...CONFIG, leftOut: ['31612345678@s.whatsapp.net', '31687654321@s.whatsapp.net'] }
      const wrapper = open()
      await flushPromises()
      const buttons = () => wrapper.get('[aria-labelledby="wa-left-out"]').findAll('button')
      await press(buttons()[0]!)
      expect(busyState(buttons()[0]!)).toEqual(BUSY)
      // The other chat's button is locked meanwhile, not off, so the focus can go to it.
      expect(busyState(buttons()[1]!)).toEqual({ disabled: undefined, ariaDisabled: 'true', ariaBusy: undefined })
      expect(document.activeElement).toBe(buttons()[0]!.element)
      await buttons()[1]!.trigger('click')
      await buttons()[0]!.trigger('click')
      expect(takeBackIn).toHaveBeenCalledTimes(1)
      expect(takeBackIn).toHaveBeenCalledWith('31612345678@s.whatsapp.net')

      // Back in: its row goes, and the next chat's button has the focus.
      wa.config = { ...CONFIG, leftOut: ['31687654321@s.whatsapp.net'] }
      await flushPromises()
      expect(buttons()).toHaveLength(1)
      expect(document.activeElement).toBe(buttons()[0]!.element)
      first.finish(true)
      await flushPromises()
      expect(busyState(buttons()[0]!)).toEqual(FREE)

      // The last one: the list goes, and Messages above it has the focus.
      const last = held('take-back')
      takeBackIn.mockImplementation(last.run)
      await buttons()[0]!.trigger('click')
      wa.config = { ...CONFIG, leftOut: [] }
      await flushPromises()
      expect(wrapper.find('[aria-labelledby="wa-left-out"]').exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper.get('#wa-messages').element)
      last.finish(true)
      await flushPromises()
    })

    it('keeps it on Stay on Only this Mac while the switch is undone, then gives it to the place', async () => {
      const task = held('mode')
      const stayLocal = vi.spyOn(wa, 'stayLocal').mockImplementation(task.run)
      wa.modeSwitch = { to: 'all', accountId: null, copy: true }
      wa.switchFailing = true
      const wrapper = open()
      const stay = button(wrapper, 'Stay on Only this Mac')
      await press(stay)
      expect(busyState(stay)).toEqual(BUSY)
      expect(document.activeElement).toBe(stay.element)
      await stay.trigger('click')
      expect(stayLocal).toHaveBeenCalledTimes(1)

      // Undone: the notice goes, and the place, Only this Mac, has the focus.
      wa.modeSwitch = null
      wa.switchFailing = false
      await flushPromises()
      expect(wrapper.text()).not.toContain('did not take the switch yet')
      expect(document.activeElement).toBe(wrapper.get('#wa-place').element)
      expect(wrapper.get<HTMLSelectElement>('#wa-place').element.value).toBe('local')
      task.finish(true)
      await flushPromises()
      expect(document.activeElement).toBe(wrapper.get('#wa-place').element)
    })

    it('keeps it on Cancel them while the replies are cancelled, then gives it to the switch, else the relay row', async () => {
      const task = held('cancel')
      const cancelCarried = vi.spyOn(wa, 'cancelCarried').mockImplementation(task.run)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = ACCOUNT
      wa.modeSwitch = { to: 'all', accountId: null, copy: true }
      wa.carried = [{ jid: '31612345678@s.whatsapp.net', text: 'Secret', id: null }]
      const wrapper = open()
      const cancel = button(wrapper, 'Cancel them')
      await press(cancel)
      expect(busyState(cancel)).toEqual(BUSY)
      expect(document.activeElement).toBe(cancel.element)
      await cancel.trigger('click')
      expect(cancelCarried).toHaveBeenCalledTimes(1)

      wa.carried = []
      await flushPromises()
      expect(document.activeElement).toBe(wrapper.get('#wa-switching').element)
      expect(wrapper.get('#wa-switching').text()).toBe('Moving your WhatsApp chats to your Tresso server.')
      task.finish(true)
      await flushPromises()

      // No switch under way any more: the row of the Mac that relays.
      const again = held('cancel')
      cancelCarried.mockImplementation(again.run)
      wa.modeSwitch = null
      wa.carried = [{ jid: '31612345678@s.whatsapp.net', text: 'Secret', id: null }]
      await flushPromises()
      await press(button(wrapper, 'Cancel them'))
      wa.carried = []
      await flushPromises()
      expect(document.activeElement).toBe(row(wrapper, 'Relaying Mac').element.get('.value').element)
      again.finish(true)
      await flushPromises()
    })

    it('keeps it on Disconnect while WhatsApp is disconnected, then gives it to the line that says Not connected', async () => {
      const task = held('disconnect')
      const disconnect = vi.spyOn(wa, 'disconnect').mockImplementation(task.run)
      const wrapper = open()
      await wrapper.get('.disconnect > button').trigger('click')
      await flushPromises()
      const yes = wrapper.get('[aria-labelledby="wa-disconnect-title"] .button-danger')
      await press(yes)
      expect(yes.text()).toBe('Disconnecting…')
      expect(busyState(yes)).toEqual(BUSY)
      expect(document.activeElement).toBe(yes.element)
      expect(wrapper.get('[aria-labelledby="wa-disconnect-title"] .waiting').text()).toBe('Disconnecting… A reply being sent goes out first; this can take up to two minutes.')
      await yes.trigger('click')
      expect(disconnect).toHaveBeenCalledTimes(1)

      wa.config = null
      await flushPromises()
      expect(wrapper.get('.line').text()).toBe('Not connected')
      expect(document.activeElement).toBe(wrapper.get('.line').element)
      task.finish(true)
      await flushPromises()
      expect(document.activeElement).toBe(wrapper.get('.line').element)
    })

    it('gives it to what goes on once Relay from this Mac answers the number question: Use this Mac instead, or the place', async () => {
      const takeOver = held('take-over')
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockImplementation(takeOver.run)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = OTHER_RELAY
      wa.askNumber = 'take-over'
      wa.error = NUMBER_QUESTION
      const wrapper = open()
      await press(button(wrapper, 'Relay from this Mac'))
      // A take-over again, as a press of Use this Mac instead: it is busy with the focus while the row names the other Mac.
      const takeOverButton = row(wrapper, 'Relaying Mac').element.get('button')
      expect(await atFirstMacrotask()).toBe(takeOverButton.element)
      expect(useThisMac).toHaveBeenCalledWith({ number: true, keepGroups: false })
      expect(wrapper.find('[aria-labelledby="wa-number-title"]').exists()).toBe(false)
      expect(takeOverButton.text()).toBe('Taking over…')
      expect(busyState(takeOverButton)).toEqual(BUSY)
      expect(row(wrapper, 'Relaying Mac').value).toBe('Office iMac, online now')
      // Once the row says this Mac relays, it has the focus.
      wa.serverAccount = ACCOUNT
      expect(await atFirstMacrotask()).toBe(row(wrapper, 'Relaying Mac').element.get('.value').element)
      expect(row(wrapper, 'Relaying Mac').value).toBe("Kim's MacBook Pro, this Mac")
      takeOver.finish(true)
      await flushPromises()

      const place = held('mode')
      const switchMode = vi.spyOn(wa, 'switchMode').mockImplementation(place.run)
      wa.config = CONFIG
      wa.serverAccount = OTHER_RELAY
      wa.askNumber = 'mode'
      wa.error = NUMBER_QUESTION
      await flushPromises()
      await press(button(wrapper, 'Relay from this Mac'))
      await flushPromises()
      expect(switchMode).toHaveBeenCalledWith('all', { copy: true, number: true, keepGroups: false })
      expect(document.activeElement).toBe(wrapper.get('#wa-place').element)
      expect(wrapper.get('#wa-place').attributes('aria-disabled')).toBe('true')
      place.finish(true)
      await flushPromises()
    })

    it('gives it back to the step the number question stopped when it is answered Cancel', async () => {
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = OTHER_RELAY
      wa.askNumber = 'take-over'
      wa.error = NUMBER_QUESTION
      const wrapper = open()
      await press(wrapper.get('[aria-labelledby="wa-number-title"]').findAll('button')[1]!)
      await flushPromises()
      expect(wrapper.find('[aria-labelledby="wa-number-title"]').exists()).toBe(false)
      expect(wa.error).toBeNull()
      expect(document.activeElement).toBe(row(wrapper, 'Relaying Mac').element.get('button').element)

      wa.askNumber = 'mode'
      wa.error = NUMBER_QUESTION
      await flushPromises()
      await press(wrapper.get('[aria-labelledby="wa-number-title"]').findAll('button')[1]!)
      await flushPromises()
      expect(document.activeElement).toBe(wrapper.get('#wa-place').element)
    })

    it('opens the number question with the focus on its Cancel, after Use this Mac instead, Use this Mac or Copy', async () => {
      const numberCancel = (wrapper: VueWrapper) => wrapper.get('[aria-labelledby="wa-number-title"]').findAll('button')[1]!.element

      // Use this Mac instead.
      const direct = refusedForNumber('take-over')
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockImplementation(direct.run)
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = OTHER_RELAY
      const first = open()
      await press(row(first, 'Relaying Mac').element.get('button'))
      direct.refuse()
      expect(await atFirstMacrotask()).toBe(numberCancel(first))
      expect(first.get('#wa-number-title').text()).toBe(NUMBER_QUESTION)
      first.unmount()

      // Use this Mac, in the question about group chats.
      const asked = refusedForNumber('take-over')
      useThisMac.mockImplementation(asked.run)
      wa.askNumber = null
      wa.config = { ...CONFIG, mode: 'all', includeGroups: false }
      wa.serverAccount = { ...OTHER_RELAY, includeGroups: true }
      const second = open()
      await row(second, 'Relaying Mac').element.get('button').trigger('click')
      await flushPromises()
      await press(button(second, 'Use this Mac'))
      asked.refuse()
      expect(await atFirstMacrotask()).toBe(numberCancel(second))
      second.unmount()

      // Copy, in the question about the place.
      const copy = refusedForNumber('mode')
      vi.spyOn(wa, 'switchMode').mockImplementation(copy.run)
      wa.askNumber = null
      wa.config = CONFIG
      wa.serverAccount = null
      const third = open()
      await third.get('#wa-place').setValue('all')
      await flushPromises()
      await press(third.get('[aria-labelledby="wa-mode-title"]').findAll('button')[0]!)
      copy.refuse()
      expect(await atFirstMacrotask()).toBe(numberCancel(third))
      third.unmount()
    })

    it('gives it on from Dismiss to the switch, else to the relay row, once the line goes', async () => {
      const dismiss = vi.spyOn(wa, 'dismissCarryCounts').mockImplementation(async () => {
        wa.carryCounts = { lost: 0, cancelled: 0, unsure: 0, notSent: 0 }
      })
      wa.config = { ...CONFIG, mode: 'all' }
      wa.serverAccount = ACCOUNT
      wa.modeSwitch = { to: 'all', accountId: null, copy: true }
      wa.carryCounts = { lost: 0, cancelled: 1, unsure: 0, notSent: 0 }
      const wrapper = open()
      await press(button(wrapper, 'Dismiss'))
      expect(await atFirstMacrotask()).toBe(wrapper.get('#wa-switching').element)
      expect(dismiss).toHaveBeenCalledTimes(1)
      expect(wrapper.text()).not.toContain('was cancelled on another device')

      wa.modeSwitch = null
      wa.carryCounts = { lost: 0, cancelled: 1, unsure: 0, notSent: 0 }
      await flushPromises()
      await press(button(wrapper, 'Dismiss'))
      expect(await atFirstMacrotask()).toBe(row(wrapper, 'Relaying Mac').element.get('.value').element)
    })

    it('closes a number question the connect dialog left when it closes or is done, so no question shows without its title', async () => {
      router.addRoute({ path: '/whatsapp', name: 'whatsapp', component: { template: '<p>Chats</p>' } })
      // The dialog's flow ends with the store's own cancel, which clears the flow's error: the question's words. On this
      // connected, linked Mac it stops and starts nothing.
      const cancel = vi.spyOn(wa, 'cancel')
      const wrapper = open()
      // Close leads back to Settings, Done (the linked step's button) to the chats.
      for (const [leave, to] of [
        ['button[aria-label="Close"]', 'settings-whatsapp'],
        ['.footer button', 'whatsapp'],
      ] as const) {
        await router.push('/settings/whatsapp/connect')
        await flushPromises()
        // A change of the place in the dialog stopped at the number question.
        wa.error = NUMBER_QUESTION
        wa.askNumber = 'mode'
        await flushPromises()
        expect(wrapper.get('dialog [aria-labelledby="wa-number-title"]').text()).toContain(NUMBER_QUESTION)

        await wrapper.get(`dialog ${leave}`).trigger('click')
        await flushPromises()
        expect(router.currentRoute.value.name).toBe(to)
        expect(wrapper.find('dialog').exists()).toBe(false)
        expect(wa.askNumber).toBeNull()
        expect(wa.error).toBeNull()
        expect(wrapper.find('[aria-labelledby="wa-number-title"]').exists()).toBe(false)
        expect(wrapper.findAll('[role="alertdialog"]').filter((question) => question.text().trim() === '')).toEqual([])
      }
      expect(cancel).toHaveBeenCalledTimes(2)
    })

    it('closes the question about group chats once Relay from this Mac took over, the focus on the relay row', async () => {
      const asked = refusedForNumber('take-over')
      const useThisMac = vi.spyOn(wa, 'useThisMac').mockImplementation(asked.run)
      wa.config = { ...CONFIG, mode: 'all', includeGroups: false }
      wa.serverAccount = { ...OTHER_RELAY, includeGroups: true }
      const wrapper = open()
      await row(wrapper, 'Relaying Mac').element.get('button').trigger('click')
      await flushPromises()
      await press(button(wrapper, 'Use this Mac'))
      asked.refuse()
      expect(await atFirstMacrotask()).toBe(wrapper.get('[aria-labelledby="wa-number-title"]').findAll('button')[1]!.element)
      expect(wrapper.find('[aria-labelledby="wa-takeover-title"]').exists()).toBe(true)

      // Relay from this Mac: the take-over again, which gets through.
      const relay = held('take-over')
      useThisMac.mockImplementation(relay.run)
      await press(button(wrapper, 'Relay from this Mac'))
      expect(await atFirstMacrotask()).toBe(row(wrapper, 'Relaying Mac').element.get('button').element)
      expect(useThisMac).toHaveBeenLastCalledWith({ number: true, keepGroups: false })
      wa.serverAccount = { ...ACCOUNT, includeGroups: true }
      relay.finish(true)
      expect(await atFirstMacrotask()).toBe(row(wrapper, 'Relaying Mac').element.get('.value').element)
      await flushPromises()
      expect(wrapper.find('[aria-labelledby="wa-takeover-title"]').exists()).toBe(false)
      expect(document.activeElement).toBe(row(wrapper, 'Relaying Mac').element.get('.value').element)
    })

    it('names each Take back in with its chat, and gives the focus to the one before when the last chat is taken back', async () => {
      const task = held('take-back')
      vi.spyOn(wa, 'takeBackIn').mockImplementation(task.run)
      wa.config = { ...CONFIG, leftOut: ['31612345678@s.whatsapp.net', '31687654321@s.whatsapp.net'] }
      const wrapper = open()
      await flushPromises()
      const buttons = () => wrapper.get('[aria-labelledby="wa-left-out"]').findAll('button')
      expect(buttons().map((takeBack) => [takeBack.text(), takeBack.attributes('aria-label')])).toEqual([
        ['Take back in', 'Take back in +31612345678'],
        ['Take back in', 'Take back in +31687654321'],
      ])

      await press(buttons()[1]!)
      wa.config = { ...CONFIG, leftOut: ['31612345678@s.whatsapp.net'] }
      expect(await atFirstMacrotask()).toBe(buttons()[0]!.element)
      expect(buttons()[0]!.attributes('aria-label')).toBe('Take back in +31612345678')
      task.finish(true)
      await flushPromises()
    })
  })
})
