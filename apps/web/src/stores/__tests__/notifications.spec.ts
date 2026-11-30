import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ChangePage, SyncedHandOver, SyncedMailNotification, SyncedNotification } from '@tresso/core'
import { deleteMailDatabase } from '@/mail/db'
import type { MailNotification } from '@/mail/mailNotifications'

const shown = vi.hoisted(() => [] as MailNotification[][])

vi.mock('@/platform/notifier', () => ({
  notifier: {
    show: async (notifications: MailNotification[]) => {
      shown.push(notifications)
    },
  },
}))

const { useMailStore } = await import('../mail')

const account = { id: 'work', emailAddress: 'kim@company.example', displayName: 'Kim', provider: 'imap', status: 'active' as const, statusDetail: null, lastSyncedAt: null, defaultSignatureId: null, calendarStatus: 'unknown' as const, calendarStatusDetail: null }
const inbox = { id: 'inbox', mailAccountId: 'work', name: 'INBOX', displayName: 'Inbox', role: 'inbox' as const }

function page(cursor: number, extra: Partial<ChangePage> = {}): ChangePage {
  return { cursor, hasMore: false, mailAccounts: [], folders: [], threads: [], messages: [], outgoingMessages: [], signatures: [], drafts: [], smartInboxes: [], calendars: [], calendarEvents: [], notifications: [], eventNotes: [], todos: [], mailNotifications: [], handOvers: [], deleted: [], ...extra }
}

function delivered(id: string, extra: Partial<SyncedMailNotification> = {}): SyncedMailNotification {
  return { id, messageId: `m-${id}`, threadId: `t-${id}`, title: `Sender ${id}`, body: `Subject ${id}`, deliveredAt: new Date().toISOString(), channels: ['phone', 'desktop'], silent: false, ...extra }
}

/** A calendar notification as the delta carries it once the server delivered it (SyncChangesProvider::notifications). */
function calendarNotice(id: string, extra: Partial<SyncedNotification> = {}): SyncedNotification {
  return {
    id,
    kind: 'reminder',
    eventId: `e-${id}`,
    recurrenceId: null,
    title: `Event ${id}`,
    body: 'Monday 20 October, 11:30 to 12:30, on Microsoft Teams. Or in Room 4.1.',
    occurrenceStartsAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    deliveredAt: new Date().toISOString(),
    dismissedAt: null,
    silent: false,
    round: 0,
    snoozedUntil: null,
    channels: ['phone', 'desktop'],
    ...extra,
  }
}

describe('notifications for new mail', () => {
  let pages: ChangePage[]
  let focused: boolean
  /** How far the server's clock, which its answers' Date header tells, is behind this device's; 0 sends no header. */
  let serverBehindMs: number

  beforeEach(async () => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    shown.length = 0
    focused = false
    serverBehindMs = 0
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
    // Delivered before the app started (the delta brings the last week): no notification for them.
    pages = [page(1, { mailAccounts: [account], folders: [inbox], mailNotifications: [delivered('waiting')], notifications: [calendarNotice('waiting')] })]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input))
        const headers = serverBehindMs === 0 ? undefined : { Date: new Date(Date.now() - serverBehindMs).toUTCString() }
        if (url.pathname === '/api/v1/sync/changes') {
          const since = Number(url.searchParams.get('since'))
          return new Response(JSON.stringify(pages.find((p) => p.cursor > since) ?? page(since)), { headers })
        }
        return new Response(JSON.stringify({ detail: 'unavailable' }), { status: 503, headers })
      }),
    )
    await useMailStore().start('notify-user')
  })

  afterEach(async () => {
    await useMailStore().stop()
    await deleteMailDatabase('notify-user')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('stays quiet about what was delivered before the start, then shows what the server delivers to the desktop', async () => {
    expect(shown).toEqual([])

    pages.push(page(2, { mailNotifications: [delivered('new')] }))
    await useMailStore().syncNow()

    await vi.waitFor(() => expect(shown).toEqual([[{ title: 'Sender new', body: 'Subject new', path: '/thread/t-new', silent: false }]]))
  })

  it('stays quiet while the user is looking at Tresso', async () => {
    focused = true
    pages.push(page(2, { mailNotifications: [delivered('new')] }))
    await useMailStore().syncNow()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(shown).toEqual([])
  })

  it('stays quiet about old notifications and those the user did not want on the desktop', async () => {
    pages.push(page(2, { mailNotifications: [delivered('history', { deliveredAt: '2024-01-01T08:00:00Z' }), delivered('phone', { channels: ['phone'] })] }))
    await useMailStore().syncNow()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(shown).toEqual([])
  })

  it('shows a notification once, also when a later page brings it again', async () => {
    pages.push(page(2, { mailNotifications: [delivered('new')] }))
    await useMailStore().syncNow()
    await vi.waitFor(() => expect(shown).toHaveLength(1))

    pages.push(page(3, { mailNotifications: [delivered('new')] }))
    await useMailStore().syncNow()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(shown).toHaveLength(1)
  })

  describe('hand-overs past their due date', () => {
    function overdue(notifiedAt: string, channels: string[], extra: Partial<SyncedHandOver> = {}): SyncedHandOver {
      return {
        id: 'h1',
        mailAccountId: 'work',
        messageId: null,
        threadId: null,
        subject: 'Invoice question',
        delegate: { address: 'lisa@company.example', name: 'Lisa Bakker' },
        note: '',
        dueAt: '2026-10-23T15:00:00Z',
        state: 'open',
        forwardId: null,
        overdueAt: notifiedAt,
        notifiedAt,
        notifiedChannels: channels,
        notifiedSilently: false,
        nudgedAt: null,
        lastNudgeId: null,
        replyMessageId: null,
        createdAt: '2026-10-20T08:00:00Z',
        closedAt: null,
        updatedAt: notifiedAt,
        ...extra,
      }
    }

    it('shows the notice the server delivered to the desktop once, whatever else changes on the hand-over', async () => {
      const at = new Date().toISOString()
      pages.push(page(2, { handOvers: [overdue(at, ['phone', 'desktop'])] }))
      await useMailStore().syncNow()
      pages.push(page(3, { handOvers: [overdue(at, ['phone', 'desktop'], { nudgedAt: new Date().toISOString() })] }))
      await useMailStore().syncNow()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(shown).toEqual([[{ title: 'No reply from Lisa yet', body: 'Invoice question is past its due date. Nudge from Waiting on.', path: '/waiting?nudge=h1', silent: false }]])
      expect(useMailStore().takeOverdue().map((handOver) => handOver.id)).toEqual(['h1'])
    })

    it('shows nothing natively for a notice sent to the phone only, nor before the server delivered one', async () => {
      pages.push(page(2, { handOvers: [{ ...overdue(new Date().toISOString(), []), notifiedAt: null }] }))
      await useMailStore().syncNow()
      pages.push(page(3, { handOvers: [overdue(new Date().toISOString(), ['phone'])] }))
      await useMailStore().syncNow()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(shown).toEqual([])
      expect(useMailStore().takeOverdue().map((handOver) => handOver.id)).toEqual(['h1'])
    })
  })

  describe('calendar notifications', () => {
    it('stays quiet about what was delivered before the start, then shows every kind sent to the desktop as the server wrote it', async () => {
      pages.push(
        page(2, {
          notifications: [
            calendarNotice('reminder', { eventId: 'e1', recurrenceId: '20261020T093000Z', title: 'Budget walkthrough' }),
            calendarNotice('leave', { kind: 'leave_now', eventId: 'e2', title: 'Dentist', body: 'Leave now: about 13 minutes to Tandartspraktijk Centrum.' }),
            calendarNotice('brief', { kind: 'brief', eventId: 'e1', recurrenceId: '20261020T093000Z', title: 'Brief: Budget walkthrough', body: 'With Anna de Vries.', channels: ['desktop'] }),
            // Delivered in quiet hours, for an event that is gone since.
            calendarNotice('follow', { kind: 'follow_up', eventId: null, title: 'After: Product review', body: 'How did it go? Add notes or follow-ups while it is fresh.', channels: ['desktop'], silent: true }),
          ],
        }),
      )
      await useMailStore().syncNow()

      await vi.waitFor(() =>
        expect(shown).toEqual([
          [
            { title: 'Budget walkthrough', body: 'Monday 20 October, 11:30 to 12:30, on Microsoft Teams. Or in Room 4.1.', path: '/calendar/events/e1?occurrence=20261020T093000Z', silent: false },
            { title: 'Dentist', body: 'Leave now: about 13 minutes to Tandartspraktijk Centrum.', path: '/calendar/events/e2', silent: false },
            { title: 'Brief: Budget walkthrough', body: 'With Anna de Vries.', path: '/calendar/events/e1?occurrence=20261020T093000Z', silent: false },
            { title: 'After: Product review', body: 'How did it go? Add notes or follow-ups while it is fresh.', path: '/calendar', silent: true },
          ],
        ]),
      )
    })

    it('shows only what went to the desktop and still stands', async () => {
      pages.push(
        page(2, {
          notifications: [
            calendarNotice('phone', { channels: ['phone'] }),
            calendarNotice('email', { channels: ['email'] }),
            calendarNotice('dismissed', { dismissedAt: new Date().toISOString() }),
            calendarNotice('snoozed', { deliveredAt: null, round: 1, snoozedUntil: new Date(Date.now() + 5 * 60_000).toISOString() }),
            calendarNotice('history', { deliveredAt: '2024-01-01T08:00:00Z' }),
            // From a server that does not say where it went: it may have been for the phone only.
            { ...calendarNotice('older'), channels: undefined },
            calendarNotice('desk', { channels: ['desktop'] }),
          ],
        }),
      )
      await useMailStore().syncNow()

      await vi.waitFor(() => expect(shown.flat().map((notification) => notification.title)).toEqual(['Event desk']))
    })

    it('shows each round once: brought again it stays quiet, delivered again after a snooze it comes again', async () => {
      pages.push(page(2, { notifications: [calendarNotice('standup')] }))
      await useMailStore().syncNow()
      await vi.waitFor(() => expect(shown).toHaveLength(1))

      pages.push(page(3, { notifications: [calendarNotice('standup')] }))
      await useMailStore().syncNow()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(shown).toHaveLength(1)

      pages.push(page(4, { notifications: [calendarNotice('standup', { round: 1 })] }))
      await useMailStore().syncNow()
      await vi.waitFor(() => expect(shown.flat().map((notification) => notification.title)).toEqual(['Event standup', 'Event standup']))
    })

    it('comes also while the user is looking at Tresso, which shows it nowhere else', async () => {
      focused = true
      pages.push(page(2, { mailNotifications: [delivered('new')], notifications: [calendarNotice('standup')] }))
      await useMailStore().syncNow()

      await vi.waitFor(() => expect(shown.flat().map((notification) => notification.title)).toEqual(['Event standup']))
    })

    it('leaves out a reminder that comes when its meeting is well under way, but not a follow-up', async () => {
      // A computer that slept: 50 minutes after notifications started, a pull brings what was delivered meanwhile.
      const started = Date.now()
      const at = (minutes: number) => new Date(started + minutes * 60_000).toISOString()
      pages.push(
        page(2, {
          notifications: [
            // Delivered at 20 for a meeting that started at 30: late from 45 on.
            calendarNotice('reminder', { occurrenceStartsAt: at(30), deliveredAt: at(20) }),
            calendarNotice('follow', { kind: 'follow_up', title: 'After: Standup', occurrenceStartsAt: at(0), deliveredAt: at(20) }),
          ],
        }),
      )
      vi.useFakeTimers({ now: started + 50 * 60_000, toFake: ['Date'] })
      try {
        await useMailStore().syncNow()
        await vi.waitFor(() => expect(shown.flat().map((notification) => notification.title)).toEqual(['After: Standup']))
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('reads delivery times on the server clock, also when this device clock is hours ahead of it', async () => {
    serverBehindMs = 3 * 60 * 60_000
    // Notifications start again, now that the answers tell how far the server's clock is behind.
    await useMailStore().stop()
    await useMailStore().start('notify-user')
    const serverNow = Date.now() - serverBehindMs
    pages.push(
      page(2, {
        mailNotifications: [delivered('new', { deliveredAt: new Date(serverNow).toISOString() })],
        notifications: [calendarNotice('standup', { deliveredAt: new Date(serverNow).toISOString(), occurrenceStartsAt: new Date(serverNow + 10 * 60_000).toISOString() })],
      }),
    )
    await useMailStore().syncNow()

    await vi.waitFor(() => expect(shown.flat().map((notification) => notification.title)).toEqual(['Sender new', 'Event standup']))
  })
})
