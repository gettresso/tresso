import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import App from '../App.vue'
import { useMailStore } from '../stores/mail'
import { useAuthStore } from '../stores/auth'
import { useComposeStore } from '../stores/compose'
import AppShell from '../views/AppShell.vue'
import SignInView from '../views/SignInView.vue'
import { describeSync, SyncStatusMachine, type PullProgress, type SyncFacts } from '@tresso/core'

/** An open, synced copy, live. */
const openFacts: SyncFacts = { copy: 'open', confirmed: true, afterUpdate: false, pull: null, origin: null, error: null, stream: 'live', wasLive: true, online: true, lastSyncedAt: null, now: Date.now() }

/** The status machine's word that a pull failed (and, with `pull`, that its retry runs), as the mail store sets it. */
function failed(mail: ReturnType<typeof useMailStore>, error: string, pull: PullProgress | null = null): void {
  mail.syncStatus = describeSync({ ...openFacts, error, pull, origin: pull === null ? null : pull.from })
}

/** The browser's local storage, kept in memory (the test environment's own may be missing). */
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

/** Signs the tab in; its start ends at once: the server says who is signed in, and no mail copy opens (a test sets its status). */
function signIn(): void {
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/v1/me')) {
        return Response.json({ id: 'user-1', email: 'ada@example.com', displayName: 'Ada', createdAt: '2026-01-01T00:00:00+00:00' })
      }
      if (url.endsWith('/api/v1/billing')) {
        return Response.json({ enabled: false, entitled: true, plans: [], organizations: [] })
      }
      return new Response(null, { status: 204 })
    }),
  )
  vi.spyOn(useMailStore(), 'start').mockResolvedValue()
  useAuthStore().tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }
}

/** A router whose one page shows the sign-in screen while signed out, as the app shell does, and an empty page else. */
async function pageRouter() {
  const page = defineComponent({ components: { SignInView }, setup: () => ({ auth: useAuthStore() }), template: '<div v-if="auth.isAuthenticated" /><SignInView v-else />' })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'unified', component: page }] })
  await router.push('/')
  await router.isReady()
  return router
}

describe('App', () => {
  beforeEach(() => {
    sessionStorage.clear()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('does not start the mail copy for a user whose /me answer arrives after the sign-out', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'unified', component: { template: '<div />' } }] })
    await router.push('/')
    await router.isReady()
    let answerMe!: (response: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input).endsWith('/api/v1/me')
          ? new Promise<Response>((resolve) => (answerMe = resolve))
          : Promise.resolve(Response.json({ enabled: false, entitled: true, plans: [], organizations: [] })),
      ),
    )
    vi.stubGlobal('location', { ...window.location, assign: vi.fn<(url: string) => void>() })
    const auth = useAuthStore()
    auth.tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }
    const mail = useMailStore()
    const start = vi.spyOn(mail, 'start').mockResolvedValue()
    const wrapper = mount(App, { global: { plugins: [router] } })
    await vi.waitFor(() => expect(answerMe).toBeDefined())

    await auth.signOut()
    answerMe(Response.json({ id: 'user-1', email: 'anna@example.com' }))
    await flushPromises()

    expect(auth.me).toBeNull()
    expect(start).not.toHaveBeenCalled()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('tells a signed-in user when the sign-in could not be kept on this device', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'unified', component: { template: '<div />' } }] })
    await router.push('/')
    await router.isReady()
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const auth = useAuthStore()
    auth.tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }
    mount(App, { global: { plugins: [router] } })

    const text = 'The sign-in could not be kept on this device, so you will have to sign in again next time: denied'
    auth.storageError = text
    auth.storageFailures++
    await flushPromises()
    // The same failure again (the next refresh): said again, though the text did not change.
    auth.storageFailures++
    await flushPromises()

    expect(useComposeStore().notices.filter((notice) => notice.text === text)).toHaveLength(2)
  })

  it('offers sign in when signed out', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: AppShell, children: [{ path: '', name: 'unified', component: { template: '<div />' } }] }] })
    await router.push('/')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('Sign in')
  })

  it('says to reload, with a button that does, once another tab moved to a newer Tresso', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: AppShell, children: [{ path: '', name: 'unified', component: { template: '<div />' } }] }] })
    await router.push('/')
    await router.isReady()
    const reload = vi.fn<() => void>()
    vi.stubGlobal('location', { ...window.location, reload })

    const wrapper = mount(App, { global: { plugins: [router] } })
    useMailStore().updatedElsewhere = 'Tresso was updated in another tab. Reload this tab to keep using it.'
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('Tresso was updated in another tab.')
    await wrapper.get('[role="alert"] button').trigger('click')
    expect(reload).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('offers to try again when sync stopped', async () => {
    const router = await pageRouter()
    signIn()

    const wrapper = mount(App, { global: { plugins: [router] } })
    const mail = useMailStore()
    const syncNow = vi.spyOn(mail, 'syncNow').mockResolvedValue()
    // A copy that syncs, whose pull failed.
    mail.synced = true
    failed(mail, 'The server could not be reached')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('Sync stopped: The server could not be reached')
    // Along the bottom edge while no draft is open; it lies below the compose window and the notices either way.
    expect(wrapper.get('[role="alert"]').classes()).not.toContain('with-draft')
    await wrapper.get('[role="alert"] button').trigger('click')
    expect(syncNow).toHaveBeenCalled()
  })

  it('hides a sync error on request, and shows a different one again', async () => {
    const router = await pageRouter()
    signIn()

    const wrapper = mount(App, { global: { plugins: [router] } })
    const mail = useMailStore()
    failed(mail, 'The server could not be reached')
    await flushPromises()

    await wrapper.get('[role="alert"] button[aria-label="Hide this message"]').trigger('click')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    failed(mail, 'Signing in to kim@company.example failed')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Signing in to kim@company.example failed')
  })

  it('keeps a dismissed sync error hidden while retries store nothing, clears it once one stores a page, and shows a new failure', async () => {
    const router = await pageRouter()
    signIn()

    const wrapper = mount(App, { global: { plugins: [router] } })
    const mail = useMailStore()
    // The status machine as the mail store drives it: a first sync whose first try failed.
    const status = new SyncStatusMachine({ onChange: (next) => (mail.syncStatus = next) })
    status.opening()
    status.opened({ confirmed: true, afterUpdate: false, lastSyncedAt: null })
    status.failed('Bad gateway')
    await flushPromises()
    await wrapper.get('[role="alert"] button[aria-label="Hide this message"]').trigger('click')

    // Retries that fail before storing a page: the failure stands, and so does the dismissal.
    for (let attempt = 0; attempt < 2; attempt++) {
      status.progress({ from: 0, cursor: 0, latest: null, items: 0, pages: 0, hasMore: null })
      status.failed('Bad gateway')
      status.progress(null)
      await flushPromises()
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    }

    // A retry that stores a page reaches the server: the banner goes while the percentage climbs.
    status.progress({ from: 0, cursor: 400, latest: 2000, items: 400, pages: 1, hasMore: true })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(mail.syncStatus).toMatchObject({ text: 'Getting your mail, 20%', problem: null })

    // It fails again later: news, so it shows again.
    status.failed('Bad gateway')
    status.progress(null)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Sync stopped: Bad gateway')
    status.dispose()
  })

  it('shows a hidden sync error again on a later outage, once a pull worked in between', async () => {
    const router = await pageRouter()
    signIn()

    const wrapper = mount(App, { global: { plugins: [router] } })
    const mail = useMailStore()
    failed(mail, 'Failed to fetch')
    await flushPromises()
    await wrapper.get('[role="alert"] button[aria-label="Hide this message"]').trigger('click')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    // A retry on its way changes nothing (the failure stands meanwhile); a pull that worked does.
    failed(mail, 'Failed to fetch', { from: 10, cursor: 10, latest: null, items: 0, pages: 0, hasMore: null })
    await flushPromises()
    failed(mail, 'Failed to fetch')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    mail.syncStatus = describeSync({ ...openFacts, lastSyncedAt: Date.now() })
    await flushPromises()
    failed(mail, 'Failed to fetch')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Sync stopped: Failed to fetch')
  })

  it('says a sync error only while signed in: none over the sign-in screen once the sign-in expired during a pull', async () => {
    const router = await pageRouter()
    signIn()
    const wrapper = mount(App, { global: { plugins: [router] } })
    const auth = useAuthStore()
    const mail = useMailStore()
    await flushPromises()
    failed(mail, 'The server could not be reached')
    await flushPromises()
    expect(wrapper.get('.problem[role="alert"]').text()).toContain('Sync stopped: The server could not be reached')

    // The sign-in expired and cannot be renewed (no refresh token is kept): a pull's next request ends the session and
    // fails. The sign-in goes at once; the mail copy stops only once the draft on screen is kept (here when the test says
    // so), and until then the pull's failure stands in its status.
    let kept!: () => void
    const letGo = vi.fn<() => void>()
    mail.beforeKeptCopyCloses(() => new Promise<void>((resolve) => (kept = resolve)), letGo)
    const expired = { accessToken: 'access-1', refreshToken: null, expiresAt: Date.now() - 1, userId: 'user-1' }
    localStorage.setItem('auth.tokens', JSON.stringify(expired))
    auth.tokens = expired
    const refused = await auth.api('/api/v1/sync/changes?since=0&limit=500').then(
      () => null,
      (error: unknown) => error,
    )
    failed(mail, (refused as Error).message)
    await flushPromises()

    expect(auth.isAuthenticated).toBe(false)
    expect(mail.syncStatus.problem).toBe('Sync stopped: Your session has expired. Sign in again.')
    expect(wrapper.text()).toContain('Your sign-in ended. Sign in again; your mail on this device is kept.')
    expect(wrapper.text()).not.toContain('Sync stopped')
    expect(wrapper.find('.problem').exists()).toBe(false)

    // The copy stops after all, and nothing shows either.
    kept()
    await vi.waitFor(() => expect(letGo).toHaveBeenCalled())
    expect(wrapper.find('.problem').exists()).toBe(false)
  })

  it('lets no shortcut act behind the payment screen', async () => {
    // A page of its own: the signed-in shell links to routes this test has no need for.
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'unified', component: { template: '<div />' } }] })
    await router.push('/')
    await router.isReady()
    // A signed-in user whose server says 402 to everything but billing.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).endsWith('/api/v1/billing')
          ? new Response(JSON.stringify({ enabled: true, entitled: false, plans: ['monthly'], organizations: [] }), { status: 200 })
          : new Response(JSON.stringify({ title: 'Payment Required', status: 402 }), { status: 402 }),
      ),
    )
    const { useAuthStore } = await import('../stores/auth')
    const auth = useAuthStore()
    auth.tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }
    const wrapper = mount(App, { global: { plugins: [router] }, attachTo: document.body })
    await vi.waitFor(() => expect(document.querySelector('[data-payment-screen] h1')).not.toBeNull())
    const behind = vi.fn<(event: KeyboardEvent) => void>()
    window.addEventListener('keydown', behind)

    expect(auth.paymentRequired).toBe(true)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))
    // Also a key sent to the screen itself, which has the focus: the calendar's shortcuts listen on the window too.
    document.querySelector('[data-payment-screen] h1')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))
    expect(behind).not.toHaveBeenCalled()

    auth.paymentRequired = false
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))
    expect(behind).toHaveBeenCalledOnce()
    window.removeEventListener('keydown', behind)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })
  it('writes no new message on "C" while a modal dialog is open', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'unified', component: { template: '<div />' } }] })
    await router.push('/')
    await router.isReady()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ title: 'Unavailable' }), { status: 503 })))
    const { useAuthStore } = await import('../stores/auth')
    useAuthStore().tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }
    const { useComposeStore } = await import('../stores/compose')
    const openNew = vi.spyOn(useComposeStore(), 'openNew').mockImplementation(() => undefined)
    mount(App, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
    const dialog = document.createElement('dialog')
    const button = document.createElement('button')
    dialog.append(button)
    document.body.append(dialog)
    dialog.setAttribute('open', '')

    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))
    expect(openNew).not.toHaveBeenCalled()
    dialog.remove()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', repeat: true, bubbles: true }))
    expect(openNew).not.toHaveBeenCalled()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))
    expect(openNew).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })

  describe('a start that fails', () => {
    const me = { id: 'user-1', email: 'ada@example.com', displayName: 'Ada', createdAt: '2026-01-01T00:00:00+00:00' }

    /** A signed-in tab whose server answers /me with what `answers` says, one per call, and 200 to the rest. */
    async function signedIn(answers: (() => Response)[], knownUserId?: string) {
      const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'unified', component: { template: '<div />' } }] })
      await router.push('/')
      await router.isReady()
      const fetchMe = vi.fn<() => Response>()
      answers.forEach((answer) => fetchMe.mockImplementationOnce(answer))
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (String(url).endsWith('/api/v1/me')) {
            return fetchMe()
          }
          if (String(url).endsWith('/api/v1/billing')) {
            return new Response(JSON.stringify({ enabled: false, entitled: true, plans: [], organizations: [] }))
          }
          return new Response(null, { status: 204 })
        }),
      )
      const { useAuthStore } = await import('../stores/auth')
      const auth = useAuthStore()
      auth.tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000, ...(knownUserId === undefined ? {} : { userId: knownUserId }) }
      const mail = useMailStore()
      const start = vi.spyOn(mail, 'start').mockResolvedValue()
      return { router, start, fetchMe, auth }
    }

    const offline = () => {
      throw new TypeError('Failed to fetch')
    }
    const answered = () => new Response(JSON.stringify(me))

    it('says so with a Retry button, and starts once the device is back online', async () => {
      const { router, start } = await signedIn([offline, answered])
      const wrapper = mount(App, { global: { plugins: [router] } })
      await flushPromises()

      expect(start).not.toHaveBeenCalled()
      expect(wrapper.get('[role="alert"]').text()).toContain('Failed to fetch')
      expect(wrapper.get('[role="alert"] button').text()).toBe('Retry')

      window.dispatchEvent(new Event('online'))
      await flushPromises()

      expect(start).toHaveBeenCalledWith('user-1', { confirmed: true })
      expect(wrapper.text()).not.toContain('could not start')
      vi.unstubAllGlobals()
    })

    it('starts again when the user presses Retry', async () => {
      const { router, start } = await signedIn([() => new Response(JSON.stringify({ title: 'Bad Gateway' }), { status: 502 }), answered])
      const wrapper = mount(App, { global: { plugins: [router] } })
      await flushPromises()

      await wrapper.get('[role="alert"] button').trigger('click')
      await flushPromises()

      expect(start).toHaveBeenCalledWith('user-1', { confirmed: true })
      expect(wrapper.text()).not.toContain('could not start')
      vi.unstubAllGlobals()
    })

    it('tries again by itself after a wait', async () => {
      vi.useFakeTimers()
      const { router, start } = await signedIn([offline, offline, answered])
      const wrapper = mount(App, { global: { plugins: [router] } })
      await flushPromises()

      await vi.advanceTimersByTimeAsync(5_000)
      expect(start).not.toHaveBeenCalled()
      // The second wait is longer than the first.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(start).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_000)

      expect(start).toHaveBeenCalledWith('user-1', { confirmed: true })
      expect(wrapper.text()).not.toContain('could not start')
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })

    it('opens the copy of the user last confirmed for the tokens before the server answers, only to read it', async () => {
      const { router, start } = await signedIn([offline], 'user-1')
      mount(App, { global: { plugins: [router] } })
      await flushPromises()

      expect(start).toHaveBeenCalledExactlyOnceWith('user-1', { confirmed: false })
      vi.unstubAllGlobals()
    })

    it('says the mail on screen is kept on this device while it cannot reach the server', async () => {
      const { router } = await signedIn([offline], 'user-1')
      const wrapper = mount(App, { global: { plugins: [router] } })
      useMailStore().ready = true
      await flushPromises()

      expect(wrapper.text()).toContain('Showing mail kept on this device. Tresso is still connecting.')
      expect(wrapper.text()).not.toContain('could not start')
      expect(wrapper.findAll('button').some((button) => button.text() === 'Try again')).toBe(true)
      vi.unstubAllGlobals()
    })

    it('starts again from the sync error when the copy could not be opened again', async () => {
      const { router, start } = await signedIn([answered, answered])
      const wrapper = mount(App, { global: { plugins: [router] } })
      await flushPromises()
      expect(start).toHaveBeenCalledOnce()
      const mail = useMailStore()
      mail.syncStatus = describeSync({ ...openFacts, copy: 'closed', error: 'The mail on this device was removed elsewhere and could not be opened again: refused' })
      await flushPromises()

      await wrapper.findAll('button').find((button) => button.text() === 'Try again')!.trigger('click')
      await flushPromises()

      // The user is known now: the copy opens to be read, then the start confirms it.
      expect(start.mock.calls.slice(1)).toEqual([
        ['user-1', { confirmed: false }],
        ['user-1', { confirmed: true }],
      ])
      vi.unstubAllGlobals()
    })

    it('opens no copy before the server answers when no user was confirmed for the tokens', async () => {
      const { router, start } = await signedIn([offline])
      mount(App, { global: { plugins: [router] } })
      await flushPromises()

      expect(start).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })

    it('keeps the confirmed user with the tokens', async () => {
      const { router, auth } = await signedIn([answered])
      mount(App, { global: { plugins: [router] } })
      await flushPromises()

      expect(auth.knownUserId).toBe('user-1')
      expect(auth.tokens).toMatchObject({ accessToken: 'access-1', userId: 'user-1' })
      vi.unstubAllGlobals()
    })

    it('lets go of the draft on screen before it opens the copy of another user than the one kept', async () => {
      const { router, start } = await signedIn([answered], 'user-0')
      const { useComposeStore } = await import('../stores/compose')
      const reset = vi.spyOn(useComposeStore(), 'reset')
      const { useHandOversStore } = await import('../stores/handOvers')
      const handOversReset = vi.spyOn(useHandOversStore(), 'reset')
      const { useBulkStore } = await import('../stores/bulk')
      const bulkReset = vi.spyOn(useBulkStore(), 'reset')
      mount(App, { global: { plugins: [router] } })
      await flushPromises()

      expect(start.mock.calls).toEqual([
        ['user-0', { confirmed: false }],
        ['user-1', { confirmed: true }],
      ])
      expect(reset).toHaveBeenCalledOnce()
      expect(reset.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[1]!)
      expect(handOversReset).toHaveBeenCalledOnce()
      expect(bulkReset).toHaveBeenCalledOnce()
      expect(bulkReset.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[1]!)
      vi.unstubAllGlobals()
    })

    it('stops trying once signed out', async () => {
      vi.useFakeTimers()
      const { router, start, auth, fetchMe } = await signedIn([offline, answered], 'user-1')
      mount(App, { global: { plugins: [router] } })
      await flushPromises()

      auth.tokens = null
      await flushPromises()
      await vi.advanceTimersByTimeAsync(600_000)

      expect(fetchMe).toHaveBeenCalledOnce()
      expect(start).toHaveBeenCalledOnce()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })
  })
})
