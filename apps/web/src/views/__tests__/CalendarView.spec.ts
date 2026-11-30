import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { ChangePage } from '@tresso/core'
import { calendar as calendarRow, calendarEvent } from '@tresso/core/testing'
import { deleteMailDatabase } from '@/mail/db'
import { useComposeStore } from '@/stores/compose'
import { useMailStore } from '@/stores/mail'
import { useCalendarStore } from '@/stores/calendar'
import { valuesFromInput } from '@/forms/calendarEvent'
import CalendarView from '../CalendarView.vue'

function page(cursor: number): ChangePage {
  return { cursor, hasMore: false, mailAccounts: [], folders: [], threads: [], messages: [], outgoingMessages: [], signatures: [], drafts: [], smartInboxes: [], calendars: [], calendarEvents: [], notifications: [], eventNotes: [], todos: [], mailNotifications: [], handOvers: [], deleted: [] }
}

/** Without a calendar, N says there is none to add to: a sign that the shortcut acted. */
const NO_CALENDAR = 'There is no calendar to add events to.'

describe('the calendar shortcuts', () => {
  beforeEach(async () => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input))
        if (url.pathname === '/api/v1/sync/changes') {
          return new Response(JSON.stringify(page(Number(url.searchParams.get('since')) + 1)))
        }
        return new Response(JSON.stringify({ detail: 'unavailable' }), { status: 503 })
      }),
    )
    await useMailStore().start('calendar-keys-user')
  })

  afterEach(async () => {
    await useMailStore().stop()
    await deleteMailDatabase('calendar-keys-user')
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })

  async function calendarScreen() {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/calendar/:view(day|week|month|agenda)?/:date(\\d{4}-\\d{2}-\\d{2})?', name: 'calendar', component: CalendarView }] })
    await router.push('/calendar')
    await router.isReady()
    const wrapper = mount(CalendarView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }

  it('leaves the keys to the message being written', async () => {
    const compose = useComposeStore()
    compose.openNew()
    const wrapper = await calendarScreen()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    await flushPromises()
    expect(wrapper.text()).not.toContain(NO_CALENDAR)

    // Minimized, the message no longer takes the keys.
    compose.minimized = true
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    await flushPromises()
    expect(wrapper.text()).toContain(NO_CALENDAR)
  })

  it('opens an event the user left for Settings again, with its values', async () => {
    const calendar = useCalendarStore()
    calendar.keepEditor({
      target: { kind: 'new', start: Date.UTC(2026, 9, 22, 8), allDay: false },
      values: { ...valuesFromInput({ calendarId: '', summary: 'Planning', description: '', location: '', url: null, start: { dateTime: '2026-10-22T10:00:00', timeZone: null }, end: { dateTime: '2026-10-22T11:00:00', timeZone: null }, recurrence: null, status: 'confirmed', transparency: 'busy', visibility: 'public', attendees: [], useDefaultReminders: true, reminders: [], important: false, travelMinutes: null, conferenceUrl: null, organizerMailAccountId: null }, 'UTC') },
      link: { on: false, app: null, touched: false, removed: false },
      notify: true,
    })
    const wrapper = await calendarScreen()
    expect((wrapper.get('input[placeholder="Add a title"]').element as HTMLInputElement).value).toBe('Planning')
    expect(calendar.keptEditor).toBeUndefined()
    wrapper.unmount()
  })

  it('does not act on a key held down, or with a modal dialog open', async () => {
    const wrapper = await calendarScreen()
    const dialog = document.createElement('dialog')
    document.body.append(dialog)
    dialog.setAttribute('open', '')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    await flushPromises()
    expect(wrapper.text()).not.toContain(NO_CALENDAR)

    dialog.remove()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', repeat: true, bubbles: true }))
    await flushPromises()
    expect(wrapper.text()).not.toContain(NO_CALENDAR)
  })
})

describe('Shift J', () => {
  const TEAMS = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_1%40thread.v2/0'

  async function screenWith(url: string) {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    const changes = page(1)
    changes.calendars = [calendarRow('work', null, { name: 'Work', isDefault: true })]
    changes.calendarEvents = [calendarEvent('review', 'work', { summary: 'Product review', conference: { provider: 'teams', url, id: null, dialIn: null } })]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const address = new URL(String(input))
        if (address.pathname === '/api/v1/sync/changes') {
          return new Response(JSON.stringify(Number(address.searchParams.get('since')) === 0 ? changes : page(Number(address.searchParams.get('since')) + 1)))
        }
        return new Response(JSON.stringify({ detail: 'unavailable' }), { status: 503 })
      }),
    )
    await useMailStore().start('calendar-join-user')
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/calendar/:view(day|week|month|agenda)?/:date(\\d{4}-\\d{2}-\\d{2})?', name: 'calendar', component: CalendarView }] })
    await router.push('/calendar/day/2026-10-20')
    await router.isReady()
    const wrapper = mount(CalendarView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
    // The day's events are read from the copy on this device after the first sync.
    await vi.waitFor(() => wrapper.get('.block'))
    await wrapper.get('.block').trigger('click')
    await flushPromises()
    return wrapper
  }

  afterEach(async () => {
    await useMailStore().stop()
    await deleteMailDatabase('calendar-join-user')
    vi.unstubAllGlobals()
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  it('joins the selected event in a new tab without opener or referrer', async () => {
    const open = vi.fn<typeof window.open>()
    vi.stubGlobal('open', open)
    const wrapper = await screenWith(TEAMS)
    expect(wrapper.text()).toContain('Microsoft Teams')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', shiftKey: true, bubbles: true }))
    await flushPromises()
    expect(open).toHaveBeenCalledWith(TEAMS, '_blank', 'noopener,noreferrer')
    wrapper.unmount()
  })

  it('does not open a link without a Join button', async () => {
    const open = vi.fn<typeof window.open>()
    vi.stubGlobal('open', open)
    const wrapper = await screenWith('javascript:alert(1)')
    expect(wrapper.text()).toContain('Tresso does not open this link.')
    expect(wrapper.find('.detail-panel a[href^="javascript"]').exists()).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', shiftKey: true, bubbles: true }))
    await flushPromises()
    expect(open).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

// Where a calendar notification leads: /calendar/events/{id}?occurrence={key}, which the router turns into this query.
describe('a link to an event', () => {
  const AMS = 'Europe/Amsterdam'
  const GONE = 'This event is no longer in your calendar, or its calendar is hidden.'

  /** The delta: pages by cursor, an empty one past the last, or nothing while the server is down. */
  interface Server {
    pages: ChangePage[]
    down: boolean
  }

  /** A page of the delta that brings these events. */
  function bringing(cursor: number, events: ChangePage['calendarEvents']): ChangePage {
    return { ...page(cursor), calendars: [calendarRow('work', null, { name: 'Work', isDefault: true })], calendarEvents: events }
  }

  /** `transitions`: the panels' real Transition instead of the stub test-utils puts in its place. */
  async function screenAt(path: string, events: ChangePage['calendarEvents'], options: { transitions?: boolean } = {}) {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    const server: Server = { pages: [bringing(1, events)], down: false }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const address = new URL(String(input))
        if (address.pathname === '/api/v1/sync/changes' && !server.down) {
          const since = Number(address.searchParams.get('since'))
          return new Response(JSON.stringify(server.pages.find((candidate) => candidate.cursor > since) ?? page(since + 1)))
        }
        return new Response(JSON.stringify({ detail: 'unavailable' }), { status: 503 })
      }),
    )
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/calendar/:view(day|week|month|agenda)?/:date(\\d{4}-\\d{2}-\\d{2})?', name: 'calendar', component: CalendarView }] })
    await router.push(path)
    await router.isReady()
    // Opened before the copy on this device is: the view waits for it.
    const wrapper = mount(CalendarView, { global: { plugins: [router], stubs: options.transitions === true ? { transition: false } : {} }, attachTo: document.body })
    await useMailStore().start('calendar-link-user')
    await flushPromises()
    return { wrapper, router, server }
  }

  afterEach(async () => {
    await useMailStore().stop()
    await deleteMailDatabase('calendar-link-user')
    vi.unstubAllGlobals()
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  it('opens the event on its day, with the focus on its heading so it is announced', async () => {
    const { wrapper, router } = await screenAt('/calendar?event=review', [calendarEvent('review', 'work', { summary: 'Product review' })])

    await vi.waitFor(() => expect(wrapper.find('.detail-panel').text()).toContain('Product review'))
    expect(router.currentRoute.value.params.date).toBe('2026-10-20')
    expect(router.currentRoute.value.query).toEqual({})
    await vi.waitFor(() => expect(document.activeElement).toBe(wrapper.get('.detail-panel #detail-title').element))
  })

  it('moves the focus to the panel a link opens while another panel leaves, with the real panel transition', async () => {
    // The panels' real Transition (out-in), on frames this test lets pass: the open panel starts to leave, and the
    // linked event's week is read before that leave could end. Vue takes the leaving panel away the moment the linked
    // one enters, so the focus goes to the linked panel's heading and never into a panel on its way out.
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    const passFrames = () => {
      for (let round = 0; round < 20 && frames.length > 0; round++) {
        for (const callback of frames.splice(0)) callback(performance.now())
      }
    }
    const focused: Element[] = []
    const record = (event: FocusEvent) => focused.push(event.target as Element)
    document.addEventListener('focusin', record)
    try {
      const planning = calendarEvent('planning', 'work', { summary: 'Planning', start: { dateTime: '2026-11-03T10:00:00', timeZone: AMS }, end: { dateTime: '2026-11-03T11:00:00', timeZone: AMS } })
      const { wrapper, router } = await screenAt('/calendar/week/2026-10-19', [calendarEvent('review', 'work', { summary: 'Product review' }), planning], { transitions: true })
      await vi.waitFor(() => wrapper.get('.block'))
      await wrapper.get('.block').trigger('click')
      await flushPromises()
      passFrames()
      expect(wrapper.get('.detail-panel #detail-title').text()).toBe('Product review')

      await router.push('/calendar/week/2026-10-19?event=planning')
      await vi.waitFor(() => expect(useCalendarStore().occurrences.map((occurrence) => occurrence.event.id)).toContain('planning'))
      await flushPromises()
      // Its frames held, the leave could not end; the panel that left is gone all the same, the linked one entering.
      expect(wrapper.findAll('.detail-panel').map((panel) => [panel.get('#detail-title').text(), panel.classes('panel-enter-active')])).toEqual([['Planning', true]])

      await vi.waitFor(() => {
        passFrames()
        expect(document.activeElement).toBe(wrapper.get('.detail-panel #detail-title').element)
      })
      expect(focused).toContain(document.activeElement)
      expect(focused.filter((element) => element.closest('.panel-leave-active') !== null)).toEqual([])
    } finally {
      document.removeEventListener('focusin', record)
    }
  })

  it('leaves the focus where it was when the user opens an event with a click', async () => {
    const { wrapper } = await screenAt('/calendar/day/2026-10-20', [calendarEvent('review', 'work', { summary: 'Product review' })])
    await vi.waitFor(() => wrapper.get('.block'))

    await wrapper.get('.block').trigger('click')
    await flushPromises()

    expect(wrapper.find('.detail-panel').text()).toContain('Product review')
    expect(document.activeElement).not.toBe(wrapper.get('.detail-panel #detail-title').element)
  })

  it('opens the occurrence of a series it names, on its own day', async () => {
    const series = calendarEvent('standup', 'work', {
      summary: 'Standup',
      start: { dateTime: '2026-10-05T09:00:00', timeZone: AMS },
      end: { dateTime: '2026-10-05T09:15:00', timeZone: AMS },
      recurrence: 'FREQ=WEEKLY;BYDAY=MO',
    })
    const { wrapper, router } = await screenAt('/calendar?event=standup&occurrence=20261026T080000Z', [series])

    await vi.waitFor(() => expect(wrapper.find('.detail-panel').text()).toContain('Standup'))
    expect(router.currentRoute.value.params.date).toBe('2026-10-26')
    expect(wrapper.find('.detail-panel').text()).toContain('26 October')
  })

  it('says on screen, once, that the event is gone when a pull after the link did not bring it, and stays where it is', async () => {
    const { wrapper, router } = await screenAt('/calendar/week/2026-10-19?event=gone', [calendarEvent('review', 'work')])

    await vi.waitFor(() => expect(wrapper.find('.link-notice').text()).toBe(GONE))
    expect(wrapper.get('.link-notice').attributes('role')).toBe('status')
    // Announced by the line on screen alone, not by the view's hidden status line too.
    expect(wrapper.findAll('[role="status"]').filter((status) => status.text() === GONE)).toHaveLength(1)
    expect(router.currentRoute.value.fullPath).toBe('/calendar/week/2026-10-19')
    expect(wrapper.find('.detail-panel').exists()).toBe(false)

    // Moving on to another week takes the line away.
    await wrapper.get('button[aria-label="Next"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.link-notice').exists()).toBe(false)
  })

  it('pulls before it calls an event gone, so a tab whose copy is behind still opens it', async () => {
    const { wrapper, router, server } = await screenAt('/calendar/week/2026-10-19', [calendarEvent('review', 'work')])
    // Made on another device after this tab's last pull; no realtime message brought it here.
    server.pages.push(bringing(2, [calendarEvent('planning', 'work', { summary: 'Planning' })]))

    await router.push('/calendar?event=planning')

    await vi.waitFor(() => expect(wrapper.find('.detail-panel').text()).toContain('Planning'))
    expect(wrapper.find('.link-notice').exists()).toBe(false)
  })

  it('says the event opens once Tresso can sync again while the pull for it fails, and opens it when one works', async () => {
    const { wrapper, router, server } = await screenAt('/calendar/week/2026-10-19', [])
    server.pages.push(bringing(2, [calendarEvent('planning', 'work', { summary: 'Planning' })]))
    server.down = true

    await router.push('/calendar?event=planning')
    await vi.waitFor(() => expect(wrapper.find('.link-notice').text()).toBe('This event opens once Tresso can sync again.'))
    expect(wrapper.find('.detail-panel').exists()).toBe(false)

    server.down = false
    await useMailStore().syncNow()
    await vi.waitFor(() => expect(wrapper.find('.detail-panel').text()).toContain('Planning'))
    expect(wrapper.find('.link-notice').exists()).toBe(false)
  })
})
