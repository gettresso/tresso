import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { h } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import type { DailyBriefSettings } from '@tresso/core'
import ListRow from '@/components/ListRow.vue'
import { useBriefStore } from '@/stores/brief'
import SettingsBriefView from '../SettingsBriefView.vue'
import source from '../SettingsBriefView.vue?raw'

/** Form validation runs asynchronously; let it and the requests it starts finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const stored: DailyBriefSettings = {
  enabled: true,
  deliverAt: '08:00',
  timeZone: 'Europe/Amsterdam',
  channels: [],
  emailAddress: 'kim@company.example',
  nextBriefAt: '2026-10-21T06:00:00+00:00',
}

describe('SettingsBriefView', () => {
  const requests: { method: string; body: unknown }[] = []
  /** How the next request answers: as the server would, failed, or not yet. */
  let failGet: boolean
  let failPut: 'down' | 'crash' | 'network' | 'enabled' | null
  let holdGet: ((response: Response) => void) | null
  let holdPut: ((response: Response) => void) | null
  let wrapper: VueWrapper | null = null
  let router: Router

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    failGet = false
    failPut = null
    holdGet = null
    holdPut = null
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET'
        const body = init?.body ? (JSON.parse(String(init.body)) as Partial<DailyBriefSettings>) : undefined
        requests.push({ method, body })
        if (method === 'GET') {
          const answer = failGet ? new Response(JSON.stringify({ detail: 'Down' }), { status: 500 }) : new Response(JSON.stringify(stored))
          if (holdGet === null) return answer
          return new Promise<Response>((resolve) => {
            holdGet = resolve
          })
        }
        if (failPut === 'down') {
          return new Response(JSON.stringify({ detail: 'The daily brief cannot be changed right now.' }), { status: 409 })
        }
        if (failPut === 'crash') {
          // A server error as production answers it: API Platform puts the status text in the detail.
          return new Response(JSON.stringify({ type: '/errors/500', title: 'Internal Server Error', status: 500, detail: 'Internal Server Error' }), { status: 500, headers: { 'Content-Type': 'application/problem+json' } })
        }
        if (failPut === 'network') {
          throw new TypeError('Failed to fetch')
        }
        if (failPut === 'enabled') {
          return new Response(JSON.stringify({ detail: 'Your plan has no daily brief.', violations: [{ propertyPath: 'enabled', message: 'Not on this plan.' }] }), { status: 422 })
        }
        if (body?.deliverAt === '23:59') {
          return new Response(JSON.stringify({ detail: 'deliverAt: no', violations: [{ propertyPath: 'deliverAt', message: 'Use a time of day as HH:MM.' }] }), { status: 422 })
        }
        const answer = new Response(JSON.stringify({ ...stored, ...body }))
        if (holdPut === null) {
          return answer
        }
        return new Promise<Response>((resolve) => {
          holdPut = resolve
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

  /** The page at its own address, so leaving it goes through the router. */
  async function mountView() {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/brief', component: SettingsBriefView },
        { path: '/elsewhere', component: { render: () => h('p', 'Elsewhere') } },
      ],
    })
    await router.push('/settings/brief')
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

  const puts = () => requests.filter((request) => request.method === 'PUT')

  it('shows the stored settings, the zone they are read in and when the next brief comes', async () => {
    const view = await mountView()

    expect(view.get('h2').text()).toBe('Daily brief')
    expect(view.get('#brief-enabled').attributes('aria-checked')).toBe('true')
    expect((view.get('#brief-time').element as HTMLInputElement).value).toBe('08:00')
    expect(view.get('#brief-time').attributes('required')).toBeDefined()
    expect(view.get('#brief-time-note').text()).toBe('In your time zone, Europe/Amsterdam.')
    expect(view.get('#brief-channel-email-line').text()).toBe('Sent to kim@company.example, the address your notifications go to.')
    for (const channel of ['phone', 'desktop', 'email']) {
      expect(view.get(`#brief-channel-${channel}`).attributes('aria-checked')).toBe('false')
    }

    const date = new Date(stored.nextBriefAt!)
    const next = `${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}, ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
    expect(view.get('.result').text()).toBe(`Next brief ${next}`)
  })

  it('keeps Save dimmed and focusable until something changes, and a press then sends nothing', async () => {
    const view = await mountView()
    const save = view.get('button[type="submit"]')

    expect(save.attributes('aria-disabled')).toBe('true')
    expect(save.attributes('disabled')).toBeUndefined()

    await save.trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(puts()).toEqual([])
    expect(view.get('[role="status"]').text()).toBe('')

    await view.get('#brief-channel-phone').trigger('click')
    expect(save.attributes('aria-disabled')).toBeUndefined()

    await view.get('#brief-channel-phone').trigger('click')
    expect(save.attributes('aria-disabled')).toBe('true')
  })

  it('saves a new time and the channels besides the app, and says so beside Save', async () => {
    const view = await mountView()

    await view.get('#brief-time').setValue('07:30')
    await view.get('#brief-channel-email').trigger('click')
    await view.get('#brief-channel-phone').trigger('click')
    expect(view.get('.result').text()).toBe('')

    const save = view.get('button[type="submit"]')
    ;(save.element as HTMLButtonElement).focus()
    await view.get('form').trigger('submit')
    await settle()

    expect(puts()).toEqual([{ method: 'PUT', body: { enabled: true, deliverAt: '07:30', channels: ['phone', 'email'] } }])
    const date = new Date(stored.nextBriefAt!)
    const next = `${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}, ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
    expect(view.get('.result [role="status"]').text()).toBe(`Saved. Next brief ${next}.`)
    expect(view.get('.result').text()).toBe(`Saved. Next brief ${next}.`)
    expect(save.attributes('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(save.element)
  })

  it('locks the time and the channels while the brief is off, and saves it off', async () => {
    const view = await mountView()

    await view.get('#brief-enabled').trigger('click')
    expect(view.get('#brief-enabled').attributes('aria-checked')).toBe('false')

    const phone = view.get('#brief-channel-phone')
    expect(phone.attributes('aria-disabled')).toBe('true')
    expect(phone.attributes('disabled')).toBeUndefined()
    await phone.trigger('click')
    expect(phone.attributes('aria-checked')).toBe('false')
    expect(view.get('#brief-time').attributes('disabled')).toBeDefined()
    // Only the time field dims (disabled, 0.4); its row's label and line stay at full strength.
    for (let parent = view.get('#brief-time').element.parentElement; parent !== null; parent = parent.parentElement) {
      expect(parent.classList.contains('dim')).toBe(false)
      expect(parent.style.opacity).toBe('')
    }
    // The channel rows are not dimmed as a whole: only the locked switches are, by themselves (0.4), so the rows' text
    // stays at full strength. No ancestor of a switch carries a dim or an opacity of its own.
    expect(view.get('section').classes()).not.toContain('dim')
    for (const channel of ['phone', 'desktop', 'email']) {
      for (let parent = view.get(`#brief-channel-${channel}`).element.parentElement; parent !== null; parent = parent.parentElement) {
        expect(parent.classList.contains('dim')).toBe(false)
        expect(parent.style.opacity).toBe('')
      }
    }
    expect(view.get('#brief-channels-locked').text()).toBe('Off while the daily brief is off.')
    expect(view.get('#brief-channels-locked').classes()).toContain('visually-hidden')
    for (const channel of ['phone', 'desktop', 'email']) {
      expect(view.get(`#brief-channel-${channel}`).attributes('aria-describedby')).toBe(`brief-channel-${channel}-line brief-channels-locked`)
    }

    await view.get('form').trigger('submit')
    await settle()

    expect(puts()).toEqual([{ method: 'PUT', body: { enabled: false, deliverAt: '08:00', channels: [] } }])
    expect(view.get('.result [role="status"]').text()).toMatch(/^Saved\./)

    await view.get('#brief-enabled').trigger('click')
    expect(view.find('#brief-channels-locked').exists()).toBe(false)
    expect(view.get('#brief-channel-phone').attributes('aria-describedby')).toBe('brief-channel-phone-line')
  })

  it('does not check an emptied time once the brief is off, and sends the stored time', async () => {
    const view = await mountView()

    await view.get('#brief-time').setValue('')
    await view.get('form').trigger('submit')
    await settle()
    expect(view.get('#brief-time-note').text()).toBe('Pick a time of day.')

    await view.get('#brief-enabled').trigger('click')
    await settle()
    expect(view.get('#brief-time-note').text()).toBe('In your time zone, Europe/Amsterdam.')
    expect(view.get('#brief-time').attributes('aria-invalid')).toBeUndefined()

    await view.get('form').trigger('submit')
    await settle()

    expect(puts()).toEqual([{ method: 'PUT', body: { enabled: false, deliverAt: '08:00', channels: [] } }])
    expect((view.get('#brief-time').element as HTMLInputElement).value).toBe('08:00')
  })

  it('lets every row with a sentence wrap instead of cutting it', async () => {
    const view = await mountView()

    const rows = view.findAllComponents(ListRow)
    expect(rows).toHaveLength(5)
    expect(rows.every((row) => row.props('wrap') === true)).toBe(true)
  })

  it('names the email address only once it is known', async () => {
    const view = await mountView()

    useBriefStore().settings = null
    await settle()

    expect(view.find('#brief-channel-email-line').exists()).toBe(false)
    expect(view.text()).not.toContain('Sent to')
    expect(view.get('#brief-channel-email').attributes('aria-describedby')).toBeUndefined()
  })

  it('refuses a time that is no time before asking the server, on the field', async () => {
    const view = await mountView()

    await view.get('#brief-time').setValue('')
    await view.get('form').trigger('submit')
    await settle()

    expect(puts()).toEqual([])
    expect(view.get('#brief-time-note').text()).toBe('Pick a time of day.')
    expect(view.get('#brief-time').attributes('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(view.get('#brief-time').element)
    expect(view.find('.attention').exists()).toBe(false)
  })

  it('shows what the server refused next to the field, not as the red row', async () => {
    const view = await mountView()

    await view.get('#brief-time').setValue('23:59')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('#brief-time-note').text()).toBe('Use a time of day as HH:MM.')
    expect(view.find('.attention').exists()).toBe(false)
  })

  it('says in one red row when the changes were not saved, in the server\'s words, and keeps Save on', async () => {
    const view = await mountView()
    failPut = 'down'

    await view.get('#brief-channel-desktop').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.findAll('.attention')).toHaveLength(1)
    expect(view.get('.attention').text()).toBe('Your changes were not saved. The daily brief cannot be changed right now.')
    expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBeUndefined()
    expect(view.get('.result').text()).toBe('')
  })

  it('says the plain sentence, not the status text, when the server crashed', async () => {
    const view = await mountView()
    failPut = 'crash'

    await view.get('#brief-channel-desktop').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('.attention').text()).toBe('Your changes were not saved. Check your connection and save again.')
  })

  it('asks to check the connection when the save never reached the server', async () => {
    const view = await mountView()
    failPut = 'network'

    await view.get('#brief-channel-desktop').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('.attention').text()).toBe('Your changes were not saved. Check your connection and save again.')
  })

  it('shows a refused switch for the brief itself in the red row', async () => {
    const view = await mountView()
    failPut = 'enabled'

    await view.get('#brief-enabled').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('.attention').text()).toBe('Your changes were not saved. Your plan has no daily brief.')
  })

  it('keeps Save off while a save is on its way', async () => {
    const view = await mountView()
    holdPut = () => undefined

    await view.get('#brief-channel-desktop').trigger('click')
    await view.get('form').trigger('submit')
    await settle()

    const save = view.get('button[type="submit"]')
    expect(save.attributes('aria-disabled')).toBe('true')
    await view.get('form').trigger('submit')
    await settle()
    expect(puts()).toHaveLength(1)

    holdPut(new Response(JSON.stringify({ ...stored, channels: ['desktop'] })))
    await settle()
    expect(view.get('.result').text()).toMatch(/^Saved\. Next brief .+\.$/)
  })

  it('shows no rows when the settings cannot be read, and reads them again on Try again', async () => {
    failGet = true
    const view = await mountView()

    expect(view.get('.attention').text()).toContain('Your daily brief settings could not be loaded.')
    expect(view.find('#brief-enabled').exists()).toBe(false)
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
      expect(view.get('.attention').text()).toContain('Your daily brief settings could not be loaded.')
      expect(view.get('.attention button').attributes('aria-busy')).toBe('true')
      expect(view.get('.attention button').attributes('aria-disabled')).toBe('true')
      await view.get('.attention button').trigger('click')
      await settle()
      expect(requests.filter((request) => request.method === 'GET')).toHaveLength(attempt + 1)
      holdGet(new Response(JSON.stringify({ detail: 'Down' }), { status: 500 }))
      await settle()
      expect(view.get('.attention').text()).toContain('Your daily brief settings still could not be loaded.')
      expect(view.get('.attention').attributes('aria-busy')).toBeUndefined()
      expect(view.get('.attention button').attributes('aria-busy')).toBeUndefined()
      expect(document.activeElement).toBe(view.get('.attention button').element)
    }

    failGet = false
    holdGet = null
    await view.get('.attention button').trigger('click')
    await settle()

    expect(view.find('.attention').exists()).toBe(false)
    expect(document.activeElement).toBe(view.get('#brief-enabled').element)
  })

  describe('leaving the page', () => {
    it('asks while a switch is changed, and Keep editing stays with the change', async () => {
      const view = await mountView()
      await view.get('#brief-channel-phone').trigger('click')

      const leaving = (await leave()).done

      const asked = view.get('[role="alertdialog"]')
      expect(asked.text()).toContain('Discard your changes?')
      expect(asked.text()).toContain('They were not saved.')
      expect(document.activeElement).toBe(button(view, 'Keep editing').element)

      await button(view, 'Keep editing').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/settings/brief')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      expect(view.get('#brief-channel-phone').attributes('aria-checked')).toBe('true')
      expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBeUndefined()
    })

    it('leaves on Discard changes', async () => {
      const view = await mountView()
      await view.get('#brief-time').setValue('09:30')
      await settle()

      const leaving = (await leave()).done
      await button(view, 'Discard changes').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(view.text()).toContain('Elsewhere')
      expect(puts()).toEqual([])
    })

    it('leaves without asking when nothing changed', async () => {
      const view = await mountView()

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
    })

    it('waits for a save on its way without asking, and leaves once it is saved', async () => {
      const view = await mountView()
      await view.get('#brief-channel-phone').trigger('click')
      holdPut = () => undefined
      await view.get('form').trigger('submit')
      await settle()

      const leaving = (await leave()).done
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      expect(router.currentRoute.value.path).toBe('/settings/brief')

      holdPut(new Response(JSON.stringify({ ...stored, channels: ['phone'] })))
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })

    it('asks when a save on its way failed, as the changes are still not saved', async () => {
      const view = await mountView()
      await view.get('#brief-channel-phone').trigger('click')
      holdPut = () => undefined
      await view.get('form').trigger('submit')
      await settle()

      const leaving = (await leave()).done
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      holdPut(new Response(JSON.stringify({ detail: 'Down' }), { status: 503 }))
      await settle()

      expect(view.find('[role="alertdialog"]').exists()).toBe(true)
      await button(view, 'Keep editing').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/settings/brief')
      expect(view.text()).toContain('Your changes were not saved.')
    })

    it('leaves without asking after a save', async () => {
      const view = await mountView()
      await view.get('#brief-channel-phone').trigger('click')
      await view.get('form').trigger('submit')
      await settle()
      expect(view.get('.result').text()).toMatch(/^Saved\./)

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })
  })
  it('dims the read-only time while a save runs, as Save while it waits', () => {
    const css = source.slice(source.indexOf('<style'))

    expect(css).toMatch(/\.save\[aria-disabled='true'\] \{\s*opacity: 0\.4;/)
    expect(css).toMatch(/\.time:disabled,\s*\.time\[readonly\] \{\s*opacity: 0\.4;\s*cursor: default;/)
    expect(css).not.toMatch(/opacity: 0\.5/)
  })

  it('dims only the time field when a save runs while the brief is off, once, never its row', async () => {
    const view = await mountView()
    await view.get('#brief-enabled').trigger('click')
    holdPut = () => undefined
    await view.get('form').trigger('submit')
    await settle()

    const time = view.get('#brief-time')
    expect(time.attributes('readonly')).toBeDefined()
    expect(time.attributes('disabled')).toBeDefined()
    // Disabled and read only at once fall under the one rule of the field: dimmed once, no ancestor dims on top.
    expect(time.element.matches('.time:disabled, .time[readonly]')).toBe(true)
    for (let parent = time.element.parentElement; parent !== null; parent = parent.parentElement) {
      expect(parent.classList.contains('dim')).toBe(false)
    }

    holdPut(new Response(JSON.stringify({ ...stored, enabled: false })))
    await settle()
  })

  it('locks the form while a save runs, so no edit is lost when the save fills it', async () => {
    const view = await mountView()
    await view.get('#brief-channel-phone').trigger('click')
    holdPut = () => undefined
    await view.get('form').trigger('submit')
    await settle()

    expect(view.get('#brief-saving').text()).toBe('Your changes are being saved.')
    for (const id of ['#brief-enabled', '#brief-channel-phone', '#brief-channel-email']) {
      expect(view.get(id).attributes('aria-disabled')).toBe('true')
      expect(view.get(id).attributes('aria-describedby')).toContain('brief-saving')
    }
    expect(view.get('#brief-time').attributes('readonly')).toBeDefined()
    expect(view.get('#brief-time').attributes('aria-describedby')).toBe('brief-time-note brief-saving')

    await view.get('#brief-channel-email').trigger('click')
    await view.get('#brief-channel-phone').trigger('click')
    await view.get('#brief-enabled').trigger('click')
    await settle()
    expect(view.get('#brief-channel-email').attributes('aria-checked')).toBe('false')
    expect(view.get('#brief-channel-phone').attributes('aria-checked')).toBe('true')
    expect(view.get('#brief-enabled').attributes('aria-checked')).toBe('true')

    holdPut(new Response(JSON.stringify({ ...stored, channels: ['phone'] })))
    await settle()

    expect(puts()).toHaveLength(1)
    expect(puts()[0]!.body).toEqual({ enabled: true, deliverAt: '08:00', channels: ['phone'] })
    expect(view.get('#brief-channel-phone').attributes('aria-checked')).toBe('true')
    expect(view.get('#brief-channel-phone').attributes('aria-disabled')).toBeUndefined()
    expect(view.get('#brief-time').attributes('readonly')).toBeUndefined()
    expect(view.get('button[type="submit"]').attributes('aria-disabled')).toBe('true')
  })
})
