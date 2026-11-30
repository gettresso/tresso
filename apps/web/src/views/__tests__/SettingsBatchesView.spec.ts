import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { h } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { batchTimeLabel, type BatchSchedule, type SyncedMailAccount } from '@tresso/core'
import { useBatchesStore } from '@/stores/batches'
import { useMailStore } from '@/stores/mail'
import SettingsBatchesView from '../SettingsBatchesView.vue'
import source from '../SettingsBatchesView.vue?raw'

const BROWSER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone
/** A zone other than the browser's, so a test can tell which one the form took. */
const SAVED_ZONE = BROWSER_ZONE === 'Pacific/Chatham' ? 'Europe/Amsterdam' : 'Pacific/Chatham'
const NEXT = '2026-10-20T14:00:00Z'
const FIRST_NEXT = '2026-10-20T09:00:00Z'

/** Form validation runs asynchronously; let it and the requests it starts finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('SettingsBatchesView', () => {
  const writes: { method: string; body: unknown }[] = []
  let schedule: BatchSchedule
  /** How the next PUT fails: refused by the server, or never reaching it. */
  let failSave: 'refuse' | 'network' | null
  let failLoad: boolean
  /** A load that waits until the test lets it answer. */
  let holdLoad: Promise<void> | null
  /** A save that waits until the test lets it answer. */
  let holdSave: Promise<void> | null
  let wrapper: VueWrapper | null = null
  let router: Router

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    writes.length = 0
    failSave = null
    failLoad = false
    holdLoad = null
    holdSave = null
    schedule = { times: ['09:00', '16:00'], timeZone: SAVED_ZONE, configured: true, nextBatchAt: FIRST_NEXT }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        if (url.pathname !== '/api/v1/batch-delivery') {
          return new Response('{}', { status: 404 })
        }
        if ((init?.method ?? 'GET') === 'GET') {
          await holdLoad
          return failLoad ? new Response(JSON.stringify({ detail: 'Something broke.' }), { status: 500 }) : new Response(JSON.stringify(schedule))
        }
        const body = JSON.parse(String(init?.body)) as { times: string[]; timeZone: string }
        writes.push({ method: init?.method ?? 'GET', body })
        await holdSave
        if (failSave === 'network') {
          throw new TypeError('Failed to fetch')
        }
        if (failSave === 'refuse') {
          return new Response(JSON.stringify({ detail: 'timeZone: Use a known time zone.', violations: [{ propertyPath: 'timeZone', message: 'Use a known time zone.' }] }), { status: 422 })
        }
        return new Response(JSON.stringify({ ...body, configured: true, nextBatchAt: NEXT }))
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
        { path: '/settings/batches', component: SettingsBatchesView },
        { path: '/elsewhere', component: { render: () => h('p', 'Elsewhere') } },
      ],
    })
    await router.push('/settings/batches')
    wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: document.body })
    await settle()
    return wrapper
  }

  type View = Awaited<ReturnType<typeof mountView>>

  function timeInputs(view: View) {
    return view.findAll<HTMLInputElement>('input[type="time"]')
  }

  function addButton(view: View) {
    return view.findAll('button').find((button) => button.text() === 'Add a batch time')!
  }

  function saveButton(view: View) {
    return view.findAll('button').find((button) => button.text() === 'Save')!
  }

  /** Clicks Save, which submits the form it heads. */
  async function clickSave(view: View): Promise<void> {
    await saveButton(view).trigger('click')
    await settle()
  }

  function button(view: View, text: string) {
    return view.findAll('button').find((candidate) => candidate.text() === text)!
  }

  /** Starts leaving the page and lets it ask; `done` is the navigation, which waits for the answer. */
  async function leave(): Promise<{ done: Promise<unknown> }> {
    const done = router.push('/elsewhere')
    await settle()
    return { done }
  }

  function mailAccount(id: string, displayName: string, provider: string): SyncedMailAccount {
    return { id, emailAddress: `${id}@example.test`, displayName, provider, status: 'active', statusDetail: null, lastSyncedAt: null, defaultSignatureId: null, calendarStatus: 'unknown', calendarStatusDetail: null }
  }

  it('names each mail server account that offers no one-click unsubscribe, with why', async () => {
    useMailStore().accounts = [mailAccount('work', 'Work', 'imap'), mailAccount('gmail', 'Personal', 'gmail'), mailAccount('home', 'Home', 'imap')]

    const note = (await mountView()).get('[role="note"]')
    const rows = note.findAll('[role="listitem"]')

    expect(rows.map((row) => row.find('.row-title').text())).toEqual(['No one-click unsubscribe for work@example.test', 'No one-click unsubscribe for home@example.test'])
    expect(rows[0]!.text()).toContain("Tresso cannot check who really sent mail on this kind of account, so unsubscribe on the sender's website.")
  })

  it('has nothing to explain when every account can unsubscribe', async () => {
    useMailStore().accounts = [mailAccount('gmail', 'Personal', 'gmail')]

    expect((await mountView()).find('[role="note"]').exists()).toBe(false)
  })

  it('shows the saved times, zone and next batch, with Save dimmed until something changes', async () => {
    const view = await mountView()

    expect(view.get('h2').text()).toBe('Batched delivery')
    expect(timeInputs(view).map((input) => input.element.value)).toEqual(['09:00', '16:00'])
    expect(timeInputs(view).map((input) => input.attributes('aria-label'))).toEqual(['Batch time 1', 'Batch time 2'])
    expect(view.get<HTMLSelectElement>('#batch-time-zone').element.value).toBe(SAVED_ZONE)
    expect(view.text()).toContain('Batch times are in this time zone.')
    expect(view.text()).toContain(`Next batch at ${batchTimeLabel(Date.parse(FIRST_NEXT))}`)
    expect(view.text()).toContain('Up to 8 a day')
    expect(saveButton(view).attributes('aria-disabled')).toBe('true')

    await clickSave(view)
    expect(writes).toEqual([])

    await timeInputs(view)[1]!.setValue('17:00')
    await settle()

    expect(saveButton(view).attributes('aria-disabled')).toBeUndefined()
    expect(view.text()).not.toContain('Next batch at')
  })

  it('offers the browser\'s time zone while the user has not picked one, and saving makes it theirs', async () => {
    schedule = { ...schedule, configured: false, timeZone: SAVED_ZONE }
    const view = await mountView()

    expect(view.get<HTMLSelectElement>('#batch-time-zone').element.value).toBe(BROWSER_ZONE)
    expect(view.text()).toContain('The time zone of this device. Save to use it for your batches.')
    expect(view.text()).not.toContain('Next batch at')
    expect(saveButton(view).attributes('aria-disabled')).toBeUndefined()

    await clickSave(view)

    expect(writes).toEqual([{ method: 'PUT', body: { times: ['09:00', '16:00'], timeZone: BROWSER_ZONE } }])
    expect(view.text()).toContain('Batch times are in this time zone.')
  })

  it('needs at least one time, and says so as soon as the last one goes', async () => {
    const view = await mountView()

    await view.get('button[aria-label="Remove batch time 2"]').trigger('click')
    await settle()
    expect(document.activeElement).toBe(addButton(view).element)
    await view.get('button[aria-label="Remove batch time 1"]').trigger('click')
    await settle()

    expect(view.text()).toContain('Add at least one batch time.')
    expect(view.text()).not.toContain('Up to 8 a day')
    expect(addButton(view).attributes('aria-describedby')).toBe('batch-times-error')
    expect(document.activeElement).toBe(addButton(view).element)

    await clickSave(view)

    expect(writes).toEqual([])
    expect(document.activeElement).toBe(addButton(view).element)
  })

  it('moves focus to the next row\'s remove button after removing a time', async () => {
    schedule = { ...schedule, times: ['09:00', '12:00', '16:00'] }
    const view = await mountView()

    await view.get('button[aria-label="Remove batch time 1"]').trigger('click')
    await settle()

    expect(timeInputs(view).map((input) => input.element.value)).toEqual(['12:00', '16:00'])
    expect(document.activeElement).toBe(view.get('button[aria-label="Remove batch time 1"]').element)
  })

  it('refuses a time twice before asking the server, and puts the cursor on it', async () => {
    const view = await mountView()

    await timeInputs(view)[1]!.setValue('09:00')
    await clickSave(view)

    expect(writes).toEqual([])
    expect(view.text()).toContain('09:00 is already a batch time.')
    expect(timeInputs(view)[1]!.attributes('aria-invalid')).toBe('true')
    expect(timeInputs(view)[1]!.attributes('aria-describedby')).toBe('batch-time-error-1')
    expect(document.activeElement).toBe(timeInputs(view)[1]!.element)
  })

  it('adds up to eight times, each focused, and saves them in the order of the day with the next batch', async () => {
    const view = await mountView()

    await view.get('button[aria-label="Remove batch time 1"]').trigger('click')
    await addButton(view).trigger('click')
    await settle()
    expect(timeInputs(view).map((input) => input.element.value)).toEqual(['16:00', '08:00'])
    expect(document.activeElement).toBe(timeInputs(view)[1]!.element)
    for (let i = 0; i < 6; i++) {
      await addButton(view).trigger('click')
    }
    await settle()
    expect(timeInputs(view)).toHaveLength(8)
    expect(document.activeElement).toBe(timeInputs(view)[7]!.element)
    expect(addButton(view).attributes('aria-disabled')).toBe('true')
    await addButton(view).trigger('click')
    await settle()
    expect(timeInputs(view)).toHaveLength(8)

    saveButton(view).element.focus()
    await clickSave(view)

    expect(writes).toEqual([
      { method: 'PUT', body: { times: ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '16:00'], timeZone: SAVED_ZONE } },
    ])
    const statuses = view.findAll('[role="status"]')
    expect(statuses).toHaveLength(1)
    expect(statuses[0]!.text()).toBe(`Saved. Next batch at ${batchTimeLabel(Date.parse(NEXT))}.`)
    expect(saveButton(view).attributes('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(saveButton(view).element)

    await timeInputs(view)[0]!.setValue('07:00')
    await settle()

    expect(view.get('[role="status"]').text()).toBe('')
  })

  it('shows what the server refused on the field, and puts the cursor there', async () => {
    const view = await mountView()
    failSave = 'refuse'

    await timeInputs(view)[1]!.setValue('17:00')
    await clickSave(view)

    expect(view.get('#batch-time-zone').attributes('aria-invalid')).toBe('true')
    expect(view.get('#batch-time-zone').attributes('aria-describedby')).toBe('batch-time-zone-hint batch-time-zone-error')
    expect(view.text()).toContain('Use a known time zone.')
    expect(document.activeElement).toBe(view.get('#batch-time-zone').element)
    expect(view.text()).not.toContain('Your changes were not saved.')
  })

  it('says once in a red row when a save did not get through, and keeps the changes', async () => {
    const view = await mountView()
    failSave = 'network'

    await timeInputs(view)[1]!.setValue('17:00')
    await clickSave(view)

    const statuses = view.findAll('[role="status"]').map((status) => status.text())
    // The header's save result stays empty: the red row is the one thing said.
    expect(statuses).toEqual(['', 'Your changes were not saved. Check your connection and save again.'])
    expect(timeInputs(view)[1]!.element.value).toBe('17:00')
    expect(saveButton(view).attributes('aria-disabled')).toBeUndefined()

    failSave = null
    await clickSave(view)

    expect(view.text()).not.toContain('Your changes were not saved.')
    expect(view.text()).toContain('Saved. Next batch at')
  })

  it('offers to try again when the times could not be loaded, then focuses the first time', async () => {
    failLoad = true
    const view = await mountView()

    expect(view.text()).toContain('Your batch times could not be loaded.')
    expect(view.find('input[type="time"]').exists()).toBe(false)
    expect(view.findAll('button').some((button) => button.text() === 'Save')).toBe(false)

    failLoad = false
    await view.findAll('button').find((button) => button.text() === 'Try again')!.trigger('click')
    await settle()

    expect(view.text()).not.toContain('could not be loaded')
    expect(document.activeElement).toBe(timeInputs(view)[0]!.element)
  })

  describe('leaving the page', () => {
    it('asks while a time is changed, and Keep editing stays with the change', async () => {
      const view = await mountView()
      await timeInputs(view)[1]!.setValue('17:00')
      await settle()

      const leaving = (await leave()).done

      const asked = view.get('[role="alertdialog"]')
      expect(asked.text()).toContain('Discard your changes?')
      expect(asked.text()).toContain('They were not saved.')
      expect(document.activeElement).toBe(button(view, 'Keep editing').element)

      await button(view, 'Keep editing').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/settings/batches')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      expect(timeInputs(view).map((input) => input.element.value)).toEqual(['09:00', '17:00'])
      expect(saveButton(view).attributes('aria-disabled')).toBeUndefined()
    })

    it('leaves on Discard changes', async () => {
      const view = await mountView()
      await view.get('button[aria-label="Remove batch time 2"]').trigger('click')
      await settle()

      const leaving = (await leave()).done
      await button(view, 'Discard changes').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(view.text()).toContain('Elsewhere')
      expect(writes).toEqual([])
    })

    it('leaves without asking when nothing changed', async () => {
      const view = await mountView()

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
    })

    it('leaves without asking after a save', async () => {
      const view = await mountView()
      await timeInputs(view)[1]!.setValue('17:00')
      await clickSave(view)
      expect(view.text()).toContain('Saved. Next batch at')

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })

    it('does not ask on a first visit where only the device\'s time zone waits to be saved', async () => {
      schedule = { ...schedule, configured: false }
      const view = await mountView()
      expect(saveButton(view).attributes('aria-disabled')).toBeUndefined()

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(writes).toEqual([])
    })

    it('asks on a first visit once the user changed something', async () => {
      schedule = { ...schedule, configured: false }
      const view = await mountView()
      await timeInputs(view)[0]!.setValue('08:00')
      await settle()

      const leaving = (await leave()).done

      expect(view.find('[role="alertdialog"]').exists()).toBe(true)
      await button(view, 'Keep editing').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/settings/batches')
    })

    it('waits for a save on its way without asking, and leaves once it is saved', async () => {
      const view = await mountView()
      await timeInputs(view)[1]!.setValue('17:00')
      await settle()
      let answer!: () => void
      holdSave = new Promise((resolve) => {
        answer = resolve
      })
      await clickSave(view)

      const leaving = (await leave()).done
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      expect(router.currentRoute.value.path).toBe('/settings/batches')

      answer()
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(writes).toHaveLength(1)
    })

    it('asks when a save on its way failed, as the changes are still not saved', async () => {
      const view = await mountView()
      await timeInputs(view)[1]!.setValue('17:00')
      await settle()
      failSave = 'network'
      let answer!: () => void
      holdSave = new Promise((resolve) => {
        answer = resolve
      })
      await clickSave(view)

      const leaving = (await leave()).done
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
      answer()
      await settle()

      expect(view.find('[role="alertdialog"]').exists()).toBe(true)
      await button(view, 'Keep editing').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/settings/batches')
      expect(timeInputs(view)[1]!.element.value).toBe('17:00')
    })

    it('asks after a save that failed', async () => {
      const view = await mountView()
      failSave = 'network'
      await timeInputs(view)[1]!.setValue('17:00')
      await clickSave(view)
      expect(view.text()).toContain('Your changes were not saved.')

      const leaving = (await leave()).done

      expect(view.find('[role="alertdialog"]').exists()).toBe(true)
      await button(view, 'Discard changes').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })

    it('does not ask after the schedule was read again in the background while nothing changed', async () => {
      const view = await mountView()
      schedule = { ...schedule, times: ['08:00', '16:00'], nextBatchAt: NEXT }
      await useBatchesStore().reload()
      await settle()
      expect(timeInputs(view).map((input) => input.element.value)).toEqual(['08:00', '16:00'])

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(view.find('[role="alertdialog"]').exists()).toBe(false)
    })
  })

  it('keeps Try again busy while it reads, ignores a second press, and says each time it failed again', async () => {
    failLoad = true
    const view = await mountView()
    const row = () => view.get('.attention')
    expect(row().text()).toContain('Your batch times could not be loaded.')

    for (let attempt = 0; attempt < 3; attempt++) {
      let answer!: () => void
      holdLoad = new Promise((resolve) => {
        answer = resolve
      })
      button(view, 'Try again').element.focus()
      await button(view, 'Try again').trigger('click')
      await settle()

      // While it reads, the row is busy and holds its first words, so they are not read out as a failure.
      expect(row().attributes('aria-busy')).toBe('true')
      expect(button(view, 'Try again').attributes('aria-busy')).toBe('true')
      expect(button(view, 'Try again').attributes('aria-disabled')).toBe('true')
      expect(row().text()).toContain('Your batch times could not be loaded.')
      const reads = vi.mocked(fetch).mock.calls.length
      await button(view, 'Try again').trigger('click')
      await settle()
      expect(vi.mocked(fetch).mock.calls.length).toBe(reads)

      answer()
      await settle()

      expect(row().attributes('aria-busy')).toBeUndefined()
      expect(button(view, 'Try again').attributes('aria-busy')).toBeUndefined()
      expect(row().text()).toContain('Your batch times still could not be loaded.')
      expect(document.activeElement).toBe(button(view, 'Try again').element)
    }
  })

  it('dims the read-only times and the locked zone while a save runs, as Add and Remove', () => {
    const css = source.slice(source.indexOf('<style'))

    expect(css).toMatch(/\.time-input\[readonly\],\s*\.zone\[aria-disabled='true'\] \{\s*opacity: 0\.4;\s*cursor: default;/)
    expect(css).toMatch(/\.remove\[aria-disabled='true'\] \{\s*opacity: 0\.4;/)
    expect(css).toMatch(/\.add\[aria-disabled='true'\] \{\s*opacity: 0\.4;/)
  })

  it('locks the form while a save runs, so no edit is lost when the save fills it', async () => {
    const view = await mountView()
    await timeInputs(view)[1]!.setValue('17:00')
    await settle()
    let answer!: () => void
    holdSave = new Promise((resolve) => {
      answer = resolve
    })
    await clickSave(view)

    expect(timeInputs(view).every((input) => input.attributes('readonly') !== undefined)).toBe(true)
    expect(timeInputs(view)[0]!.attributes('aria-describedby')).toBe('batches-saving')
    expect(view.get('#batches-saving').text()).toBe('Your changes are being saved.')
    expect(addButton(view).attributes('aria-disabled')).toBe('true')
    expect(view.get('button[aria-label="Remove batch time 1"]').attributes('aria-disabled')).toBe('true')
    expect(view.get('#batch-time-zone').attributes('aria-disabled')).toBe('true')

    await addButton(view).trigger('click')
    await view.get('button[aria-label="Remove batch time 1"]').trigger('click')
    const zone = view.get<HTMLSelectElement>('#batch-time-zone')
    const other = [...zone.element.options].map((option) => option.value).find((value) => value !== SAVED_ZONE)!
    await zone.setValue(other)
    await settle()

    expect(timeInputs(view).map((input) => input.element.value)).toEqual(['09:00', '17:00'])
    expect(zone.element.value).toBe(SAVED_ZONE)

    answer()
    await settle()

    expect(writes).toEqual([{ method: 'PUT', body: { times: ['09:00', '17:00'], timeZone: SAVED_ZONE } }])
    expect(timeInputs(view).map((input) => input.element.value)).toEqual(['09:00', '17:00'])
    expect(zone.element.value).toBe(SAVED_ZONE)
    expect(timeInputs(view)[0]!.attributes('readonly')).toBeUndefined()
    expect(addButton(view).attributes('aria-disabled')).toBeUndefined()
    expect(saveButton(view).attributes('aria-disabled')).toBe('true')
  })
})
