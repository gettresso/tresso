import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { BriefView, ChangePage, DailyBriefSettings, SyncedDailyBrief, SyncedMessage, SyncedSmartInbox } from '@tresso/core'
import { deleteMailDatabase } from '@/mail/db'
import { useBriefStore } from '@/stores/brief'
import { useMailStore } from '@/stores/mail'
import DailyBriefView from '../DailyBriefView.vue'

const account = { id: 'work', emailAddress: 'kim@company.example', displayName: 'Work', provider: 'imap', status: 'active' as const, statusDetail: null, lastSyncedAt: null, defaultSignatureId: null, calendarStatus: 'unknown' as const, calendarStatusDetail: null }

function smartInbox(id: string, builtin: SyncedSmartInbox['builtin'], name: string, position: number): SyncedSmartInbox {
  return { id, builtin, name, instructions: '', includeSenders: [], excludeSenders: [], verdict: builtin === 'todo' ? 'do' : 'know', position, autoCreateTodo: false }
}

function message(id: string, threadId: string, from: string, smartInboxId: string): SyncedMessage {
  return {
    id,
    mailAccountId: 'work',
    threadId,
    folderIds: ['inbox'],
    subject: `Subject ${threadId}`,
    from: { address: from, name: null },
    recipients: { to: [], cc: [], bcc: [], replyTo: [] },
    snippet: `Snippet ${threadId}`,
    sentAt: null,
    receivedAt: '2026-10-20T07:00:00Z',
    flags: { seen: false, flagged: false, answered: false, draft: false },
    hasAttachments: false,
    smartInboxId,
    verdict: 'know',
    summary: null,
    calendarMethod: null,
    attachmentScan: null,
  }
}

const settings: DailyBriefSettings = {
  enabled: true,
  deliverAt: '08:00',
  timeZone: 'UTC',
  channels: [],
  emailAddress: 'kim@example.test',
  nextBriefAt: '2026-10-21T08:00:00+00:00',
}

/** A storage that behaves like the browser's, for the remembered brief and grouping. */
function memoryStorage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  }
}

/** Requests run asynchronously; let them and the pulls they start finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('DailyBriefView', () => {
  const requests: { method: string; path: string; body: unknown }[] = []
  /** Briefs the pulls after the first one bring, as a newer brief arrives. */
  let laterBriefs: SyncedDailyBrief[] = []
  let router: Router
  let wrapper: VueWrapper | null = null

  beforeEach(async () => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    vi.stubGlobal('localStorage', memoryStorage())
    setActivePinia(createPinia())
    requests.length = 0
    laterBriefs = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        requests.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined })
        if (url.pathname === '/api/v1/sync/changes') {
          const since = Number(url.searchParams.get('since'))
          const first: ChangePage = {
            cursor: 1,
            hasMore: false,
            mailAccounts: [account],
            folders: [
              { id: 'inbox', mailAccountId: 'work', name: 'INBOX', displayName: 'Inbox', role: 'inbox' },
              { id: 'archive', mailAccountId: 'work', name: 'Archive', displayName: 'Archive', role: 'archive' },
            ],
            threads: ['t1', 't2', 't3'].map((id, i) => ({ id, mailAccountId: 'work', subject: `Subject ${id}`, messageCount: 1, lastMessageAt: '2026-10-20T07:00:00Z', smartInboxId: i === 2 ? 'notifications' : 'info', verdict: 'know', classificationReason: 'mailing_list' })),
            messages: [
              message('m1', 't1', 'news@lists.example', 'info'),
              message('m2', 't2', 'news@lists.example', 'info'),
              message('m3', 't3', 'ci@forge.example', 'notifications'),
            ],
            outgoingMessages: [],
            signatures: [],
            drafts: [],
            smartInboxes: [smartInbox('todo', 'todo', 'To do', 0), smartInbox('info', 'informational', 'Informational', 1), smartInbox('notifications', 'notification', 'Notifications', 2)],
            calendars: [],
            calendarEvents: [],
            notifications: [],
            eventNotes: [],
            todos: [],
            mailNotifications: [],
            handOvers: [],
            dailyBriefs: [
              { id: 'b1', coversFrom: '2026-10-19T08:00:00+00:00', coversUntil: '2026-10-20T07:59:59+00:00', threadIds: ['t1', 't2', 't3'], createdAt: '2026-10-20T08:00:00+00:00' },
              { id: 'b0', coversFrom: '2026-10-18T08:00:00+00:00', coversUntil: '2026-10-19T07:59:59+00:00', threadIds: ['t1'], createdAt: '2026-10-19T08:00:00+00:00' },
            ],
            deleted: [],
          }
          // A later pull brings nothing new, or the newer briefs past the stored cursor (the engine skips a page that is not).
          const cursor = laterBriefs.length > 0 ? since + 1 : since
          return new Response(JSON.stringify(since === 0 ? first : { ...first, cursor, mailAccounts: [], folders: [], threads: [], messages: [], smartInboxes: [], dailyBriefs: laterBriefs }))
        }
        if (url.pathname === '/api/v1/daily-brief-settings') {
          return new Response(JSON.stringify(settings))
        }
        if (url.pathname === '/api/v1/message-actions') {
          return new Response(JSON.stringify({ changed: 1 }))
        }
        if (url.pathname.endsWith('/classification')) {
          return new Response(JSON.stringify({ threadId: 't3', smartInboxId: 'todo', verdict: 'do', reason: 'user', senderRule: null }))
        }
        return new Response('{}', { status: 404 })
      }),
    )
    await useMailStore().start('brief-user')
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'unified', component: { template: '<p>inbox</p>' } },
        { path: '/inbox/:threadId', name: 'unified-thread', component: { template: '<p>thread</p>' } },
        { path: '/brief', name: 'brief', component: DailyBriefView },
        { path: '/brief/:briefId', name: 'brief-edition', component: DailyBriefView },
        { path: '/todos', name: 'todos', component: { template: '<p>todos</p>' } },
        { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
        { path: '/batches', name: 'batches', component: { template: '<p>batches</p>' } },
        { path: '/cleanup', name: 'cleanup', component: { template: '<p>cleanup</p>' } },
        { path: '/waiting', name: 'waiting', component: { template: '<p>waiting</p>' } },
        { path: '/triage', name: 'triage', component: { template: '<div />' } },
        { path: '/drafts', name: 'drafts', component: { template: '<p>drafts</p>' } },
        { path: '/outbox', name: 'outbox', component: { template: '<p>outbox</p>' } },
        { path: '/smart/:smartInboxId', name: 'smart-inbox', component: { template: '<p>smart</p>' } },
        { path: '/accounts/:accountId', name: 'account', component: { template: '<p>account</p>' } },
        { path: '/settings', name: 'settings-accounts', component: { template: '<p>settings</p>' } },
        { path: '/settings/brief', name: 'settings-brief', component: { template: '<p>brief settings</p>' } },
        { path: '/settings/accounts/new', name: 'settings-accounts-new', component: { template: '<p>new</p>' } },
        { path: '/settings/smart-inboxes/:smartInboxId', name: 'settings-smart-inbox', component: { template: '<p>smart inbox</p>' } },
      ],
    })
    await router.push('/brief')
    await router.isReady()
    wrapper = mount(DailyBriefView, { global: { plugins: [router] }, attachTo: document.body })
    await settle()
  })

  afterEach(async () => {
    wrapper?.unmount()
    await settle()
    await useMailStore().stop()
    await deleteMailDatabase('brief-user')
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })

  function rows() {
    return wrapper!.findAll('.item').filter((row) => row.find('.subject').exists())
  }

  it('shows the newest brief per smart inbox with subject, preview and progress', () => {
    const groups = wrapper!.findAll('section.group')
    expect(groups.map((group) => group.get('.group-title').text())).toEqual(['Informational 2', 'Notifications 1'])
    expect(rows().map((row) => row.get('.subject').text())).toEqual(['Subject t1', 'Subject t2', 'Subject t3'])
    expect(rows()[0]!.text()).toContain('Snippet t1')
    expect(wrapper!.get('.progress').text()).toBe('0 of 3 noted')
    expect(wrapper!.text()).toContain('The next brief arrives')
    // Nothing failed, so there is nothing to say.
    expect(notice()).toBe('')
  })

  it('groups per sender on request', async () => {
    await wrapper!.findAll('[role="radio"]')[1]!.trigger('click')

    expect(wrapper!.findAll('section.group').map((group) => group.get('.group-title').text())).toEqual(['news@lists.example 2', 'ci@forge.example 1'])
  })

  function actions(): unknown[] {
    return requests.filter((request) => request.path === '/api/v1/message-actions').map((request) => request.body)
  }

  it('notes a conversation by reading and archiving it, and can put it back', async () => {
    const noted = rows()[0]!.findAll('button').find((button) => button.text() === 'Noted')!
    await noted.trigger('click')

    await vi.waitFor(() => expect(wrapper!.get('.progress').text()).toBe('1 of 3 noted'))
    expect(actions()).toEqual([
      { messageIds: ['m1'], action: 'markRead' },
      { messageIds: ['m1'], action: 'archive' },
    ])
    await vi.waitFor(() => expect(rows()[0]!.findAll('button').some((button) => button.text() === 'Undo')).toBe(true))
    expect(rows()[0]!.find('.noted-chip').exists()).toBe(true)

    requests.length = 0
    await rows()[0]!.findAll('button').find((button) => button.text() === 'Undo')!.trigger('click')

    await vi.waitFor(() => expect(wrapper!.get('.progress').text()).toBe('0 of 3 noted'))
    await vi.waitFor(() => expect(actions()).toHaveLength(2))
    expect(actions()).toEqual([
      { messageIds: ['m1'], action: 'move', folderId: 'inbox', fromFolderId: 'archive' },
      { messageIds: ['m1'], action: 'markUnread' },
    ])
  })

  it('marks the whole brief noted with Shift K', async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', shiftKey: true }))

    await vi.waitFor(() => expect(wrapper!.get('.progress').text()).toBe('All 3 noted'))
    expect((actions() as { action: string; messageIds: string[] }[]).map((action) => [action.action, [...action.messageIds].sort()])).toEqual([
      ['markRead', ['m1', 'm2', 'm3']],
      ['archive', ['m1', 'm2', 'm3']],
    ])
  })

  it('moves a conversation that does need the user to To do', async () => {
    await rows()[2]!.findAll('button').find((button) => button.text() === 'Needs me')!.trigger('click')

    await vi.waitFor(() =>
      expect(requests.find((request) => request.path.endsWith('/classification'))).toEqual({ method: 'PUT', path: '/api/v1/threads/t3/classification', body: { smartInboxId: 'todo', verdict: 'do' } }),
    )
  })

  it('remembers the brief as seen', () => {
    expect(localStorage.getItem('tresso.brief.seen')).toBe('b1')
  })

  it('never archives a conversation moved to To do when the whole brief is noted', async () => {
    await rows()[2]!.findAll('button').find((button) => button.text() === 'Needs me')!.trigger('click')
    const t3 = () => rows().find((row) => row.get('.subject').text() === 'Subject t3')!
    await vi.waitFor(() => expect(t3().find('.moved-chip').exists()).toBe(true))
    expect(t3().get('.moved-chip').text()).toBe('Moved to To do')
    expect(t3().findAll('button').some((button) => button.text().includes('Noted'))).toBe(false)
    expect(wrapper!.get('.progress').text()).toBe('0 of 2 noted')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', shiftKey: true }))

    await vi.waitFor(() => expect(wrapper!.get('.progress').text()).toBe('All 2 noted'))
    expect((actions() as { action: string; messageIds: string[] }[]).map((action) => [action.action, [...action.messageIds].sort()])).toEqual([
      ['markRead', ['m1', 'm2']],
      ['archive', ['m1', 'm2']],
    ])
  })

  it('leaves the newest brief new when an older one is opened', async () => {
    localStorage.clear()
    await router.push('/brief/b0')
    await settle()

    expect(rows().map((row) => row.get('.subject').text())).toEqual(['Subject t1'])
    expect(localStorage.getItem('tresso.brief.seen')).toBeNull()
  })

  /** A read of the brief the test holds: it answers with what the copy has (or `view`), or fails, in any order. */
  interface HeldRead {
    briefId: string
    answer: () => void
    answerWith: (view: BriefView | null) => void
    fail: (error: unknown) => void
  }

  /** From now on the view's reads of the brief wait for the test. */
  function holdReads(): HeldRead[] {
    const mail = useMailStore()
    const read = mail.dailyBrief
    const reads: HeldRead[] = []
    vi.spyOn(mail, 'dailyBrief').mockImplementation(
      (briefId: string) =>
        new Promise<BriefView | null>((resolve, reject) => {
          reads.push({ briefId, answer: () => resolve(read(briefId)), answerWith: resolve, fail: reject })
        }),
    )
    return reads
  }

  /** Mounts the view again at `path`, with its reads held from the first one on. */
  async function remount(path: string): Promise<HeldRead[]> {
    wrapper!.unmount()
    const reads = holdReads()
    await router.push(path)
    wrapper = mount(DailyBriefView, { global: { plugins: [router] }, attachTo: document.body })
    await settle()
    return reads
  }

  function tryAgain() {
    return wrapper!.get('.attention button')
  }

  /** The polite status that says what took the red row's place. */
  function notice(): string {
    return wrapper!.get('p.visually-hidden[role="status"]').text()
  }

  describe('when the brief cannot be read', () => {
    beforeEach(() => {
      // The failure is logged as well; these tests look at what the page says.
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
    })

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('says so in a red row with Try again, in the place of the brief, instead of loading for ever', async () => {
      const reads = await remount('/brief')
      expect(wrapper!.text()).toContain('Loading the brief…')
      expect(notice()).toBe('')

      reads[0]!.fail(new DOMException('The database connection is closing.', 'InvalidStateError'))
      await settle()

      const row = wrapper!.get('.attention')
      expect(row.classes()).toContain('danger')
      expect(row.attributes('role')).toBe('status')
      expect(row.text()).toContain('The brief could not be loaded.')
      expect(row.text()).not.toContain('database')
      expect(tryAgain().text()).toBe('Try again')
      expect(tryAgain().attributes('disabled')).toBeUndefined()
      expect(wrapper!.text()).not.toContain('Loading the brief')
      expect(rows()).toHaveLength(0)
      expect(wrapper!.find('.made').exists()).toBe(false)
      // The other briefs stay a click away; the one that failed is not one of them.
      expect(wrapper!.get('nav.earlier').findAll('a').map((link) => link.attributes('href'))).toEqual(['/brief/b0'])
    })

    it('is busy while Try again reads, ignores a second press, then shows the brief, says so, and keeps the focus', async () => {
      const reads = await remount('/brief')
      reads[0]!.fail(new Error('disk'))
      await settle()
      const button = tryAgain()
      ;(button.element as HTMLButtonElement).focus()

      await button.trigger('click')
      await settle()
      expect(reads).toHaveLength(2)
      expect(wrapper!.get('.attention').attributes('aria-busy')).toBe('true')
      expect(button.attributes('aria-busy')).toBe('true')
      expect(button.attributes('aria-disabled')).toBe('true')
      expect(button.attributes('disabled')).toBeUndefined()
      expect(document.activeElement).toBe(button.element)

      await button.trigger('click')
      await settle()
      expect(reads).toHaveLength(2)

      reads[1]!.answer()
      await settle()
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(rows().map((row) => row.get('.subject').text())).toEqual(['Subject t1', 'Subject t2', 'Subject t3'])
      expect(notice()).toBe('The brief is loaded.')
      expect(document.activeElement).toBe(wrapper!.get('#brief-title').element)
    })

    it('says what took the place of the red row: gone from this device, no brief yet, no longer here, nothing while it loads', async () => {
      const mail = useMailStore()
      const reads = await remount('/brief')

      // The brief, with none of its conversations on this device.
      reads[0]!.fail(new Error('disk'))
      await settle()
      await tryAgain().trigger('click')
      await settle()
      reads[1]!.answerWith({ brief: mail.dailyBriefs[0]!, entries: [] })
      await settle()
      expect(wrapper!.get('.empty').text()).toBe('Everything in this brief is gone from this device.')
      expect(notice()).toBe('Everything in this brief is gone from this device.')

      // No brief at all.
      await mail.refresh()
      await settle()
      reads[2]!.fail(new Error('disk'))
      await settle()
      expect(notice()).toBe('')
      await tryAgain().trigger('click')
      await settle()
      reads[3]!.answerWith(null)
      await settle()
      const noBrief = 'No brief yet. Once a day, mail that is good to know but asks nothing of you is gathered here, so it stays out of the way until then.'
      expect(wrapper!.get('.empty').text()).toContain(noBrief)
      expect(notice()).toBe(noBrief)

      // A brief in the address that is no longer there.
      await router.push('/brief/b0')
      await settle()
      expect(notice()).toBe('')
      reads[4]!.fail(new Error('disk'))
      await settle()
      await tryAgain().trigger('click')
      await settle()
      reads[5]!.answerWith(null)
      await settle()
      expect(wrapper!.get('.empty').text()).toBe('This brief is no longer here. Tresso keeps the last two weeks of briefs.')
      expect(notice()).toBe('This brief is no longer here. Tresso keeps the last two weeks of briefs.')

      // Nothing while it loads, as the loading line says so itself: the copy closes (a sign-out) while the row shows.
      await mail.refresh()
      await settle()
      reads[6]!.fail(new Error('disk'))
      await settle()
      await mail.stop()
      await settle()
      reads[7]!.answer()
      await settle()
      expect(reads.map((read) => read.briefId)).toEqual(['b1', 'b1', 'b1', 'b1', 'b0', 'b0', 'b0', 'b0'])
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(wrapper!.text()).toContain('Loading the brief…')
      expect(notice()).toBe('')
    })

    it('says it failed again after every press of Try again that fails, with the focus kept on it', async () => {
      const reads = await remount('/brief')
      reads[0]!.fail(new Error('disk'))
      await settle()

      for (let attempt = 1; attempt <= 3; attempt++) {
        ;(tryAgain().element as HTMLButtonElement).focus()
        await tryAgain().trigger('click')
        await settle()
        // Busy with its first words, so they are not read out as a failure meanwhile.
        expect(wrapper!.get('.attention').attributes('aria-busy')).toBe('true')
        expect(wrapper!.get('.attention').text()).toContain('The brief could not be loaded.')

        reads[attempt]!.fail(new Error('disk'))
        await settle()
        expect(wrapper!.get('.attention').attributes('aria-busy')).toBeUndefined()
        expect(wrapper!.get('.attention').attributes('role')).toBe('status')
        expect(wrapper!.get('.attention').text()).toContain('The brief still could not be loaded.')
        expect(tryAgain().attributes('aria-disabled')).toBeUndefined()
        expect(document.activeElement).toBe(tryAgain().element)
        expect(notice()).toBe('')
      }
    })

    it('lets no late answer of an earlier read overwrite a newer one', async () => {
      const mail = useMailStore()
      const reads = await remount('/brief')
      reads[0]!.fail(new Error('disk'))
      await settle()

      // Try again reads; meanwhile the copy changes, the page reads again, and that read brings the brief.
      await tryAgain().trigger('click')
      await settle()
      await mail.refresh()
      await settle()
      expect(reads).toHaveLength(3)
      reads[2]!.answer()
      await settle()
      expect(rows()).toHaveLength(3)
      expect(notice()).toBe('The brief is loaded.')

      // Try again's own read fails late: the brief stays, with no red row.
      reads[1]!.fail(new Error('disk'))
      await settle()
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(rows()).toHaveLength(3)

      // The other way round: a newer read fails, and an earlier one brings the brief late: the red row stays.
      await mail.refresh()
      await settle()
      await mail.refresh()
      await settle()
      expect(reads).toHaveLength(5)
      reads[4]!.fail(new Error('disk'))
      await settle()
      reads[3]!.answer()
      await settle()
      expect(wrapper!.get('.attention').text()).toContain('The brief could not be loaded.')
      expect(rows()).toHaveLength(0)
    })

    it('shows the brief asked for when another one is opened while one failed or loads', async () => {
      const reads = await remount('/brief')
      reads[0]!.fail(new Error('disk'))
      await settle()

      // Opened while the newest failed: its failure goes, and the brief asked for loads and shows.
      await wrapper!.get('nav.earlier a').trigger('click')
      await settle()
      expect(router.currentRoute.value.fullPath).toBe('/brief/b0')
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(wrapper!.text()).toContain('Loading the brief…')
      reads[1]!.answer()
      await settle()
      expect(rows().map((row) => row.get('.subject').text())).toEqual(['Subject t1'])

      // Opened while another loads: the brief asked for last shows, whatever the other one's read does later.
      await router.push('/brief/b1')
      await settle()
      await router.push('/brief/b0')
      await settle()
      reads[2]!.fail(new Error('disk'))
      await settle()
      reads[3]!.answer()
      await settle()
      await router.push('/brief/b1')
      await settle()
      await router.push('/brief/b0')
      await settle()
      reads[5]!.answer()
      await settle()
      reads[4]!.answer()
      await settle()
      expect(reads.map((read) => read.briefId)).toEqual(['b1', 'b0', 'b1', 'b0', 'b1', 'b0'])
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(rows().map((row) => row.get('.subject').text())).toEqual(['Subject t1'])
    })

    it('starts over for a brief opened while Try again reads the one on screen that failed', async () => {
      const reads = holdReads()
      await useMailStore().refresh()
      await settle()
      reads[0]!.fail(new Error('disk'))
      await settle()
      await tryAgain().trigger('click')
      await settle()

      // It loads; it is not "no longer here" because the brief before was read once.
      await router.push('/brief/b0')
      await settle()
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(wrapper!.text()).toContain('Loading the brief…')
      expect(wrapper!.text()).not.toContain('no longer here')

      // Its own failure is a first one: not busy, not "still", whatever Try again's read of the other brief does later.
      reads[2]!.fail(new Error('disk'))
      await settle()
      reads[1]!.fail(new Error('disk'))
      await settle()
      expect(reads.map((read) => read.briefId)).toEqual(['b1', 'b1', 'b0'])
      expect(wrapper!.get('.attention').text()).toContain('The brief could not be loaded.')
      expect(wrapper!.get('.attention').attributes('aria-busy')).toBeUndefined()

      await router.push('/brief')
      await settle()
      reads[3]!.answer()
      await settle()
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(rows()).toHaveLength(3)
    })

    it('keeps the focus on the page when a newer brief arrives while Try again has it', async () => {
      const reads = await remount('/brief')
      reads[0]!.fail(new Error('disk'))
      await settle()
      ;(tryAgain().element as HTMLButtonElement).focus()

      laterBriefs = [{ id: 'b2', coversFrom: '2026-10-20T08:00:00+00:00', coversUntil: '2026-10-21T07:59:59+00:00', threadIds: ['t1'], createdAt: '2026-10-21T08:00:00+00:00' }]
      await useMailStore().syncNow()
      await settle()

      // The page is about the newer brief now: the row about the one before goes, and the newer one loads.
      expect(useMailStore().dailyBriefs.map((candidate) => candidate.id)).toEqual(['b2', 'b1', 'b0'])
      // A pull refreshes the screens as each page lands and once more at its end, so the newer brief may be read twice.
      expect([...new Set(reads.map((read) => read.briefId))]).toEqual(['b1', 'b2'])
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(wrapper!.text()).toContain('Loading the brief…')
      expect(document.activeElement).toBe(wrapper!.get('#brief-title').element)
    })

    it('keeps the focus on the page when the address changes while Try again reads', async () => {
      const reads = await remount('/brief/b0')
      reads[0]!.fail(new Error('disk'))
      await settle()
      ;(tryAgain().element as HTMLButtonElement).focus()
      await tryAgain().trigger('click')
      await settle()

      await router.push('/brief')
      await settle()
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper!.get('#brief-title').element)

      // Try again's late failure changes nothing; the brief in the address comes, with nothing to say about a row.
      reads[1]!.fail(new Error('disk'))
      await settle()
      reads[2]!.answer()
      await settle()
      expect(reads.map((read) => read.briefId)).toEqual(['b0', 'b0', 'b1'])
      expect(wrapper!.find('.attention').exists()).toBe(false)
      expect(rows()).toHaveLength(3)
      expect(notice()).toBe('')
      expect(document.activeElement).toBe(wrapper!.get('#brief-title').element)
    })

    it('moves the focus to Try again when the red row takes the place of the list that had it', async () => {
      const reads = holdReads()
      const noted = rows()[0]!.findAll('button').find((button) => button.text() === 'Noted')!
      ;(noted.element as HTMLButtonElement).focus()

      await useMailStore().refresh()
      await settle()
      reads[0]!.fail(new Error('disk'))
      await settle()

      expect(rows()).toHaveLength(0)
      expect(document.activeElement).toBe(tryAgain().element)
    })
  })

  it('keeps the other states as they were: no longer here, no brief yet, the brief off, gone from this device', async () => {
    const reads = await remount('/brief/gone-for-good')
    reads[0]!.answer()
    await settle()
    expect(wrapper!.get('.empty').text()).toBe('This brief is no longer here. Tresso keeps the last two weeks of briefs.')

    await router.push('/brief')
    await settle()
    reads[1]!.answerWith(null)
    await settle()
    expect(wrapper!.get('.empty').text()).toContain('No brief yet. Once a day, mail that is good to know but asks nothing of you is gathered here, so it stays out of the way until then.')
    expect(wrapper!.get('.empty').text()).toContain('The next brief arrives')

    useBriefStore().settings = { ...settings, enabled: false, nextBriefAt: null }
    await settle()
    expect(wrapper!.get('.empty').text()).toContain('The daily brief is off.')

    await useMailStore().refresh()
    await settle()
    reads[2]!.answerWith({ brief: useMailStore().dailyBriefs[0]!, entries: [] })
    await settle()
    expect(wrapper!.get('.empty').text()).toBe('Everything in this brief is gone from this device.')
    expect(wrapper!.find('.attention').exists()).toBe(false)
  })
})
