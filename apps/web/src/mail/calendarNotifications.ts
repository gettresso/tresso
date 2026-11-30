import { calendarNotificationTarget, type SyncedNotification } from '@tresso/core'
import { FRESHNESS_MS, type MailNotification } from '@/mail/mailNotifications'

/**
 * How long after its delivery a calendar notification is still worth showing: as long as the push services keep trying
 * to bring it to phones and browsers (NotificationDeliverer::EXPIRES). A computer that slept longer missed it there too.
 */
export const CALENDAR_EXPIRES_MS = 2 * 60 * 60_000

/** One per round: a snooze, or the occurrence moving after it came, delivers the notification again. */
export function calendarNotificationKey(notification: Pick<SyncedNotification, 'id' | 'round'>): string {
  return `${notification.id}:${notification.round}`
}

/**
 * The calendar notifications (reminders, leave now, briefs, follow-ups) this desktop should show, from the delta's
 * rows: as each stands last, delivered in this round and not dismissed, sent to the desktop, delivered no longer than
 * {@link FRESHNESS_MS} before notifications were switched on nor longer than {@link CALENDAR_EXPIRES_MS} before `now`
 * (both on the server's clock, as the delivery times are), and not shown in this round before. A row that does not
 * say where it went (a server from before the delta carried that) is left alone: it may have been for the phone only.
 */
export function calendarForTheDesktop(notifications: SyncedNotification[], notifyingSince: number, now: number, shown: ReadonlySet<string>): SyncedNotification[] {
  const latest = new Map<string, SyncedNotification>()
  for (const notification of notifications) {
    latest.set(notification.id, notification)
  }
  return [...latest.values()].filter((notification) => {
    if (notification.deliveredAt === null || notification.dismissedAt !== null || !(notification.channels ?? []).includes('desktop')) {
      return false
    }
    const deliveredAt = Date.parse(notification.deliveredAt)
    return deliveredAt >= notifyingSince - FRESHNESS_MS && deliveredAt > now - CALENDAR_EXPIRES_MS && !shown.has(calendarNotificationKey(notification))
  })
}

/**
 * What to show: each one on its own as the server wrote it, the same title and text its push has, opening what that
 * push opens (the event at its occurrence, or the calendar once the event is gone).
 */
export function calendarNotifications(notifications: SyncedNotification[]): MailNotification[] {
  return notifications.map((notification) => ({
    title: notification.title,
    body: notification.body,
    path: calendarNotificationTarget(notification),
    silent: notification.silent,
  }))
}
