import { describe, expect, it } from 'vitest'
import type { SyncedNotification } from '@tresso/core'
import { CALENDAR_EXPIRES_MS, calendarForTheDesktop, calendarNotificationKey, calendarNotifications } from '../calendarNotifications'
import { FRESHNESS_MS } from '../mailNotifications'

function notice(id: string, extra: Partial<SyncedNotification> = {}): SyncedNotification {
  return {
    id,
    kind: 'reminder',
    eventId: `e-${id}`,
    recurrenceId: null,
    title: `Event ${id}`,
    body: 'Monday 20 October, 11:30 to 12:30, Room 4.1',
    occurrenceStartsAt: '2026-10-20T09:30:00Z',
    deliveredAt: '2026-10-20T09:20:00Z',
    dismissedAt: null,
    silent: false,
    round: 0,
    snoozedUntil: null,
    channels: ['phone', 'desktop'],
    ...extra,
  }
}

describe('calendarNotifications', () => {
  it('shows each one as the server wrote it, opening its event at its occurrence, or the calendar once it is gone', () => {
    expect(
      calendarNotifications([
        notice('a', { eventId: 'e1', recurrenceId: '20261020T093000Z', title: 'Budget walkthrough' }),
        notice('b', { kind: 'leave_now', eventId: 'e2', title: 'Dentist', body: 'Leave now: about 13 minutes to Tandartspraktijk Centrum.' }),
        notice('c', { kind: 'brief', eventId: 'e1', recurrenceId: '20261020', title: 'Brief: Team day', body: 'With Anna de Vries.' }),
        notice('d', { kind: 'follow_up', eventId: null, title: 'After: Product review', body: 'How did it go? Add notes or follow-ups while it is fresh.', silent: true }),
        notice('e', { kind: 'brief', eventId: 'e3', title: 'Brief: Planning', body: 'With Pieter Jansen.' }),
        notice('f', { kind: 'reminder', eventId: 'e4', title: 'Offsite', body: 'Friday 23 October (all day)' }),
        notice('g', { kind: 'follow_up', eventId: 'e5', title: 'After: Standup', body: 'How did it go? Add notes or follow-ups while it is fresh.' }),
      ]),
    ).toEqual([
      { title: 'Budget walkthrough', body: 'Monday 20 October, 11:30 to 12:30, Room 4.1', path: '/calendar/events/e1?occurrence=20261020T093000Z', silent: false },
      { title: 'Dentist', body: 'Leave now: about 13 minutes to Tandartspraktijk Centrum.', path: '/calendar/events/e2', silent: false },
      { title: 'Brief: Team day', body: 'With Anna de Vries.', path: '/calendar/events/e1?occurrence=20261020', silent: false },
      { title: 'After: Product review', body: 'How did it go? Add notes or follow-ups while it is fresh.', path: '/calendar', silent: true },
      { title: 'Brief: Planning', body: 'With Pieter Jansen.', path: '/calendar/events/e3', silent: false },
      { title: 'Offsite', body: 'Friday 23 October (all day)', path: '/calendar/events/e4', silent: false },
      { title: 'After: Standup', body: 'How did it go? Add notes or follow-ups while it is fresh.', path: '/calendar/events/e5', silent: false },
    ])
  })
})

describe('calendarForTheDesktop', () => {
  const since = Date.parse('2026-10-20T09:00:00Z')
  const now = Date.parse('2026-10-20T09:21:00Z')

  it('takes what was delivered to the desktop and still stands', () => {
    const desk = notice('desk', { channels: ['desktop'] })
    const both = notice('both')
    expect(
      calendarForTheDesktop(
        [
          desk,
          both,
          notice('phone', { channels: ['phone'] }),
          notice('email', { channels: ['phone', 'email'] }),
          notice('dismissed', { dismissedAt: '2026-10-20T09:20:30Z' }),
          notice('snoozed', { deliveredAt: null, round: 1, snoozedUntil: '2026-10-20T09:25:00Z' }),
          { ...notice('older'), channels: undefined },
        ],
        since,
        now,
        new Set(),
      ),
    ).toEqual([desk, both])
  })

  it('goes by the last a page says of each one', () => {
    const delivered = notice('a')
    expect(calendarForTheDesktop([delivered, notice('a', { dismissedAt: '2026-10-20T09:20:30Z' })], since, now, new Set())).toEqual([])
    expect(calendarForTheDesktop([notice('a', { deliveredAt: null, round: 1 }), notice('a', { round: 1 })], since, now, new Set())).toEqual([notice('a', { round: 1 })])
  })

  it('leaves out old news: delivered well before notifications were switched on, or longer ago than pushes are kept', () => {
    const fresh = notice('fresh', { deliveredAt: new Date(since - FRESHNESS_MS + 1000).toISOString() })
    const old = notice('old', { deliveredAt: new Date(since - FRESHNESS_MS - 1000).toISOString() })
    expect(calendarForTheDesktop([fresh, old], since, now, new Set())).toEqual([fresh])

    // A computer that slept: what the server delivered meanwhile is shown, but not once the pushes would have expired.
    const later = since + 3 * 60 * 60_000
    const recent = notice('recent', { deliveredAt: new Date(later - CALENDAR_EXPIRES_MS + 1000).toISOString() })
    const expired = notice('expired', { deliveredAt: new Date(later - CALENDAR_EXPIRES_MS).toISOString() })
    expect(calendarForTheDesktop([recent, expired], since, later, new Set())).toEqual([recent])
  })

  it('never takes a round shown before, and takes the next round', () => {
    const first = notice('a')
    const again = notice('a', { round: 1, deliveredAt: '2026-10-20T09:20:50Z' })
    expect(calendarForTheDesktop([first], since, now, new Set([calendarNotificationKey(first)]))).toEqual([])
    expect(calendarForTheDesktop([again], since, now, new Set([calendarNotificationKey(first)]))).toEqual([again])
  })
})
