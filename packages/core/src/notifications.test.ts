import { describe, expect, it } from 'vitest'
import { calendarNotificationTarget } from './notifications'

describe('calendarNotificationTarget', () => {
  // The same paths NotificationDeliverer::message gives the pushes of these notifications.
  it('opens the event, at its occurrence for one of a series', () => {
    expect(calendarNotificationTarget({ eventId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', recurrenceId: null })).toBe('/calendar/events/0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b')
    expect(calendarNotificationTarget({ eventId: 'e1', recurrenceId: '20261020T093000Z' })).toBe('/calendar/events/e1?occurrence=20261020T093000Z')
    expect(calendarNotificationTarget({ eventId: 'e1', recurrenceId: '20261020' })).toBe('/calendar/events/e1?occurrence=20261020')
  })

  it('opens the calendar once the event is gone', () => {
    expect(calendarNotificationTarget({ eventId: null, recurrenceId: '20261020T093000Z' })).toBe('/calendar')
  })
})
