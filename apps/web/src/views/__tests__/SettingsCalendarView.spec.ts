import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { MeetingPreferences, SchedulingPreferences } from '@tresso/core'
import { h } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import ListRow from '@/components/ListRow.vue'
import SettingsCalendarView from '../SettingsCalendarView.vue'

/** The page at its own address, so leaving it goes through the router. */
function createAppRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/settings/calendar', component: SettingsCalendarView },
      { path: '/settings/meeting-apps', name: 'settings-meeting-apps', component: { template: '<div />' } },
      { path: '/elsewhere', component: { render: () => h('p', 'Elsewhere') } },
    ],
  })
}

/** Form validation runs asynchronously; let it and the requests it starts finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const stored: SchedulingPreferences = { bufferMinutes: 10, travelMinutes: 0, minimumNoticeMinutes: 0, planTodos: false }

describe('SettingsCalendarView', () => {
  const requests: { method: string; path: string; body: unknown }[] = []
  let meeting: MeetingPreferences
  let planned: boolean
  /** How the scheduling preferences answer: as the server would, failed, refused, or not yet. */
  let failGet: boolean
  let failPatch: 'down' | 'crash' | 'network' | 'refused' | null
  let holdGet: ((response: Response) => void) | null
  let holdPatch: ((response: Response) => void) | null
  let wrapper: VueWrapper | null = null
  let router: Router

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    meeting = { ownLink: null, addWithGuests: true, defaults: {}, defaultOther: null, disabled: [], apps: ['meet', 'teams', 'own'] }
    planned = false
    failGet = false
    failPatch = null
    holdPatch = null
    holdGet = null
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET'
        const body = init?.body ? (JSON.parse(String(init.body)) as Partial<SchedulingPreferences>) : undefined
        const path = new URL(String(input)).pathname
        if (path === '/api/v1/calendar/meeting-preferences') {
          return new Response(JSON.stringify(meeting))
        }
        requests.push({ method, path, body })
        if (method === 'GET') {
          const answer = failGet ? new Response(JSON.stringify({ detail: 'Down' }), { status: 500 }) : new Response(JSON.stringify({ ...stored, planTodos: planned }))
          if (holdGet === null) return answer
          return new Promise<Response>((resolve) => {
            holdGet = resolve
          })
        }
        if (failPatch === 'down') {
          return new Response(JSON.stringify({ detail: 'Planning is paused for this account.' }), { status: 409 })
        }
        if (failPatch === 'crash') {
          // A server error as production answers it: API Platform puts the status text in the detail.
          return new Response(JSON.stringify({ type: '/errors/500', title: 'Internal Server Error', status: 500, detail: 'Internal Server Error' }), { status: 500, headers: { 'Content-Type': 'application/problem+json' } })
        }
        if (failPatch === 'network') {
          throw new TypeError('Failed to fetch')
        }
        if (failPatch === 'refused') {
          return new Response(JSON.stringify({ detail: 'planTodos: no', violations: [{ propertyPath: 'planTodos', message: 'Connect a calendar first.' }] }), { status: 422 })
        }
        const answer = new Response(JSON.stringify({ ...stored, ...body }))
        if (holdPatch === null) {
          return answer
        }
        return new Promise<Response>((resolve) => {
          holdPatch = resolve
        })
      }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })

  async function mountView() {
    router = createAppRouter()
    await router.push('/settings/calendar')
    wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: document.body })
    await settle()
    return wrapper
  }

  type View = Awaited<ReturnType<typeof mountView>>

  function button(view: View, text: string) {
    return view.findAll('button').find((candidate) => candidate.text() === text)!
  }

  /** Starts leaving the page and lets it ask; `done` is the navigation, which waits for the answer. */
  async function leave(): Promise<{ done: Promise<unknown> }> {
    const done = router.push('/elsewhere')
    await settle()
    return { done }
  }

  const patches = () => requests.filter((request) => request.method === 'PATCH')

  it('shows the stored choice in a switch, with Save dimmed and focusable until it changes', async () => {
    const view = await mountView()

    expect(view.get('h2').text()).toBe('Calendar')
    const toggle = view.get('#calendar-plan-todos')
    expect(toggle.attributes('role')).toBe('switch')
    expect(toggle.attributes('aria-checked')).toBe('false')
    expect(toggle.attributes('aria-labelledby')).toBe('calendar-plan-todos-title')
    expect(view.get('#calendar-plan-todos-title').text()).toBe('Plan todos in my calendar')
    expect(view.get('#calendar-plan-todos-line').text()).toBe(
      'A todo with a due date and a duration gets free time in your working hours before it is due. Only you see that time, and Tresso suggests no meetings over it.',
    )
    const rows = view.findAllComponents(ListRow)
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.props('wrap') === true)).toBe(true)

    const save = view.get('button[type="submit"]')
    expect(save.attributes('aria-disabled')).toBe('true')
    expect(save.attributes('disabled')).toBeUndefined()
    await save.trigger('click')
    await view.get('form').trigger('submit')
    await settle()
    expect(patches()).toEqual([])
    expect(view.get('[role="status"]').text()).toBe('')

    await toggle.trigger('click')
    expect(save.attributes('aria-disabled')).toBeUndefined()
    await toggle.trigger('click')
    expect(save.attributes('aria-disabled')).toBe('true')
  })

  it('switches todo planning on, sends only that and says the open todos are being planned', async () => {
    const view = await mountView()

    await view.get('#calendar-plan-todos').trigger('click')
    const save = view.get('button[type="submit"]')
    ;(save.element as HTMLButtonElement).focus()
    await view.get('form').trigger('submit')
    await settle()

    expect(requests).toEqual([
      { method: 'GET', path: '/api/v1/calendar/scheduling-preferences', body: undefined },
      { method: 'PATCH', path: '/api/v1/calendar/scheduling-preferences', body: { planTodos: true } },
    ])
    expect(view.get('.result').attributes('role')).toBe('status')
    expect(view.get('.result').text()).toBe('Saved. Your open todos are being planned.')
    expect(save.attributes('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(save.element)

    await view.get('#calendar-plan-todos').trigger('click')
    expect(view.get('.result').text()).toBe('')
  })

  it('switches todo planning off and says the planned time stays', async () => {
    planned = true
    const view = await mountView()

    expect(view.get('#calendar-plan-todos').attributes('aria-checked')).toBe('true')
    await view.get('#calendar-plan-todos').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(patches()).toEqual([{ method: 'PATCH', path: '/api/v1/calendar/scheduling-preferences', body: { planTodos: false } }])
    expect(view.get('.result').text()).toBe('Saved. Planned time stays until you remove it.')
  })

  it('keeps Save off while a save is on its way', async () => {
    const view = await mountView()
    holdPatch = () => undefined

    await view.get('#calendar-plan-todos').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBe('true')
    await view.get('form').trigger('submit')
    await settle()
    expect(patches()).toHaveLength(1)

    holdPatch(new Response(JSON.stringify({ ...stored, planTodos: true })))
    await settle()
    expect(view.get('.result').text()).toBe('Saved. Your open todos are being planned.')
  })

  it('asks to check the connection when the save never reached the server', async () => {
    const view = await mountView()
    failPatch = 'network'

    await view.get('#calendar-plan-todos').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('.attention').text()).toBe('Your changes were not saved. Check your connection and save again.')
  })

  it('says in one red row when the change was not saved, in the server\'s words, and keeps Save on', async () => {
    const view = await mountView()
    failPatch = 'down'

    await view.get('#calendar-plan-todos').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.findAll('.attention')).toHaveLength(1)
    expect(view.get('.attention').text()).toBe('Your changes were not saved. Planning is paused for this account.')
    expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBeUndefined()
    expect(view.get('.result').text()).toBe('')
  })

  it('says the plain sentence, not the status text, when the server crashed', async () => {
    const view = await mountView()
    failPatch = 'crash'

    await view.get('#calendar-plan-todos').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('.attention').text()).toBe('Your changes were not saved. Check your connection and save again.')
  })

  it('shows what the server refused under the switch, not as the red row', async () => {
    const view = await mountView()
    failPatch = 'refused'

    await view.get('#calendar-plan-todos').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('#calendar-plan-todos-error').text()).toBe('Connect a calendar first.')
    expect(view.get('#calendar-plan-todos').attributes('aria-describedby')).toBe('calendar-plan-todos-line calendar-plan-todos-error')
    expect(document.activeElement).toBe(view.get('#calendar-plan-todos').element)
    expect(view.find('.attention').exists()).toBe(false)
  })

  it('shows no rows when the preferences cannot be read, and reads them again on Try again', async () => {
    failGet = true
    const view = await mountView()

    expect(view.get('.attention').text()).toContain('Your calendar settings could not be loaded.')
    expect(view.find('#calendar-plan-todos').exists()).toBe(false)
    expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBe('true')

    // Busy while it reads; a second press meanwhile does not read again, and a second failure is said in other words.
    // Every failure after that is announced again: the row is busy with its first words while it reads, and says
    // "still" once the read failed.
    for (let attempt = 1; attempt <= 3; attempt++) {
      holdGet = () => undefined
      view.get<HTMLButtonElement>('.attention button').element.focus()
      await view.get('.attention button').trigger('click')
      await settle()
      expect(view.get('.attention').attributes('aria-busy')).toBe('true')
      expect(view.get('.attention').text()).toContain('Your calendar settings could not be loaded.')
      expect(view.get('.attention button').attributes('aria-busy')).toBe('true')
      expect(view.get('.attention button').attributes('aria-disabled')).toBe('true')
      await view.get('.attention button').trigger('click')
      await settle()
      expect(requests.filter((request) => request.method === 'GET')).toHaveLength(attempt + 1)
      holdGet(new Response(JSON.stringify({ detail: 'Down' }), { status: 500 }))
      await settle()
      expect(view.get('.attention').text()).toContain('Your calendar settings still could not be loaded.')
      expect(view.get('.attention').attributes('aria-busy')).toBeUndefined()
      expect(view.get('.attention button').attributes('aria-busy')).toBeUndefined()
      expect(document.activeElement).toBe(view.get('.attention button').element)
    }

    failGet = false
    holdGet = null
    await view.get('.attention button').trigger('click')
    await settle()

    expect(view.find('.attention').exists()).toBe(false)
    expect(document.activeElement).toBe(view.get('#calendar-plan-todos').element)
  })

  it('points to Meeting apps, naming Zoom only when the server offers it', async () => {
    const view = await mountView()
    const row = view.findAll('[role="listitem"]')[1]!
    expect(row.text()).toContain('Meeting links')
    expect(row.text()).toContain('Google Meet, Microsoft Teams and your own link.')
    expect(row.get('a').text()).toBe('Meeting apps')
    expect(row.get('a').attributes('href')).toBe('/settings/meeting-apps')
    view.unmount()
    wrapper = null

    setActivePinia(createPinia())
    meeting = { ...meeting, apps: ['meet', 'teams', 'own', 'zoom'] }
    const withZoom = await mountView()
    expect(withZoom.findAll('[role="listitem"]')[1]!.text()).toContain('Google Meet, Microsoft Teams, Zoom and your own link.')
  })

  describe('leaving the page', () => {
    it('asks while the switch is changed, and Keep editing stays with the change', async () => {
      const view = await mountView()
      await view.get('#calendar-plan-todos').trigger('click')

      const leaving = (await leave()).done

      const asked = view.get('[role="alertdialog"]')
      expect(asked.text()).toContain('Discard your changes?')
      expect(asked.text()).toContain('They were not saved.')
      expect(document.activeElement).toBe(button(view, 'Keep editing').element)

      await button(view, 'Keep editing').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/settings/calendar')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      expect(view.get('#calendar-plan-todos').attributes('aria-checked')).toBe('true')
      expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBeUndefined()
    })

    it('leaves on Discard changes', async () => {
      const view = await mountView()
      await view.get('#calendar-plan-todos').trigger('click')

      const leaving = (await leave()).done
      await button(view, 'Discard changes').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(view.text()).toContain('Elsewhere')
      expect(patches()).toEqual([])
    })

    it('leaves without asking when nothing changed', async () => {
      const view = await mountView()

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
    })

    it('waits for a save on its way without asking, and leaves once it is saved', async () => {
      const view = await mountView()
      await view.get('#calendar-plan-todos').trigger('click')
      holdPatch = () => undefined
      await view.get('form').trigger('submit')
      await settle()

      const leaving = (await leave()).done
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      expect(router.currentRoute.value.path).toBe('/settings/calendar')

      holdPatch(new Response(JSON.stringify({ ...stored, planTodos: true })))
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })

    it('asks when a save on its way failed, as the changes are still not saved', async () => {
      const view = await mountView()
      await view.get('#calendar-plan-todos').trigger('click')
      holdPatch = () => undefined
      await view.get('form').trigger('submit')
      await settle()

      const leaving = (await leave()).done
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      holdPatch(new Response(JSON.stringify({ detail: 'Down' }), { status: 503 }))
      await settle()

      expect(view.find('[role="alertdialog"]').exists()).toBe(true)
      await button(view, 'Keep editing').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/settings/calendar')
      expect(view.text()).toContain('Your changes were not saved.')
    })

    it('leaves without asking after a save', async () => {
      const view = await mountView()
      await view.get('#calendar-plan-todos').trigger('click')
      await view.get('form').trigger('submit')
      await settle()
      expect(view.get('.result').text()).toBe('Saved. Your open todos are being planned.')

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })
  })
  it('locks the switch while a save runs, so no edit is lost when the save fills it', async () => {
    const view = await mountView()
    await view.get('#calendar-plan-todos').trigger('click')
    holdPatch = () => undefined
    await view.get('form').trigger('submit')
    await settle()

    const toggle = view.get('#calendar-plan-todos')
    expect(toggle.attributes('aria-disabled')).toBe('true')
    expect(toggle.attributes('aria-describedby')).toBe('calendar-plan-todos-line calendar-saving')
    expect(view.get('#calendar-saving').text()).toBe('Your changes are being saved.')

    await toggle.trigger('click')
    await settle()
    expect(toggle.attributes('aria-checked')).toBe('true')

    holdPatch(new Response(JSON.stringify({ ...stored, planTodos: true })))
    await settle()

    expect(patches()).toHaveLength(1)
    expect(patches()[0]!.body).toEqual({ planTodos: true })
    expect(toggle.attributes('aria-checked')).toBe('true')
    expect(toggle.attributes('aria-disabled')).toBeUndefined()
    expect(toggle.attributes('aria-describedby')).toBe('calendar-plan-todos-line')
    expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBe('true')
  })
})
