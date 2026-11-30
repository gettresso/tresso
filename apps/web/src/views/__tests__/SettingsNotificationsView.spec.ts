import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { h } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { ApiError } from '@/api/errors'
import { useAuthStore } from '@/stores/auth'
import SettingsNotificationsView from '../SettingsNotificationsView.vue'

const platform = vi.hoisted(() => ({ desktop: false, push: false }))

vi.mock('@/platform/desktop', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/platform/desktop')>()
  return {
    ...original,
    get isDesktop() {
      return platform.desktop
    },
  }
})

vi.mock('@/platform/webPush', () => ({
  webPushSupported: vi.fn<() => boolean>(() => platform.push),
  currentSubscription: vi.fn<() => Promise<PushSubscription | null>>(async () => null),
  enableWebPush: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  disableWebPush: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
}))

const webPush = await import('@/platform/webPush')

/** Form validation runs asynchronously; let it and the requests it starts finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** The switch named by the row title it points at. */
function switchFor(wrapper: VueWrapper, title: string) {
  const found = wrapper.findAll('[role="switch"]').find((toggle) => {
    const id = toggle.attributes('aria-labelledby')
    return id !== undefined && wrapper.find(`#${id}`).text() === title
  })
  if (found === undefined) throw new Error(`No switch named ${title}`)
  return found
}

function saveButton(wrapper: VueWrapper) {
  return wrapper.findAll('button').find((button) => button.text() === 'Save')!
}

describe('SettingsNotificationsView', () => {
  const requests: { method: string; path: string; body: unknown }[] = []
  let settings: Record<string, unknown>
  let failPatch: boolean
  let failGet: boolean
  /** A PATCH the server refuses with this answer. */
  let refusePatch: Response | null
  /** While set, a GET waits for it: the read is in flight. */
  let getGate: Promise<void> | null
  /** While set, a PATCH waits for it: the save is in flight. */
  let patchGate: Promise<void> | null
  let router: Router
  let mounted: VueWrapper[] = []

  /** The page at its own address, so leaving it goes through the router; `attach` puts it in the document for focus. */
  async function mountPage(attach = false): Promise<VueWrapper> {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/notifications', component: SettingsNotificationsView },
        { path: '/elsewhere', component: { render: () => h('p', 'Elsewhere') } },
      ],
    })
    await router.push('/settings/notifications')
    const wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: attach ? document.body : undefined })
    mounted.push(wrapper)
    return wrapper
  }

  /** Starts leaving the page and lets it ask; `done` is the navigation, which waits for the answer. */
  async function leave(): Promise<{ done: Promise<unknown> }> {
    const done = router.push('/elsewhere')
    await settle()
    return { done }
  }

  function button(wrapper: VueWrapper, text: string) {
    return wrapper.findAll('button').find((candidate) => candidate.text() === text)!
  }

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    platform.desktop = false
    platform.push = false
    requests.length = 0
    failPatch = false
    failGet = false
    refusePatch = null
    getGate = null
    patchGate = null
    settings = { channelsByKind: { brief: ['email'] }, holdMailInMeetings: true, mailPreviews: true }
    vi.stubGlobal('Notification', { permission: 'default' })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
        requests.push({ method, path: url.pathname, body })
        if (method === 'GET' && getGate !== null) await getGate
        if (method === 'GET' && failGet) {
          return new Response(JSON.stringify({ detail: 'The settings could not be read.' }), { status: 400 })
        }
        if (method === 'PATCH') {
          if (patchGate !== null) await patchGate
          if (failPatch) throw new TypeError('Failed to fetch')
          if (refusePatch !== null) return refusePatch
          if (body !== undefined) {
            const channelsByKind = { ...(settings.channelsByKind as object), ...(body.channelsByKind as object) }
            settings = { ...settings, ...body, channelsByKind }
          }
        }
        return new Response(JSON.stringify(settings))
      }),
    )
    vi.mocked(webPush.currentSubscription).mockResolvedValue(null)
    vi.mocked(webPush.enableWebPush).mockReset().mockResolvedValue(undefined)
    vi.mocked(webPush.disableWebPush).mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    for (const wrapper of mounted) wrapper.unmount()
    mounted = []
    vi.unstubAllGlobals()
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  it('shows the loading state until the settings arrive', async () => {
    const wrapper = await mountPage()
    expect(wrapper.get('.state[role="status"]').text()).toContain('Loading your settings')
    expect(saveButton(wrapper).attributes('aria-disabled')).toBe('true')
    await settle()
    expect(wrapper.find('.state').exists()).toBe(false)
  })

  it('shows the default channels for mail as switches and saves the user’s choice for mail only', async () => {
    const wrapper = await mountPage(true)
    await settle()

    expect(wrapper.get('h2').text()).toBe('Notifications')
    // Every row's line is a sentence: none is cut to one line.
    const rows = wrapper.findAll('[role="listitem"]')
    expect(rows).toHaveLength(5)
    expect(rows.every((row) => row.get('.main').classes('wrap'))).toBe(true)
    const titles = ['Phone', 'Desktop app and browsers', 'Email']
    expect(titles.map((title) => switchFor(wrapper, title).attributes('aria-checked'))).toEqual(['true', 'true', 'false'])

    await switchFor(wrapper, 'Desktop app and browsers').trigger('click')
    await switchFor(wrapper, 'Email').trigger('click')
    const save = saveButton(wrapper)
    expect(save.attributes('aria-disabled')).toBeUndefined()
    ;(save.element as HTMLButtonElement).focus()
    await save.trigger('click')
    await settle()

    const patch = requests.find((request) => request.method === 'PATCH')
    expect(patch).toEqual({ method: 'PATCH', path: '/api/v1/notification-settings', body: { channelsByKind: { mail: ['phone', 'email'] }, holdMailInMeetings: true, mailPreviews: true } })
    expect(wrapper.get('.result[role="status"]').text()).toBe('Saved.')
    expect(settings.channelsByKind).toEqual({ brief: ['email'], mail: ['phone', 'email'] })
    // Nothing left to save: dimmed again, never disabled, so the focus stays on it.
    expect(save.attributes('aria-disabled')).toBe('true')
    expect(save.attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(save.element)
  })

  it('keeps Save waiting until something differs from what is saved, and a press then does nothing', async () => {
    const wrapper = await mountPage()
    await settle()

    const save = saveButton(wrapper)
    expect(save.attributes('aria-disabled')).toBe('true')
    await save.trigger('click')
    await settle()
    expect(requests.some((request) => request.method === 'PATCH')).toBe(false)
    expect(wrapper.get('.result').text()).toBe('')

    const phone = switchFor(wrapper, 'Phone')
    await phone.trigger('click')
    expect(save.attributes('aria-disabled')).toBeUndefined()
    // Back to what is saved, in another order: nothing to save.
    await phone.trigger('click')
    expect(save.attributes('aria-disabled')).toBe('true')
  })

  it('says so when no channel is left', async () => {
    const wrapper = await mountPage()
    await settle()

    await switchFor(wrapper, 'Phone').trigger('click')
    await switchFor(wrapper, 'Desktop app and browsers').trigger('click')
    await saveButton(wrapper).trigger('click')
    await settle()

    expect(wrapper.get('.result[role="status"]').text()).toBe('Saved. New mail no longer notifies you.')
  })

  it('turns message content off in notifications and keeps the privacy note', async () => {
    const wrapper = await mountPage()
    await settle()

    const previews = switchFor(wrapper, 'Show message content')
    expect(previews.attributes('aria-checked')).toBe('true')
    expect(wrapper.get(`#${previews.attributes('aria-describedby')}`).text()).toBe(
      'Sender, subject and first words; on a phone these pass through Expo, Apple and Google unencrypted. Off, a notification only says which account has new mail.',
    )
    await previews.trigger('click')
    await saveButton(wrapper).trigger('click')
    await settle()

    expect(requests.find((request) => request.method === 'PATCH')?.body).toMatchObject({ mailPreviews: false })
    expect(settings.mailPreviews).toBe(false)
  })

  it('saves holding notifications in meetings', async () => {
    const wrapper = await mountPage()
    await settle()

    await switchFor(wrapper, 'Hold notifications while I am in a meeting').trigger('click')
    await saveButton(wrapper).trigger('click')
    await settle()

    expect(requests.find((request) => request.method === 'PATCH')?.body).toMatchObject({ holdMailInMeetings: false })
  })

  it('locks the switches and Save while a save is in flight', async () => {
    const wrapper = await mountPage()
    await settle()

    await switchFor(wrapper, 'Email').trigger('click')
    let release: () => void = () => undefined
    patchGate = new Promise<void>((resolve) => (release = resolve))
    await saveButton(wrapper).trigger('click')
    // Busy from the press on, before validation has even finished.
    expect(saveButton(wrapper).attributes('aria-disabled')).toBe('true')
    expect(saveButton(wrapper).attributes('aria-busy')).toBe('true')
    await saveButton(wrapper).trigger('click')
    await settle()

    expect(saveButton(wrapper).attributes('aria-disabled')).toBe('true')
    const email = switchFor(wrapper, 'Email')
    expect(email.attributes('aria-disabled')).toBe('true')
    // A locked switch says why, to a screen reader too.
    expect(email.attributes('aria-describedby')?.split(' ')).toContain('notify-saving')
    expect(wrapper.get('#notify-saving').text()).toBe('Your changes are being saved.')
    await email.trigger('click')
    expect(email.attributes('aria-checked')).toBe('true')
    await saveButton(wrapper).trigger('click')
    await settle()
    expect(requests.filter((request) => request.method === 'PATCH')).toHaveLength(1)

    release()
    await settle()
    expect(wrapper.get('.result').text()).toBe('Saved.')
    expect(switchFor(wrapper, 'Email').attributes('aria-disabled')).toBeUndefined()
    expect(switchFor(wrapper, 'Email').attributes('aria-describedby')).toBe('notify-email-line')
  })

  it('gives the server’s reason when it refused the save with one', async () => {
    const wrapper = await mountPage()
    await settle()

    refusePatch = new Response(JSON.stringify({ detail: 'Email notifications need a confirmed notification address.' }), { status: 422 })
    await switchFor(wrapper, 'Email').trigger('click')
    await saveButton(wrapper).trigger('click')
    await settle()

    expect(wrapper.get('.attention').text()).toBe('Your changes were not saved. Email notifications need a confirmed notification address.')
    expect(switchFor(wrapper, 'Email').attributes('aria-checked')).toBe('true')
    expect(saveButton(wrapper).attributes('aria-disabled')).toBeUndefined()
  })

  it('says the plain sentence when the server refused the save without a reason', async () => {
    const wrapper = await mountPage()
    await settle()

    refusePatch = new Response('', { status: 500 })
    await switchFor(wrapper, 'Email').trigger('click')
    await saveButton(wrapper).trigger('click')
    await settle()

    const text = wrapper.get('.attention').text()
    expect(text).toBe('Your changes were not saved. Check your connection and save again.')
    expect(text).not.toContain('Request to')
  })

  it('says the plain sentence, not the status text, when the server crashed', async () => {
    const wrapper = await mountPage()
    await settle()

    // A server error as production answers it: API Platform puts the status text in the detail.
    refusePatch = new Response(JSON.stringify({ type: '/errors/500', title: 'Internal Server Error', status: 500, detail: 'Internal Server Error' }), { status: 500, headers: { 'Content-Type': 'application/problem+json' } })
    await switchFor(wrapper, 'Email').trigger('click')
    await saveButton(wrapper).trigger('click')
    await settle()

    expect(wrapper.get('.attention').text()).toBe('Your changes were not saved. Check your connection and save again.')
  })

  it('says a failed save plainly and keeps the unsaved choice ready to save again', async () => {
    const wrapper = await mountPage()
    await settle()

    failPatch = true
    await switchFor(wrapper, 'Email').trigger('click')
    await saveButton(wrapper).trigger('click')
    await settle()

    const rows = wrapper.findAll('.attention')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.attributes('role')).toBe('status')
    expect(rows[0]!.text()).toBe('Your changes were not saved. Check your connection and save again.')
    expect(wrapper.get('.result').text()).toBe('')
    expect(saveButton(wrapper).attributes('aria-disabled')).toBeUndefined()

    failPatch = false
    await saveButton(wrapper).trigger('click')
    await settle()
    expect(wrapper.find('.attention').exists()).toBe(false)
    expect(wrapper.get('.result').text()).toBe('Saved.')
  })

  it('shows no switches when the settings could not be read, and reads them again on Try again', async () => {
    failGet = true
    const wrapper = await mountPage(true)
    await settle()

    const row = wrapper.get('.attention')
    expect(row.text()).toContain('Your notification settings could not be loaded.')
    expect(wrapper.findAll('[role="switch"]')).toHaveLength(0)
    expect(saveButton(wrapper).attributes('aria-disabled')).toBe('true')

    // Busy while it reads: a second press is ignored, and the row holds its first words without reading them out as a
    // failure. Every read that fails again keeps the row and its button, and the row says so each time.
    const gets = () => requests.filter((request) => request.method === 'GET' && request.path === '/api/v1/notification-settings').length
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = gets()
      let release: () => void = () => undefined
      getGate = new Promise<void>((resolve) => (release = resolve))
      wrapper.get<HTMLButtonElement>('.attention button').element.focus()
      await wrapper.get('.attention button').trigger('click')
      expect(wrapper.get('.attention').attributes('aria-busy')).toBe('true')
      expect(wrapper.get('.attention').text()).toContain('Your notification settings could not be loaded.')
      expect(wrapper.get('.attention button').attributes('aria-busy')).toBe('true')
      expect(wrapper.get('.attention button').attributes('aria-disabled')).toBe('true')
      await wrapper.get('.attention button').trigger('click')
      getGate = null
      release()
      await settle()
      expect(gets()).toBe(before + 1)

      expect(wrapper.get('.attention').attributes('aria-busy')).toBeUndefined()
      expect(wrapper.get('.attention button').attributes('aria-busy')).toBeUndefined()
      expect(wrapper.get('.attention').text()).toContain('Your notification settings could still not be loaded. Check your connection and try again.')
      expect(document.activeElement).toBe(wrapper.get('.attention button').element)
    }

    failGet = false
    await wrapper.get('.attention button').trigger('click')
    await settle()
    expect(wrapper.find('.attention').exists()).toBe(false)
    const phone = switchFor(wrapper, 'Phone')
    expect(phone.attributes('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(phone.element)
  })

  it('names the channel after this computer in the desktop app and has no browser card there', async () => {
    platform.desktop = true
    // The desktop app keeps its sign-in in the keychain, which a test has not: answer the read directly.
    vi.spyOn(useAuthStore(), 'api').mockResolvedValue(settings as never)
    const wrapper = await mountPage()
    await settle()

    expect(switchFor(wrapper, 'This computer and browsers').attributes('aria-checked')).toBe('true')
    expect(wrapper.find('[aria-label="This browser"]').exists()).toBe(false)
  })

  describe('this browser', () => {
    beforeEach(() => {
      platform.push = true
    })

    it('asks for permission only on Turn on, acts at once without Save, and turns off again', async () => {
      const wrapper = await mountPage()
      await settle()
      useAuthStore().me = { id: 'user-1' } as never

      const card = wrapper.get('[aria-label="This browser"]')
      expect(card.text()).toContain('Off. Turn it on only if you do not use the Tresso app on this computer.')
      expect(card.find('[role="switch"]').exists()).toBe(false)
      expect(webPush.enableWebPush).not.toHaveBeenCalled()

      vi.mocked(webPush.currentSubscription).mockResolvedValue({} as PushSubscription)
      await card.get('button').trigger('click')
      await settle()

      expect(webPush.enableWebPush).toHaveBeenCalledOnce()
      expect(vi.mocked(webPush.enableWebPush).mock.calls[0]![2]).toBe('user-1')
      expect(card.text()).toContain('On. Notifications come here, also while Tresso is closed. If you also use the Tresso app here, you get each one twice.')
      expect(card.get('button').text()).toBe('Turn off')
      expect(saveButton(wrapper).attributes('aria-disabled')).toBe('true')
      expect(requests.some((request) => request.method === 'PATCH')).toBe(false)

      vi.mocked(webPush.currentSubscription).mockResolvedValue(null)
      await card.get('button').trigger('click')
      await settle()
      expect(webPush.disableWebPush).toHaveBeenCalledOnce()
      expect(card.get('button').text()).toBe('Turn on')
    })

    it('shows it on when this browser already has permission and a subscription', async () => {
      vi.stubGlobal('Notification', { permission: 'granted' })
      vi.mocked(webPush.currentSubscription).mockResolvedValue({} as PushSubscription)
      const wrapper = await mountPage()
      await settle()

      expect(wrapper.get('[aria-label="This browser"]').get('button').text()).toBe('Turn off')
    })

    it('says so in one attention row when the browser blocks notifications', async () => {
      const wrapper = await mountPage()
      await settle()
      useAuthStore().me = { id: 'user-1' } as never
      vi.mocked(webPush.enableWebPush).mockImplementation(async () => {
        vi.stubGlobal('Notification', { permission: 'denied' })
        throw new Error('Notifications are blocked for Tresso in this browser. Allow them in the site settings and try again.')
      })

      const card = wrapper.get('[aria-label="This browser"]')
      await card.get('button').trigger('click')
      await settle()

      const rows = card.findAll('.attention')
      expect(rows).toHaveLength(1)
      expect(rows[0]!.text()).toBe('Your browser blocks notifications for Tresso. Allow them in the browser settings.')
      expect(card.get('button').text()).toBe('Turn on')
    })

    it('shows what else went wrong while turning it on', async () => {
      const wrapper = await mountPage()
      await settle()
      useAuthStore().me = { id: 'user-1' } as never
      vi.mocked(webPush.enableWebPush).mockRejectedValue(new Error('This Tresso server does not send browser notifications (it has no Web Push key).'))

      const card = wrapper.get('[aria-label="This browser"]')
      await card.get('button').trigger('click')
      await settle()

      expect(card.get('.attention').text()).toBe('This Tresso server does not send browser notifications (it has no Web Push key).')
    })

    it('gives the server’s reason when registering this browser was refused with one', async () => {
      const wrapper = await mountPage()
      await settle()
      useAuthStore().me = { id: 'user-1' } as never
      vi.mocked(webPush.enableWebPush).mockRejectedValue(await ApiError.fromResponse('/api/v1/notification-devices', new Response(JSON.stringify({ detail: 'You have too many devices.' }), { status: 422 })))

      const card = wrapper.get('[aria-label="This browser"]')
      await card.get('button').trigger('click')
      await settle()

      expect(card.get('.attention').text()).toBe('You have too many devices.')
    })

    it('says the plain sentence when this browser could not be set up for another reason', async () => {
      const wrapper = await mountPage()
      await settle()
      useAuthStore().me = { id: 'user-1' } as never
      vi.mocked(webPush.enableWebPush).mockRejectedValue(await ApiError.fromResponse('/api/v1/notification-devices', new Response('', { status: 503 })))

      const card = wrapper.get('[aria-label="This browser"]')
      await card.get('button').trigger('click')
      await settle()
      expect(card.get('.attention').text()).toBe('This browser could not be set up. Check your connection and try again.')

      vi.mocked(webPush.disableWebPush).mockRejectedValue(new TypeError('Failed to fetch'))
      vi.mocked(webPush.enableWebPush).mockResolvedValue(undefined)
      vi.mocked(webPush.currentSubscription).mockResolvedValue({} as PushSubscription)
      await card.get('button').trigger('click')
      await settle()
      await card.get('button').trigger('click')
      await settle()
      expect(card.get('.attention').text()).toBe('This browser could not be set up. Check your connection and try again.')
    })

    it('ignores a second press while it is busy', async () => {
      const wrapper = await mountPage()
      await settle()
      useAuthStore().me = { id: 'user-1' } as never
      let finish: () => void = () => undefined
      vi.mocked(webPush.enableWebPush).mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)))

      const button = wrapper.get('[aria-label="This browser"]').get('button')
      await button.trigger('click')
      expect(button.attributes('aria-disabled')).toBe('true')
      await button.trigger('click')
      expect(webPush.enableWebPush).toHaveBeenCalledOnce()
      finish()
      await settle()
      expect(button.attributes('aria-disabled')).toBeUndefined()
    })
  })

  describe('leaving the page', () => {
    it('asks while a switch is changed, and Keep editing stays with the change', async () => {
      const wrapper = await mountPage(true)
      await settle()
      await switchFor(wrapper, 'Email').trigger('click')

      const leaving = (await leave()).done

      const asked = wrapper.get('[role="alertdialog"]')
      expect(asked.text()).toContain('Discard your changes?')
      expect(asked.text()).toContain('They were not saved.')
      expect(document.activeElement).toBe(button(wrapper, 'Keep editing').element)

      await button(wrapper, 'Keep editing').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/settings/notifications')
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
      expect(switchFor(wrapper, 'Email').attributes('aria-checked')).toBe('true')
      expect(saveButton(wrapper).attributes('aria-disabled')).toBeUndefined()
    })

    it('leaves on Discard changes', async () => {
      const wrapper = await mountPage(true)
      await settle()
      await switchFor(wrapper, 'Show message content').trigger('click')

      const leaving = (await leave()).done
      await button(wrapper, 'Discard changes').trigger('click')
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(wrapper.text()).toContain('Elsewhere')
      expect(requests.filter((request) => request.method === 'PATCH')).toEqual([])
    })

    it('leaves without asking when nothing changed, also after turning this browser on', async () => {
      platform.push = true
      const wrapper = await mountPage(true)
      await settle()
      useAuthStore().me = { id: 'user-1' } as never
      vi.mocked(webPush.currentSubscription).mockResolvedValue({} as PushSubscription)
      await button(wrapper, 'Turn on').trigger('click')
      await settle()
      expect(webPush.enableWebPush).toHaveBeenCalledOnce()
      expect(button(wrapper, 'Turn off')).toBeDefined()

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
    })

    it('waits for a save on its way without asking, and leaves once it is saved', async () => {
      const wrapper = await mountPage(true)
      await settle()
      await switchFor(wrapper, 'Phone').trigger('click')
      let release: () => void = () => undefined
      patchGate = new Promise<void>((resolve) => (release = resolve))
      await saveButton(wrapper).trigger('click')
      await settle()

      const leaving = (await leave()).done
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
      expect(router.currentRoute.value.path).toBe('/settings/notifications')

      patchGate = null
      release()
      await leaving
      await settle()

      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(requests.filter((request) => request.method === 'PATCH')).toHaveLength(1)
    })

    it('asks when a save on its way failed, as the changes are still not saved', async () => {
      const wrapper = await mountPage(true)
      await settle()
      await switchFor(wrapper, 'Phone').trigger('click')
      let release: () => void = () => undefined
      patchGate = new Promise<void>((resolve) => (release = resolve))
      await saveButton(wrapper).trigger('click')
      await settle()

      const leaving = (await leave()).done
      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
      refusePatch = new Response(JSON.stringify({ detail: 'Not now.' }), { status: 503 })
      patchGate = null
      release()
      await settle()

      expect(wrapper.find('[role="alertdialog"]').exists()).toBe(true)
      await button(wrapper, 'Keep editing').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/settings/notifications')
    })

    it('leaves without asking after a save', async () => {
      const wrapper = await mountPage(true)
      await settle()
      await switchFor(wrapper, 'Phone').trigger('click')
      await saveButton(wrapper).trigger('click')
      await settle()
      expect(wrapper.get('.result').text()).toBe('Saved.')

      await (await leave()).done

      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })
  })
})
