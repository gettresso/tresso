import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter, RouterLink, RouterView, type Router } from 'vue-router'
import type { SmartInbox, SyncedSmartInbox } from '@tresso/core'
import { useMailStore } from '@/stores/mail'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import SettingsSmartInboxEditView from '../SettingsSmartInboxEditView.vue'

function smartInbox(id: string, builtin: SyncedSmartInbox['builtin'], extra: Partial<SyncedSmartInbox> = {}): SyncedSmartInbox {
  return { id, builtin, name: id, instructions: '', includeSenders: [], excludeSenders: [], verdict: 'know', autoCreateTodo: false, position: 0, ...extra }
}

/** Form validation runs asynchronously; let it and the requests it starts finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** The list page as far as these tests need it: a link per smart inbox and one for a new one. */
const ListStub = defineComponent({
  components: { RouterLink },
  template: `<div>
    <RouterLink :to="{ name: 'settings-smart-inbox', params: { smartInboxId: 'invoices' } }">Edit Invoices</RouterLink>
    <RouterLink :to="{ name: 'settings-smart-inbox', params: { smartInboxId: 'saved' } }">Edit Saved</RouterLink>
    <RouterLink :to="{ name: 'settings-smart-inbox', params: { smartInboxId: 'new' } }">New smart inbox</RouterLink>
  </div>`,
})

/** The settings shell: its menu entry for smart inboxes stays on screen while the page under it changes. */
const Shell = defineComponent({
  components: { RouterLink, RouterView },
  template: `<div><nav><RouterLink :to="{ name: 'settings-smart-inboxes' }">Smart inboxes</RouterLink></nav><RouterView /></div>`,
})

describe('SettingsSmartInboxEditView', () => {
  const requests: { method: string; path: string; body: unknown }[] = []
  /** How the next write answers: as the server would, not at all (no connection), refused, or held until released. */
  let answer: 'normal' | 'offline' | 'refused' | 'broken' | 'held' = 'normal'
  let release: (() => void) | null = null
  /** How a held write answers once it is released: as the server would, or not at all (the connection went). */
  let afterHold: 'normal' | 'offline' = 'normal'
  let router: Router
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    answer = 'normal'
    release = null
    afterHold = 'normal'
    const mail = useMailStore()
    mail.ready = true
    mail.smartInboxes = [
      smartInbox('todo', 'todo', { name: 'To do', verdict: 'do' }),
      smartInbox('invoices', null, { name: 'Invoices', verdict: 'do', includeSenders: ['@supplier.example'], instructions: 'Bills' }),
      smartInbox('newsletters', null, { name: 'Newsletters', verdict: 'know', batchDelivery: true }),
      smartInbox('arabic', null, { name: 'فواتير', verdict: 'know' }),
    ]
    vi.spyOn(mail, 'syncNow').mockResolvedValue()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        if (url.pathname === '/api/v1/batch-delivery') {
          return new Response(JSON.stringify({ times: ['08:00', '12:00', '17:00'], timeZone: 'Europe/Amsterdam', configured: true, nextBatchAt: '2026-10-20T10:00:00Z' }))
        }
        const body = init?.body ? (JSON.parse(String(init.body)) as Partial<SmartInbox>) : undefined
        requests.push({ method, path: url.pathname, body })
        if (answer === 'offline') {
          throw new TypeError('Failed to fetch')
        }
        if (answer === 'refused') {
          return new Response(JSON.stringify({ detail: 'You can have at most 50 smart inboxes' }), { status: 409 })
        }
        if (answer === 'broken') {
          return new Response('Bad gateway', { status: 502 })
        }
        if (answer === 'held') {
          await new Promise<void>((resolve) => {
            release = resolve
          })
          if (afterHold === 'offline') {
            throw new TypeError('Failed to fetch')
          }
        }
        if (method === 'DELETE') {
          return new Response(null, { status: 204 })
        }
        if (body?.name === 'Taken') {
          return new Response(JSON.stringify({ detail: 'name: You already have a smart inbox with this name.', violations: [{ propertyPath: 'name', message: 'You already have a smart inbox with this name.' }] }), { status: 422 })
        }
        return new Response(JSON.stringify(smartInbox('saved', null, body)), { status: method === 'POST' ? 201 : 200 })
      }),
    )
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/smart-inboxes', name: 'settings-smart-inboxes', component: ListStub },
        { path: '/settings/smart-inboxes/:smartInboxId', name: 'settings-smart-inbox', component: SettingsSmartInboxEditView },
        { path: '/settings/batches', name: 'settings-batches', component: { template: '<p>batches</p>' } },
        // A lazy page whose chunk cannot be loaded (offline, or removed by a deploy): its navigation throws.
        { path: '/settings/broken', name: 'settings-broken', component: () => Promise.reject(new Error('Failed to fetch dynamically imported module')) },
      ],
    })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  /** The page inside the settings shell, in the document, so focus can be followed across pages. */
  async function mountFor(id: string): Promise<VueWrapper> {
    await router.push({ name: 'settings-smart-inbox', params: { smartInboxId: id } })
    await router.isReady()
    wrapper = mount(Shell, { global: { plugins: [router] }, attachTo: document.body })
    await settle()
    return wrapper
  }

  function save(page: VueWrapper) {
    return page.get('button[type="submit"]')
  }

  async function submit(page: VueWrapper): Promise<void> {
    await page.get('form').trigger('submit')
    await settle()
  }

  function active(): Element | null {
    return document.activeElement
  }

  async function openDelete(page: VueWrapper): Promise<void> {
    await page.get('button[aria-label="More for this smart inbox"]').trigger('click')
    await settle()
    const item = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((candidate) => candidate.textContent?.trim() === 'Delete smart inbox')
    expect(item?.classList.contains('danger')).toBe(true)
    item!.click()
    await settle()
  }

  it('marks the required fields from the schema', async () => {
    const page = await mountFor('new')

    const required = page.findAll('.field-label').filter((label) => label.find('.required').exists())
    expect(required.map((label) => label.text().replace(/\s*\*\s*\(required\)$/, ''))).toEqual(['Name', 'Verdict for matching mail'])
  })

  it('heads the page by what it edits', async () => {
    const own = await mountFor('invoices')
    expect(own.get('h2').text()).toBe('Edit smart inbox')
    expect(own.text()).toContain('Your own, all accounts. Changes apply to new mail and the last 30 days.')
    own.unmount()

    const builtIn = await mountFor('todo')
    expect(builtIn.text()).toContain('Built in, all accounts. Changes apply to new mail and the last 30 days.')
    builtIn.unmount()

    const fresh = await mountFor('new')
    expect(fresh.get('h2').text()).toBe('New smart inbox')
    expect(fresh.text()).toContain('Your own, all accounts.')
    expect(fresh.get('#smart-inbox-instructions-help').text()).toBe('Describe in plain words what belongs here. Tresso sorts mail by it.')
  })

  it('shows Loading until the synced copy is there, with nothing to save', async () => {
    useMailStore().ready = false
    const page = await mountFor('invoices')

    expect(page.get('[role="status"]').text()).toBe('Loading…')
    expect(page.find('form input').exists()).toBe(false)
    expect(save(page).attributes('aria-disabled')).toBe('true')
    expect(save(page).attributes('disabled')).toBeUndefined()
  })

  it('keeps Save dimmed and doing nothing until something changed', async () => {
    const page = await mountFor('invoices')

    expect(save(page).attributes('aria-disabled')).toBe('true')
    expect(save(page).attributes('disabled')).toBeUndefined()
    ;(save(page).element as HTMLButtonElement).focus()
    await submit(page)
    await page.get('form').trigger('keydown', { key: 's', metaKey: true })
    await settle()
    expect(requests).toEqual([])
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
    expect(page.find('[role="status"]').exists()).toBe(false)
    expect(active()).toBe(save(page).element)

    await page.get('#smart-inbox-name').setValue('Bills')
    await settle()
    expect(save(page).attributes('aria-disabled')).toBeUndefined()

    await page.get('#smart-inbox-name').setValue('Invoices')
    await settle()
    expect(save(page).attributes('aria-disabled')).toBe('true')
  })

  it('offers Save on a new smart inbox once it could be saved', async () => {
    const page = await mountFor('new')

    expect(save(page).attributes('aria-disabled')).toBe('true')
    await page.get('#smart-inbox-name').setValue('Partners')
    await settle()
    expect(save(page).attributes('aria-disabled')).toBeUndefined()
  })

  it('creates a smart inbox with its lists and verdict, then focuses its link on the list', async () => {
    const page = await mountFor('new')

    await page.get('#smart-inbox-name').setValue('Partners')
    const include = page.get('#include-senders')
    await include.setValue('@Partner.example, anna@else.example')
    await include.trigger('keydown', { key: 'Enter' })
    await page.get('input[value="delegate"]').setValue(true)
    await submit(page)

    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/v1/smart-inboxes',
        body: { name: 'Partners', instructions: '', includeSenders: ['@partner.example', 'anna@else.example'], excludeSenders: [], verdict: 'delegate', autoCreateTodo: false, batchDelivery: false },
      },
    ])
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('Edit Saved')
  })

  it('adds an entry on Enter in a list without sending the form', async () => {
    const page = await mountFor('invoices')

    const include = page.get('#include-senders')
    await include.setValue('anna@else.example')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    include.element.dispatchEvent(enter)
    await settle()

    expect(enter.defaultPrevented).toBe(true)
    expect(page.text()).toContain('anna@else.example')
    expect(requests).toEqual([])
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
  })

  it('refuses an entry that is not an address or domain before asking the server, next to its list', async () => {
    const page = await mountFor('invoices')

    const exclude = page.get('#exclude-senders')
    await exclude.setValue('supplier')
    await exclude.trigger('keydown', { key: 'Enter' })
    await submit(page)

    expect(requests).toEqual([])
    expect(page.get('#exclude-error').text()).toBe('Use an address (anna@example.com) or a domain (@example.com).')
    expect(exclude.attributes('aria-invalid')).toBe('true')
    expect(exclude.attributes('aria-describedby')).toBe('exclude-error')
    expect(page.find('#exclude-help').exists()).toBe(false)
    expect(active()).toBe(exclude.element)
  })

  it('asks for a name next to the field and puts the cursor there', async () => {
    const page = await mountFor('invoices')

    const name = page.get('#smart-inbox-name')
    await name.setValue('')
    await submit(page)

    expect(requests).toEqual([])
    expect(page.get('#smart-inbox-name-error').text()).toBe('Give the smart inbox a name.')
    expect(name.attributes('aria-invalid')).toBe('true')
    expect(name.attributes('aria-describedby')).toBe('smart-inbox-name-error')
    expect(active()).toBe(name.element)
  })

  it('sends only what changed', async () => {
    const page = await mountFor('invoices')

    expect((page.get('textarea').element as HTMLTextAreaElement).value).toBe('Bills')
    await page.get('input[value="know"]').setValue(true)
    await submit(page)

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { verdict: 'know' } }])
  })

  it('saves with the keyboard shortcut once something changed', async () => {
    const page = await mountFor('invoices')

    await page.get('input[value="know"]').setValue(true)
    await page.get('form').trigger('keydown', { key: 's', ctrlKey: true })
    await settle()

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { verdict: 'know' } }])
  })

  it('keeps Save dimmed while a save is under way', async () => {
    answer = 'held'
    const page = await mountFor('invoices')

    await page.get('input[value="know"]').setValue(true)
    await page.get('form').trigger('submit')
    await settle()
    expect(save(page).attributes('aria-disabled')).toBe('true')
    expect(save(page).attributes('aria-busy')).toBe('true')
    await page.get('form').trigger('submit')
    await settle()
    expect(requests).toHaveLength(1)

    release!()
    await settle()
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
  })

  it('switches automatic todos on for a smart inbox with the Do verdict', async () => {
    const page = await mountFor('invoices')

    const toggle = page.get('#auto-create-todo')
    expect(toggle.attributes('role')).toBe('switch')
    expect(toggle.attributes('aria-labelledby')).toBe('auto-create-todo-title')
    expect(page.get('#auto-create-todo-title').text()).toBe('Auto-create todos')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-checked')).toBe('true')
    await submit(page)

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { autoCreateTodo: true } }])
  })

  it('switches automatic todos off with another verdict, and locks them with a reason', async () => {
    useMailStore().smartInboxes = [smartInbox('todo', 'todo', { name: 'To do', verdict: 'do', autoCreateTodo: true })]
    const page = await mountFor('todo')
    expect(page.get('#auto-create-todo').attributes('aria-checked')).toBe('true')

    await page.get('input[value="know"]').setValue(true)
    await settle()
    const toggle = page.get('#auto-create-todo')
    expect(toggle.attributes('aria-checked')).toBe('false')
    expect(toggle.attributes('aria-disabled')).toBe('true')
    expect(toggle.attributes('disabled')).toBeUndefined()
    expect(toggle.attributes('aria-describedby')).toBe('auto-create-todo-help')
    expect(page.get('#auto-create-todo-help').text()).toBe('Only available with the Do verdict.')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-checked')).toBe('false')
    await submit(page)

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/todo', body: { verdict: 'know', autoCreateTodo: false } }])
  })

  it('turns batch delivery on and off with the rest of the form', async () => {
    const page = await mountFor('invoices')

    const toggle = page.get('#batch-delivery')
    expect(toggle.attributes('aria-checked')).toBe('false')
    expect(page.get('#batch-delivery-title').text()).toBe('Deliver in batches')
    expect(page.get('#batch-delivery-help').text()).toContain('Holds matches until 08:00, 12:00 and 17:00.')
    expect(page.get('#batch-delivery-help a').text()).toBe('Change batch times')
    await toggle.trigger('click')
    await submit(page)

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { batchDelivery: true } }])

    page.unmount()
    requests.length = 0
    const batched = await mountFor('newsletters')
    expect(batched.get('#batch-delivery').attributes('aria-checked')).toBe('true')
    await batched.get('#batch-delivery').trigger('click')
    await submit(batched)

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/newsletters', body: { batchDelivery: false } }])
  })

  it('shows what the server refused on the field, without the red row', async () => {
    const page = await mountFor('invoices')

    await page.get('#smart-inbox-name').setValue('Taken')
    await submit(page)

    const name = page.get('#smart-inbox-name')
    expect(name.attributes('aria-invalid')).toBe('true')
    expect(page.get('#smart-inbox-name-error').text()).toBe('You already have a smart inbox with this name.')
    expect(active()).toBe(name.element)
    expect(page.find('.attention').exists()).toBe(false)
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
  })

  it('says once that the changes were not saved when the connection fails, and keeps them', async () => {
    answer = 'offline'
    const page = await mountFor('invoices')

    await page.get('input[value="know"]').setValue(true)
    ;(save(page).element as HTMLButtonElement).focus()
    await submit(page)

    const rows = page.findAll('.attention')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.attributes('role')).toBe('status')
    expect(rows[0]!.classes()).toContain('danger')
    expect(rows[0]!.text()).toBe('Your changes were not saved. Check your connection and save again.')
    expect((page.get('input[value="know"]').element as HTMLInputElement).checked).toBe(true)
    expect(save(page).attributes('aria-disabled')).toBeUndefined()
    expect(active()).toBe(save(page).element)
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
  })

  it('gives the server\'s reason when it refused the save as a whole', async () => {
    answer = 'refused'
    const page = await mountFor('new')

    await page.get('#smart-inbox-name').setValue('Partners')
    await submit(page)

    expect(page.get('.attention').text()).toBe('Your changes were not saved. You can have at most 50 smart inboxes.')
  })

  it('says the connection sentence when the server answered without a reason', async () => {
    answer = 'broken'
    const page = await mountFor('invoices')

    await page.get('input[value="know"]').setValue(true)
    await submit(page)

    expect(page.findAll('.attention').map((row) => row.text())).toEqual(['Your changes were not saved. Check your connection and save again.'])
  })

  it('gives the server\'s reason when a delete is refused', async () => {
    answer = 'refused'
    const page = await mountFor('invoices')

    await openDelete(page)
    await page.findAll('[role="alertdialog"] button').find((button) => button.text() === 'Delete smart inbox')!.trigger('click')
    await settle()

    expect(page.findAll('.attention').map((row) => row.text())).toEqual(['The smart inbox was not deleted. You can have at most 50 smart inboxes.'])
  })

  it('cancels back to the list with focus on the link that opened the page', async () => {
    const page = await mountFor('invoices')

    const cancel = page.findAll('a').find((link) => link.text() === 'Cancel')!
    expect(cancel.attributes('href')).toBe('/settings/smart-inboxes')
    await cancel.trigger('click')
    await settle()

    expect(requests).toEqual([])
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('Edit Invoices')
  })

  /** The shared DiscardQuestion: the one in-page question with Keep editing (the delete question has Keep it). */
  function discardQuestion(page: VueWrapper) {
    return page.findAllComponents(DiscardQuestion)[0]?.find('[role="alertdialog"]') ?? page.find('[data-none]')
  }

  async function reply(page: VueWrapper, label: 'Discard changes' | 'Keep editing'): Promise<void> {
    await discardQuestion(page).findAll('button').find((button) => button.text() === label)!.trigger('click')
    await settle()
  }

  it('asks before Cancel throws changes away, and keeping them stays on the page', async () => {
    const page = await mountFor('invoices')

    await page.get('#smart-inbox-name').setValue('Bills')
    const cancel = page.findAll('a').find((link) => link.text() === 'Cancel')!
    ;(cancel.element as HTMLAnchorElement).focus()
    await cancel.trigger('click')
    await settle()

    const ask = discardQuestion(page)
    expect(ask.exists()).toBe(true)
    expect(ask.get('.title').text()).toBe('Discard your changes to Invoices?')
    expect(ask.get('.title [dir="auto"]').text()).toBe('Invoices')
    expect(ask.text()).toContain('They were not saved.')
    expect(active()?.textContent).toBe('Keep editing')

    await reply(page, 'Keep editing')

    expect(discardQuestion(page).exists()).toBe(false)
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
    expect((page.get('#smart-inbox-name').element as HTMLInputElement).value).toBe('Bills')
    expect(active()).toBe(cancel.element)
    expect(requests).toEqual([])
  })

  it('discards the changes on Cancel and goes back to the list', async () => {
    const page = await mountFor('invoices')

    await page.get('#smart-inbox-name').setValue('Bills')
    await page.findAll('a').find((link) => link.text() === 'Cancel')!.trigger('click')
    await settle()
    await reply(page, 'Discard changes')

    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('Edit Invoices')
    expect(requests).toEqual([])
  })

  it('asks before Back leaves a new smart inbox with something typed', async () => {
    const page = await mountFor('new')

    await page.get('#smart-inbox-name').setValue('Partners')
    const back = page.get('a[aria-label="Back to smart inboxes"]')
    await back.trigger('click')
    await settle()

    expect(discardQuestion(page).get('.title').text()).toBe('Discard this new smart inbox?')
    await reply(page, 'Keep editing')
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
    expect((page.get('#smart-inbox-name').element as HTMLInputElement).value).toBe('Partners')

    await back.trigger('click')
    await settle()
    await reply(page, 'Discard changes')

    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('New smart inbox')
    expect(requests).toEqual([])
  })

  it('asks before the settings menu or any other navigation leaves changes behind', async () => {
    const page = await mountFor('invoices')

    await page.get('input[value="know"]').setValue(true)
    await page.get('nav a').trigger('click')
    await settle()

    expect(discardQuestion(page).exists()).toBe(true)
    await reply(page, 'Keep editing')
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
    expect((page.get('input[value="know"]').element as HTMLInputElement).checked).toBe(true)

    void router.push({ name: 'settings-batches' })
    await settle()
    expect(discardQuestion(page).exists()).toBe(true)
    await reply(page, 'Discard changes')

    expect(router.currentRoute.value.name).toBe('settings-batches')
    expect(requests).toEqual([])
  })

  it('asks before the same page opens another smart inbox', async () => {
    const page = await mountFor('invoices')

    await page.get('#smart-inbox-name').setValue('Bills')
    void router.push({ name: 'settings-smart-inbox', params: { smartInboxId: 'newsletters' } })
    await settle()

    expect(discardQuestion(page).exists()).toBe(true)
    await reply(page, 'Discard changes')

    expect(router.currentRoute.value.params.smartInboxId).toBe('newsletters')
    expect((page.get('#smart-inbox-name').element as HTMLInputElement).value).toBe('Newsletters')
  })

  it('does not ask when nothing changed, after a save, after a delete, or when the smart inbox was deleted elsewhere', async () => {
    const untouched = await mountFor('invoices')
    await untouched.get('nav a').trigger('click')
    await settle()
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    untouched.unmount()

    const saved = await mountFor('invoices')
    await saved.get('#smart-inbox-name').setValue('Bills')
    await submit(saved)
    expect(discardQuestion(saved).exists()).toBe(false)
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    saved.unmount()

    const deleted = await mountFor('invoices')
    await deleted.get('#smart-inbox-name').setValue('Bills')
    await openDelete(deleted)
    await deleted.findAll('[role="alertdialog"] button').find((button) => button.text() === 'Delete smart inbox')!.trigger('click')
    await settle()
    expect(discardQuestion(deleted).exists()).toBe(false)
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    deleted.unmount()

    const elsewhere = await mountFor('newsletters')
    await elsewhere.get('#smart-inbox-name').setValue('Letters')
    const mail = useMailStore()
    mail.smartInboxes = mail.smartInboxes.filter((smartInbox) => smartInbox.id !== 'newsletters')
    await settle()
    expect(discardQuestion(elsewhere).exists()).toBe(false)
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
  })

  it('cancels a new smart inbox with focus on New smart inbox', async () => {
    const page = await mountFor('new')

    await page.get('a[aria-label="Back to smart inboxes"]').trigger('click')
    await settle()

    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('New smart inbox')
  })

  it('offers no More menu on a built-in or a new smart inbox', async () => {
    const builtIn = await mountFor('todo')
    expect(builtIn.find('button[aria-label="More for this smart inbox"]').exists()).toBe(false)
    expect(builtIn.text()).not.toContain('Delete smart inbox')
    builtIn.unmount()

    const fresh = await mountFor('new')
    expect(fresh.find('button[aria-label="More for this smart inbox"]').exists()).toBe(false)
  })

  it('asks before deleting, with focus on Keep it, and keeping returns focus to More', async () => {
    const page = await mountFor('invoices')

    await openDelete(page)
    const ask = page.get('[role="alertdialog"]')
    expect(page.get('#delete-title').text()).toBe('Delete Invoices?')
    expect(page.get('#delete-text').text()).toBe('Its mail is sorted again into the other smart inboxes, on every device.')
    expect(ask.attributes('aria-labelledby')).toBe('delete-title')
    expect(active()?.textContent?.trim()).toBe('Keep it')

    await page.findAll('button').find((button) => button.text() === 'Keep it')!.trigger('click')
    await settle()

    expect(page.find('[role="alertdialog"]').exists()).toBe(false)
    expect(active()).toBe(page.get('button[aria-label="More for this smart inbox"]').element)
    expect(requests).toEqual([])
  })

  it('shows a typed name as text in its own direction', async () => {
    const page = await mountFor('arabic')

    await openDelete(page)
    const name = page.get('#delete-title [dir="auto"]')
    expect(name.text()).toBe('فواتير')
    expect(page.get('#smart-inbox-name').attributes('dir')).toBe('auto')
  })

  it('deletes the user\'s own smart inbox and focuses Smart inboxes in the menu', async () => {
    const page = await mountFor('invoices')

    await openDelete(page)
    await page.findAll('[role="alertdialog"] button').find((button) => button.text() === 'Delete smart inbox')!.trigger('click')
    await settle()

    expect(requests).toEqual([{ method: 'DELETE', path: '/api/v1/smart-inboxes/invoices', body: undefined }])
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('Smart inboxes')
  })

  it('draws the delete question as every in-page confirmation, with the danger and quiet buttons', async () => {
    const page = await mountFor('invoices')

    await openDelete(page)
    const ask = page.get('[role="alertdialog"]')
    expect(ask.classes()).toContain('confirm')
    const [remove, keep] = ask.findAll('button')
    expect(remove!.classes()).toEqual(expect.arrayContaining(['button', 'button-danger']))
    expect(keep!.classes()).toEqual(expect.arrayContaining(['button', 'button-quiet']))
  })

  it('lands focus once after a delete while the synced copy already lost the smart inbox', async () => {
    const mail = useMailStore()
    vi.mocked(mail.syncNow).mockImplementation(async () => {
      mail.smartInboxes = mail.smartInboxes.filter((smartInbox) => smartInbox.id !== 'invoices')
    })
    const navigations: string[] = []
    router.afterEach((to) => {
      navigations.push(String(to.name))
    })
    const page = await mountFor('invoices')
    navigations.length = 0

    await openDelete(page)
    await page.findAll('[role="alertdialog"] button').find((button) => button.text() === 'Delete smart inbox')!.trigger('click')
    await settle()

    expect(requests).toEqual([{ method: 'DELETE', path: '/api/v1/smart-inboxes/invoices', body: undefined }])
    expect(navigations).toEqual(['settings-smart-inboxes'])
    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('Smart inboxes')
  })

  it('leaves for the list with focus on Smart inboxes when the smart inbox is deleted elsewhere while focus is in the form', async () => {
    const page = await mountFor('invoices')

    ;(page.get('#smart-inbox-name').element as HTMLInputElement).focus()
    const mail = useMailStore()
    mail.smartInboxes = mail.smartInboxes.filter((smartInbox) => smartInbox.id !== 'invoices')
    await settle()

    expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    expect(active()?.textContent).toBe('Smart inboxes')
  })

  it('keeps the question when the delete fails, and says so once', async () => {
    answer = 'offline'
    const page = await mountFor('invoices')

    await openDelete(page)
    const remove = page.findAll('[role="alertdialog"] button').find((button) => button.text() === 'Delete smart inbox')!
    ;(remove.element as HTMLButtonElement).focus()
    await remove.trigger('click')
    await settle()

    expect(page.findAll('.attention').map((row) => row.text())).toEqual(['The smart inbox was not deleted. Check your connection and try again.'])
    expect(page.find('[role="alertdialog"]').exists()).toBe(true)
    expect(active()).toBe(remove.element)
    expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
  })

  describe('while a save is on its way', () => {
    /** Renames Invoices to Bills and holds the save. */
    async function startHeldSave(page: VueWrapper): Promise<void> {
      answer = 'held'
      await page.get('#smart-inbox-name').setValue('Bills')
      await page.get('form').trigger('submit')
      await settle()
    }

    function chips(page: VueWrapper, list: 'include' | 'exclude'): string[] {
      return page.findAll('.senders')[list === 'include' ? 0 : 1]!.findAll('.chip').map((chip) => chip.text())
    }

    it('locks every control of the form, says why, and an edit tried meanwhile changes nothing and loses nothing', async () => {
      const page = await mountFor('invoices')
      await startHeldSave(page)

      const why = page.get('#smart-inbox-saving')
      expect(why.text()).toBe('Your changes are being saved.')
      expect(why.attributes('hidden')).toBeDefined()
      const name = page.get('#smart-inbox-name')
      expect(name.attributes('readonly')).toBeDefined()
      expect(name.attributes('aria-describedby')).toBe('smart-inbox-saving')
      const instructions = page.get('#smart-inbox-instructions')
      expect(instructions.attributes('readonly')).toBeDefined()
      expect(instructions.attributes('aria-describedby')).toBe('smart-inbox-instructions-help smart-inbox-saving')
      expect(page.findAll('.senders').map((list) => list.classes().includes('locked'))).toEqual([true, true])
      expect(page.get('#include-senders').attributes('readonly')).toBeDefined()
      const removeSupplier = page.get('button[aria-label="Remove @supplier.example"]')
      expect(removeSupplier.attributes('aria-disabled')).toBe('true')
      expect(removeSupplier.attributes('aria-describedby')).toBe('smart-inbox-saving')
      expect(removeSupplier.attributes('disabled')).toBeUndefined()
      expect(page.get('#include-senders').attributes('aria-describedby')).toBe('include-help smart-inbox-saving')
      expect(page.get('#exclude-senders').attributes('aria-describedby')).toBe('exclude-help smart-inbox-saving')
      const verdicts = page.findAll('input[name="verdict"]')
      expect(verdicts.every((radio) => radio.attributes('aria-disabled') === 'true' && radio.attributes('aria-describedby') === 'smart-inbox-saving')).toBe(true)
      expect(page.get('.segments').classes()).toContain('locked')
      for (const [id, help] of [
        ['auto-create-todo', 'auto-create-todo-help'],
        ['batch-delivery', 'batch-delivery-help'],
      ] as const) {
        const toggle = page.get(`#${id}`)
        expect(toggle.attributes('aria-disabled')).toBe('true')
        expect(toggle.attributes('disabled')).toBeUndefined()
        expect(toggle.attributes('aria-describedby')).toBe(`${help} smart-inbox-saving`)
      }

      await page.get('input[value="know"]').setValue(true)
      await page.get('#auto-create-todo').trigger('click')
      await page.get('#batch-delivery').trigger('click')
      const include = page.get('#include-senders')
      await include.setValue('anna@else.example')
      const comma = new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true })
      include.element.dispatchEvent(comma)
      const paste = new Event('paste', { bubbles: true, cancelable: true })
      include.element.dispatchEvent(paste)
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      include.element.dispatchEvent(enter)
      await include.trigger('blur')
      await page.get('button[aria-label="Remove @supplier.example"]').trigger('click')
      const backspace = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
      page.get('#exclude-senders').element.dispatchEvent(backspace)
      await settle()

      expect(enter.defaultPrevented).toBe(true)
      expect(comma.defaultPrevented).toBe(true)
      expect(paste.defaultPrevented).toBe(true)
      expect(verdicts.map((radio) => (radio.element as HTMLInputElement).checked)).toEqual(verdicts.map((radio) => radio.attributes('value') === 'do'))
      expect(page.get('.segment.on input').attributes('value')).toBe('do')
      expect(page.get('#auto-create-todo').attributes('aria-checked')).toBe('false')
      expect(page.get('#batch-delivery').attributes('aria-checked')).toBe('false')
      expect(chips(page, 'include')).toEqual(['@supplier.example'])
      // The field is read only: typing does not reach it.
      expect((include.element as HTMLInputElement).value).toBe('')
      expect(requests).toHaveLength(1)

      release!()
      await settle()

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
      expect(discardQuestion(page).exists()).toBe(false)
    })

    it('lets a leave asked for meanwhile wait for the save, and go there without a question once it saved', async () => {
      const page = await mountFor('invoices')
      await startHeldSave(page)

      const left = router.push({ name: 'settings-batches' })
      await settle()
      expect(discardQuestion(page).exists()).toBe(false)
      expect(router.currentRoute.value.name).toBe('settings-smart-inbox')

      release!()
      await left
      await settle()

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
      expect(router.currentRoute.value.name).toBe('settings-batches')
      expect(page.find('form').exists()).toBe(false)
      expect(page.text()).toContain('batches')
    })

    it('asks about the changes once the save the leave waited for failed, and the form is open again', async () => {
      const page = await mountFor('invoices')
      afterHold = 'offline'
      await startHeldSave(page)

      const stayed = router.push({ name: 'settings-batches' })
      await settle()
      expect(discardQuestion(page).exists()).toBe(false)

      release!()
      await settle()

      expect(discardQuestion(page).get('.title').text()).toBe('Discard your changes to Invoices?')
      expect(page.findAll('.attention').map((row) => row.text())).toEqual(['Your changes were not saved. Check your connection and save again.'])
      const name = page.get('#smart-inbox-name')
      expect(name.attributes('readonly')).toBeUndefined()
      expect(name.attributes('aria-describedby')).toBeUndefined()
      expect(page.find('#smart-inbox-saving').exists()).toBe(true)
      expect(page.get('#batch-delivery').attributes('aria-disabled')).toBeUndefined()

      await reply(page, 'Keep editing')
      await stayed
      expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
      expect((name.element as HTMLInputElement).value).toBe('Bills')
    })

    it('lets Back in the browser wait for the save and then go back, without adding a step to the history', async () => {
      await router.push({ name: 'settings-smart-inboxes' })
      const page = await mountFor('invoices')
      await startHeldSave(page)

      router.back()
      await settle()
      expect(discardQuestion(page).exists()).toBe(false)
      expect(router.currentRoute.value.name).toBe('settings-smart-inbox')

      release!()
      await settle()
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')

      // Back went back: Forward returns to the smart inbox, which a new step pushed on top would have cut off.
      router.forward()
      await settle()
      expect(router.currentRoute.value.fullPath).toBe('/settings/smart-inboxes/invoices')
      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
    })

    for (const link of ['Cancel', 'Back to smart inboxes']) {
      it(`lets ${link} wait for the save, then return to the list without a question`, async () => {
        const page = await mountFor('invoices')
        await startHeldSave(page)

        const anchor = page.findAll('a').find((candidate) => candidate.text() === link || candidate.attributes('aria-label') === link)!
        await anchor.trigger('click')
        await settle()
        expect(discardQuestion(page).exists()).toBe(false)
        expect(router.currentRoute.value.name).toBe('settings-smart-inbox')

        release!()
        await settle()
        expect(discardQuestion(page).exists()).toBe(false)
        expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
        expect(active()?.textContent).toBe('Edit Invoices')
        expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
      })
    }

    it('goes where the user asked when Save is pressed while the question about the changes is open', async () => {
      const navigations: string[] = []
      router.afterEach((to, _from, failure) => void navigations.push(`${String(to.name)}${failure ? ' (failed)' : ''}`))
      const page = await mountFor('invoices')
      await page.get('#smart-inbox-name').setValue('Bills')
      await settle()
      navigations.length = 0

      const left = router.push({ name: 'settings-batches' })
      await settle()
      expect(discardQuestion(page).exists()).toBe(true)

      answer = 'held'
      await page.get('form').trigger('submit')
      await settle()
      expect(discardQuestion(page).exists()).toBe(false)
      release!()
      expect(await left).toBeUndefined()
      await settle()

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
      expect(router.currentRoute.value.name).toBe('settings-batches')
      expect(navigations).toEqual(['settings-batches'])
    })

    it('takes what is typed in a sender list with a save from the keyboard, so it is not lost', async () => {
      const page = await mountFor('invoices')
      const include = page.get('#include-senders')
      await include.setValue('anna@else.example')
      ;(include.element as HTMLInputElement).focus()

      await include.trigger('keydown', { key: 's', ctrlKey: true })
      await settle()

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { includeSenders: ['@supplier.example', 'anna@else.example'] } }])
    })
  })

  describe('while a delete is on its way', () => {
    /** Opens the delete question and presses Delete smart inbox, with the delete held. */
    async function startHeldDelete(page: VueWrapper) {
      await openDelete(page)
      answer = 'held'
      const remove = page.findAll('[role="alertdialog"] button').find((button) => button.text() === 'Delete smart inbox')!
      ;(remove.element as HTMLButtonElement).focus()
      await remove.trigger('click')
      await settle()
      return remove
    }

    function syncCopy(): void {
      const mail = useMailStore()
      mail.smartInboxes = mail.smartInboxes.map((smartInbox) => ({ ...smartInbox }))
    }

    it('keeps the delete question and the focus when a sync brings a new copy while the question is open', async () => {
      const page = await mountFor('invoices')
      await openDelete(page)
      expect(active()?.textContent?.trim()).toBe('Keep it')

      syncCopy()
      await settle()

      expect(page.find('.confirm[role="alertdialog"]').exists()).toBe(true)
      expect(active()?.textContent?.trim()).toBe('Keep it')
    })

    it('keeps the question and the focus through a sync, and shows a failure next to that question', async () => {
      afterHold = 'offline'
      const page = await mountFor('invoices')
      const remove = await startHeldDelete(page)

      syncCopy()
      await settle()
      expect(page.find('.confirm[role="alertdialog"]').exists()).toBe(true)
      expect(active()).toBe(remove.element)

      release!()
      await settle()
      expect(page.findAll('.attention').map((row) => row.text())).toEqual(['The smart inbox was not deleted. Check your connection and try again.'])
      expect(page.find('.confirm[role="alertdialog"]').exists()).toBe(true)
      expect(active()).toBe(remove.element)
    })

    it('holds a leave until the delete is done, then goes there once, without the way back to the list', async () => {
      const navigations: string[] = []
      const page = await mountFor('invoices')
      router.afterEach((to, _from, failure) => void navigations.push(`${String(to.name)}${failure ? ' (failed)' : ''}`))
      await page.get('#smart-inbox-name').setValue('Bills')
      await startHeldDelete(page)

      const left = router.push({ name: 'settings-batches' })
      await settle()
      expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
      expect(discardQuestion(page).exists()).toBe(false)

      release!()
      expect(await left).toBeUndefined()
      await settle()

      expect(requests).toEqual([{ method: 'DELETE', path: '/api/v1/smart-inboxes/invoices', body: undefined }])
      expect(router.currentRoute.value.name).toBe('settings-batches')
      expect(navigations).toEqual(['settings-batches'])
    })

    it('drops a leave asked for during a delete that failed, and stays with the failure shown', async () => {
      afterHold = 'offline'
      const page = await mountFor('invoices')
      const remove = await startHeldDelete(page)

      const left = router.push({ name: 'settings-batches' })
      await settle()
      release!()
      expect(await left).toBeDefined()
      await settle()

      expect(router.currentRoute.value.name).toBe('settings-smart-inbox')
      expect(page.findAll('.attention').map((row) => row.text())).toEqual(['The smart inbox was not deleted. Check your connection and try again.'])
      expect(page.find('.confirm[role="alertdialog"]').exists()).toBe(true)
      expect(discardQuestion(page).exists()).toBe(false)
      expect(active()).toBe(remove.element)
    })

    it('returns to the list when the leave a delete let go could not load its page', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const page = await mountFor('invoices')
      await startHeldDelete(page)

      const left = router.push({ name: 'settings-broken' }).catch(() => 'failed')
      await settle()
      release!()
      expect(await left).toBe('failed')
      await settle()

      expect(requests).toEqual([{ method: 'DELETE', path: '/api/v1/smart-inboxes/invoices', body: undefined }])
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
      expect(page.find('.confirm[role="alertdialog"]').exists()).toBe(false)
    })

    it('treats another smart inbox opened by a leave the delete held as a page of its own', async () => {
      const page = await mountFor('invoices')
      await startHeldDelete(page)

      const left = router.push({ name: 'settings-smart-inbox', params: { smartInboxId: 'newsletters' } })
      await settle()
      release!()
      expect(await left).toBeUndefined()
      await settle()
      expect(router.currentRoute.value.params.smartInboxId).toBe('newsletters')
      expect((page.get('#smart-inbox-name').element as HTMLInputElement).value).toBe('Newsletters')

      // Deleted on another device: this page closes, as it does for any smart inbox gone elsewhere.
      const mail = useMailStore()
      mail.smartInboxes = mail.smartInboxes.filter((smartInbox) => smartInbox.id !== 'invoices' && smartInbox.id !== 'newsletters')
      await settle()
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    })
  })

  describe('when a navigation cannot load its page', () => {
    /** What reaches the console; the page itself prints nothing, so the tests read quietly. */
    let printed: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      printed = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    })

    /**
     * Holds every navigation to Batched delivery in a global guard until the returned function is called: a slow page,
     * so a second navigation can cancel it.
     */
    function slowBatches(): () => void {
      let open!: () => void
      const gate = new Promise<void>((resolve) => {
        open = resolve
      })
      router.beforeEach(async (to) => {
        if (to.name === 'settings-batches') {
          await gate
        }
        return true
      })
      return open
    }

    /** Successful navigations from now on, by route name. */
    function arrivals(): string[] {
      const names: string[] = []
      router.afterEach((to, _from, failure) => {
        if (failure === undefined) names.push(String(to.name))
      })
      return names
    }

    it('prints nothing itself: the router module prints every failed navigation once (router/__tests__)', async () => {
      await mountFor('invoices')

      await router.push({ name: 'settings-broken' }).catch(() => undefined)
      await settle()

      // This test router has no handler of the app's router module, and the page's own listener keeps vue-router quiet.
      expect(printed).not.toHaveBeenCalled()
    })

    it('returns to the list once after a save, when the leave it let go is cancelled by one that cannot load', async () => {
      answer = 'held'
      const page = await mountFor('invoices')
      const open = slowBatches()
      const names = arrivals()
      await page.get('#smart-inbox-name').setValue('Bills')
      await page.get('form').trigger('submit')
      await settle()

      const slow = router.push({ name: 'settings-batches' })
      await settle()
      release!()
      await settle()
      expect(await router.push({ name: 'settings-broken' }).catch(() => 'failed')).toBe('failed')
      await settle()
      open()
      await slow
      await settle()

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
      expect(names).toEqual(['settings-smart-inboxes'])
    })

    it('returns to the list once after a delete, when the leave it let go is cancelled by one that cannot load', async () => {
      const page = await mountFor('invoices')
      const open = slowBatches()
      const names = arrivals()
      await openDelete(page)
      answer = 'held'
      await page.findAll('[role="alertdialog"] button').find((button) => button.text() === 'Delete smart inbox')!.trigger('click')
      await settle()

      const slow = router.push({ name: 'settings-batches' })
      await settle()
      release!()
      await settle()
      expect(await router.push({ name: 'settings-broken' }).catch(() => 'failed')).toBe('failed')
      await settle()
      open()
      await slow
      await settle()

      expect(requests).toEqual([{ method: 'DELETE', path: '/api/v1/smart-inboxes/invoices', body: undefined }])
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
      expect(names).toEqual(['settings-smart-inboxes'])
    })

    it('forgets it, so the next save still returns to the list', async () => {
      const page = await mountFor('invoices')

      expect(await router.push({ name: 'settings-broken' }).catch(() => 'failed')).toBe('failed')
      await settle()
      expect(router.currentRoute.value.name).toBe('settings-smart-inbox')

      await page.get('#smart-inbox-name').setValue('Bills')
      await submit(page)

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
    })

    it('returns to the list after a save when the leave it let go could not load its page', async () => {
      answer = 'held'
      const page = await mountFor('invoices')
      await page.get('#smart-inbox-name').setValue('Bills')
      await page.get('form').trigger('submit')
      await settle()

      const left = router.push({ name: 'settings-broken' }).catch(() => 'failed')
      await settle()
      release!()
      expect(await left).toBe('failed')
      await settle()

      expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/smart-inboxes/invoices', body: { name: 'Bills' } }])
      expect(router.currentRoute.value.name).toBe('settings-smart-inboxes')
      expect(active()?.textContent).toBe('Edit Invoices')
    })
  })
})
