import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { SenderRule, SyncedSmartInbox } from '@tresso/core'
import { useMailStore } from '@/stores/mail'
import SettingsSmartInboxesView from '../SettingsSmartInboxesView.vue'

function smartInbox(id: string, builtin: SyncedSmartInbox['builtin'], extra: Partial<SyncedSmartInbox> = {}): SyncedSmartInbox {
  return { id, builtin, name: id, instructions: '', includeSenders: [], excludeSenders: [], verdict: 'know', autoCreateTodo: false, position: 0, ...extra }
}

function rule(id: string, sender: string, smartInboxId: string, verdict: SenderRule['verdict']): SenderRule {
  return { id, sender, smartInboxId, verdict, updatedAt: '2026-11-01T10:00:00Z' }
}

/** The line icon path of a smart inbox the user made (AppIcon `filter`). */
const FILTER = 'M4 5h16l-6 8v5l-4 2v-7z'
/** The line icon path of the built-in Spam (AppIcon `shieldAlert`), first part. */
const SHIELD = 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z'

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('SettingsSmartInboxesView', () => {
  let router: Router
  let rules: SenderRule[] | 'fail'
  /** How a Forget fails: with a problem detail, with a body that has none, or not at all. */
  let failForget: 'detail' | 'bare' | 'crash' | false
  /** While set, a Forget waits for it before the server answers. */
  let forgetHeld: Promise<void> | null
  let times: string[]
  const requests: { method: string; path: string }[] = []
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    rules = [rule('r1', 'billing@vendor.example', 'invoices', 'do'), rule('r2', '@airline.example', 'travel', null)]
    failForget = false
    forgetHeld = null
    times = ['08:00', '12:00', '17:00']
    const mail = useMailStore()
    mail.ready = true
    mail.smartInboxes = [
      smartInbox('todo', 'todo', { name: 'To do', verdict: 'do' }),
      smartInbox('notification', 'notification', { name: 'Notifications', verdict: 'know', batchDelivery: true }),
      smartInbox('spam', 'spam', { name: 'Spam', verdict: 'none' }),
      smartInbox('invoices', null, { name: 'Invoices', verdict: 'do', instructions: 'Invoices, payment reminders and receipts' }),
      smartInbox('escalations', null, { name: 'Customer escalations', verdict: 'delegate', includeSenders: ['@customer.example'] }),
      smartInbox('travel', null, { name: 'Travel', verdict: 'know', batchDelivery: true, includeSenders: ['@airline.example', '@hotel.example'] }),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        requests.push({ method, path: url.pathname })
        if (url.pathname === '/api/v1/batch-delivery') {
          return new Response(JSON.stringify({ times, timeZone: 'Europe/Amsterdam', configured: true, nextBatchAt: '2026-11-30T11:00:00Z' }))
        }
        if (url.pathname === '/api/v1/sender-rules') {
          return rules === 'fail' ? new Response(JSON.stringify({ detail: 'Server error' }), { status: 500 }) : new Response(JSON.stringify(rules))
        }
        if (url.pathname.startsWith('/api/v1/sender-rules/') && method === 'DELETE') {
          await forgetHeld
          if (failForget === 'detail') {
            return new Response(JSON.stringify({ detail: 'This rule belongs to a smart inbox that is being deleted.' }), { status: 409 })
          }
          if (failForget === 'crash') {
            // A server error as production answers it: API Platform puts the status text in the detail.
            return new Response(JSON.stringify({ type: '/errors/500', title: 'Internal Server Error', status: 500, detail: 'Internal Server Error' }), { status: 500, headers: { 'Content-Type': 'application/problem+json' } })
          }
          if (failForget === 'bare') {
            return new Response('upstream timeout', { status: 502 })
          }
          return new Response(null, { status: 204 })
        }
        return new Response(JSON.stringify({ detail: 'Not found' }), { status: 404 })
      }),
    )
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/smart-inboxes', name: 'settings-smart-inboxes', component: SettingsSmartInboxesView },
        { path: '/settings/smart-inboxes/:smartInboxId', name: 'settings-smart-inbox', component: { template: '<p>edit</p>' } },
        { path: '/settings/batches', name: 'settings-batches', component: { template: '<p>batches</p>' } },
      ],
    })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  async function mountView(): Promise<VueWrapper> {
    await router.push({ name: 'settings-smart-inboxes' })
    await router.isReady()
    wrapper = mount(SettingsSmartInboxesView, { global: { plugins: [router] }, attachTo: document.body })
    await settle()
    return wrapper
  }

  function list(view: VueWrapper, label: string) {
    const heading = view.findAll('h3').find((h) => h.text() === label)
    expect(heading, `a list titled ${label}`).toBeDefined()
    return view.get(`section[aria-labelledby="${heading!.attributes('id')}"] [role="list"]`)
  }

  function rows(view: VueWrapper, label: string) {
    return list(view, label).findAll('[role="listitem"]')
  }

  it('has the page heading once, its line and New smart inbox as the one primary button', async () => {
    const view = await mountView()

    expect(view.findAll('h2').map((h) => h.text())).toEqual(['Smart inboxes'])
    expect(view.text()).toContain('They group your mail across all accounts. Changes apply to new mail and the last 30 days.')
    const primary = view.findAll('.button-primary')
    expect(primary).toHaveLength(1)
    expect(primary[0]!.text()).toBe('New smart inbox')
    expect(primary[0]!.attributes('href')).toBe('/settings/smart-inboxes/new')
  })

  it('shows the built-in and the own smart inboxes as two lists with their line and meta', async () => {
    const view = await mountView()

    expect(view.findAll('h3').map((h) => h.text())).toEqual(['Built in', 'Your own', 'Remembered senders'])
    const builtIn = rows(view, 'Built in')
    expect(builtIn.map((row) => row.find('.title').text())).toEqual(['To do', 'Notifications', 'Spam'])
    expect(builtIn.map((row) => row.find('.line').text())).toEqual(['Mail that asks you to act', 'Automated messages from apps and services', 'Junk, phishing and scams'])
    expect(builtIn.map((row) => row.find('.meta').text())).toEqual(['Do', 'Know, in batches', 'None'])

    const own = rows(view, 'Your own')
    expect(own.map((row) => row.find('.title').text())).toEqual(['Invoices', 'Customer escalations', 'Travel'])
    expect(own.map((row) => row.find('.line').text())).toEqual(['Invoices, payment reminders and receipts', '1 sender included', '2 senders included'])
    expect(own.map((row) => row.find('.meta').text())).toEqual(['Do', 'Hand over', 'Know, in batches'])
    // The user's text reads in its own direction.
    expect(own[0]!.find('.title [dir="auto"]').exists()).toBe(true)
    expect(own[0]!.find('.line [dir="auto"]').exists()).toBe(true)
    // No pill and no "Built in" tag any more: the verdict is quiet meta.
    expect(view.find('.tag').exists()).toBe(false)
    expect(view.find('table').exists()).toBe(false)
  })

  it('gives each row one Edit link to that smart inbox, named after it', async () => {
    const view = await mountView()

    const edits = view.findAll('[role="listitem"] a').filter((link) => link.text() === 'Edit')
    expect(edits.map((link) => link.attributes('aria-label'))).toEqual(['Edit To do', 'Edit Notifications', 'Edit Spam', 'Edit Invoices', 'Edit Customer escalations', 'Edit Travel'])
    expect(edits.map((link) => link.attributes('href'))).toEqual([
      '/settings/smart-inboxes/todo',
      '/settings/smart-inboxes/notification',
      '/settings/smart-inboxes/spam',
      '/settings/smart-inboxes/invoices',
      '/settings/smart-inboxes/escalations',
      '/settings/smart-inboxes/travel',
    ])
  })

  it('draws the icon from the built-in kind, so an own smart inbox named like a built-in one keeps the filter', async () => {
    const mail = useMailStore()
    mail.smartInboxes = [smartInbox('spam', 'spam', { name: 'Spam', verdict: 'none' }), smartInbox('mine', null, { name: 'Spam', verdict: 'none' })]
    const view = await mountView()

    const builtInIcon = rows(view, 'Built in')[0]!.find('.tile svg').html()
    const ownIcon = rows(view, 'Your own')[0]!.find('.tile svg').html()
    expect(builtInIcon).toContain(SHIELD)
    expect(builtInIcon).not.toContain(FILTER)
    expect(ownIcon).toContain(FILTER)
    expect(ownIcon).not.toContain(SHIELD)
  })

  it('leaves out Your own when the user made none', async () => {
    const mail = useMailStore()
    mail.smartInboxes = mail.smartInboxes.filter((s) => s.builtin !== null)
    const view = await mountView()

    expect(view.findAll('h3').map((h) => h.text())).toEqual(['Built in', 'Remembered senders'])
    expect(rows(view, 'Built in')).toHaveLength(3)
  })

  it('says when batches arrive and links to the batch times', async () => {
    const view = await mountView()

    const line = view.get('.batches')
    expect(line.text()).toBe('Batches arrive at 08:00, 12:00 and 17:00. Change batch times')
    expect(line.get('a').attributes('href')).toBe('/settings/batches')
  })

  it('names one batch time alone', async () => {
    times = ['09:30']
    const view = await mountView()

    expect(view.get('.batches').text()).toBe('Batches arrive at 09:30. Change batch times')
  })

  it('shows the remembered senders with where they go', async () => {
    const view = await mountView()

    expect(view.text()).toContain('When you move a conversation, Tresso remembers it for the sender.')
    const remembered = rows(view, 'Remembered senders')
    expect(remembered.map((row) => row.find('.title').text())).toEqual(['billing@vendor.example', '@airline.example'])
    expect(remembered.map((row) => row.find('.line').text())).toEqual(['Invoices, Do', 'Travel'])
    expect(remembered.map((row) => row.get('button').attributes('aria-label'))).toEqual(['Forget billing@vendor.example', 'Forget @airline.example'])
    expect(remembered[0]!.find('.title [dir="auto"]').exists()).toBe(true)
  })

  it('forgets a sender, removes its row and moves focus to the next Forget button', async () => {
    const view = await mountView()

    const first = rows(view, 'Remembered senders')[0]!.get('button')
    ;(first.element as HTMLButtonElement).focus()
    await first.trigger('click')
    await settle()

    expect(requests).toContainEqual({ method: 'DELETE', path: '/api/v1/sender-rules/r1' })
    const left = rows(view, 'Remembered senders')
    expect(left.map((row) => row.find('.title').text())).toEqual(['@airline.example'])
    expect(document.activeElement).toBe(left[0]!.get('button').element)
  })

  it('shows Nothing remembered yet after the last sender is forgotten, with focus on it', async () => {
    rules = [rule('r1', 'billing@vendor.example', 'invoices', 'do')]
    const view = await mountView()

    const button = rows(view, 'Remembered senders')[0]!.get('button')
    ;(button.element as HTMLButtonElement).focus()
    await button.trigger('click')
    await settle()

    const empty = view.get('.empty')
    expect(empty.text()).toBe('Nothing remembered yet.')
    expect(document.activeElement).toBe(empty.element)
  })

  it('keeps a sender that could not be forgotten and gives the server\'s reason on its row', async () => {
    failForget = 'detail'
    const view = await mountView()

    const button = rows(view, 'Remembered senders')[0]!.get('button')
    ;(button.element as HTMLButtonElement).focus()
    await button.trigger('click')
    await settle()

    const remembered = rows(view, 'Remembered senders')
    expect(remembered).toHaveLength(2)
    const attention = remembered[0]!.get('.attention')
    expect(attention.attributes('role')).toBe('status')
    expect(attention.text()).toBe('This rule belongs to a smart inbox that is being deleted.')
    expect(remembered[1]!.find('.attention').exists()).toBe(false)
    expect(document.activeElement).toBe(button.element)

    // Trying again clears the message, and succeeds once the server agrees.
    failForget = false
    await button.trigger('click')
    await settle()
    expect(rows(view, 'Remembered senders').map((row) => row.find('.title').text())).toEqual(['@airline.example'])
    expect(view.find('.attention').exists()).toBe(false)
  })

  it('says plainly that a sender could not be forgotten when the server crashed, not the status text', async () => {
    failForget = 'crash'
    const view = await mountView()

    await rows(view, 'Remembered senders')[0]!.get('button').trigger('click')
    await settle()

    expect(rows(view, 'Remembered senders')[0]!.get('.attention').text()).toBe('This sender could not be forgotten. Try again in a moment.')
    expect(view.text()).not.toContain('Internal Server Error')
  })

  it('says plainly that a sender could not be forgotten when the server gave no reason', async () => {
    failForget = 'bare'
    const view = await mountView()

    await rows(view, 'Remembered senders')[0]!.get('button').trigger('click')
    await settle()

    const attention = rows(view, 'Remembered senders')[0]!.get('.attention')
    expect(attention.text()).toBe('This sender could not be forgotten. Try again in a moment.')
    expect(view.text()).not.toContain('Request to')
  })

  it('says plainly that a sender could not be forgotten when the request did not reach the server', async () => {
    const view = await mountView()
    const original = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'DELETE') {
          throw new TypeError('Failed to fetch')
        }
        return original(input, init)
      }),
    )

    await rows(view, 'Remembered senders')[0]!.get('button').trigger('click')
    await settle()

    expect(rows(view, 'Remembered senders')[0]!.get('.attention').text()).toBe('This sender could not be forgotten. Try again in a moment.')
  })

  it('leaves focus where the user moved it while a Forget was on its way', async () => {
    let release: () => void = () => {}
    forgetHeld = new Promise<void>((resolve) => {
      release = resolve
    })
    const view = await mountView()

    const button = rows(view, 'Remembered senders')[0]!.get('button')
    ;(button.element as HTMLButtonElement).focus()
    await button.trigger('click')
    const elsewhere = view.get('.batches a').element as HTMLAnchorElement
    elsewhere.focus()
    release()
    await settle()

    expect(rows(view, 'Remembered senders').map((row) => row.find('.title').text())).toEqual(['@airline.example'])
    expect(document.activeElement).toBe(elsewhere)
  })

  it('moves focus on when it stayed on the row while a Forget was on its way', async () => {
    let release: () => void = () => {}
    forgetHeld = new Promise<void>((resolve) => {
      release = resolve
    })
    const view = await mountView()

    const button = rows(view, 'Remembered senders')[0]!.get('button')
    ;(button.element as HTMLButtonElement).focus()
    await button.trigger('click')
    await settle()
    expect(document.activeElement).toBe(button.element)
    release()
    await settle()

    const left = rows(view, 'Remembered senders')
    expect(left.map((row) => row.find('.title').text())).toEqual(['@airline.example'])
    expect(document.activeElement).toBe(left[0]!.get('button').element)
  })

  it('does not send a second Forget while the first is busy', async () => {
    const view = await mountView()

    const button = rows(view, 'Remembered senders')[0]!.get('button')
    await button.trigger('click')
    expect(button.attributes('aria-disabled')).toBe('true')
    await button.trigger('click')
    await settle()

    expect(requests.filter((request) => request.method === 'DELETE')).toHaveLength(1)
  })

  it('says Nothing remembered yet when there are none', async () => {
    rules = []
    const view = await mountView()

    expect(view.get('.empty').text()).toBe('Nothing remembered yet.')
    expect(view.findAll('[role="list"]')).toHaveLength(2)
  })

  it('shows one attention row when the remembered senders did not load, and still the smart inboxes', async () => {
    rules = 'fail'
    const view = await mountView()

    const attention = view.findAll('.attention')
    expect(attention).toHaveLength(1)
    expect(attention[0]!.attributes('role')).toBe('status')
    expect(attention[0]!.text()).toBe('The remembered senders could not be loaded. Open this page again in a moment.')
    expect(attention[0]!.find('button').exists()).toBe(false)
    expect(view.find('.empty').exists()).toBe(false)
    expect(rows(view, 'Built in')).toHaveLength(3)
  })

  it('shows only the loading line before the smart inboxes arrive', async () => {
    useMailStore().ready = false
    const view = await mountView()

    const status = view.get('[role="status"]')
    expect(status.text()).toBe('Loading smart inboxes…')
    expect(view.find('[role="list"]').exists()).toBe(false)
    expect(view.find('.batches').exists()).toBe(false)
    expect(view.text()).not.toContain('Remembered senders')
    // The way to make one is there while it loads.
    expect(view.get('.button-primary').text()).toBe('New smart inbox')
  })

  it('says the remembered senders are loading until they arrive', async () => {
    let answer: (response: Response) => void = () => {}
    const original = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (new URL(String(input)).pathname === '/api/v1/sender-rules') {
          return new Promise<Response>((resolve) => {
            answer = resolve
          })
        }
        return original(input, init)
      }),
    )
    const view = await mountView()

    expect(view.text()).toContain('Loading remembered senders…')
    answer(new Response(JSON.stringify([])))
    await settle()
    expect(view.text()).not.toContain('Loading remembered senders…')
    expect(view.get('.empty').text()).toBe('Nothing remembered yet.')
  })
})
