import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { START_LOCATION, type Router } from 'vue-router'

/** What the app hands the desktop shell, and the shell's answers, as each test sets them. */
const shell = vi.hoisted(() => ({
  /**
   * Hands the keychain's answer to the test once the app asked for it, instead of answering after a moment on a real
   * timer: the test then sees the app wait for it.
   */
  keychainAsked: null as null | ((answer: (tokens: string | null) => void) => void),
  /** The handler the app gave for the links it receives. */
  links: null as null | ((url: string) => void),
  /** What the app reads when the shell asks about unsaved changes before it quits. */
  unsaved: null as null | (() => boolean),
  /** How answering the shell's question starts: it fails when the shell cannot be told that the page answers. */
  answering: (): Promise<() => void> => Promise.resolve(() => {}),
  /** The answers to connecting an account that came back while signed out. */
  signedOutReturns: [] as Record<string, unknown>[],
}))

// The desktop app with a sign-in in the keychain.
vi.mock(import('@/platform/desktop'), async (importOriginal) => ({
  ...(await importOriginal()),
  isDesktop: true,
  loadKeychainTokens: () => new Promise<string | null>((resolve) => shell.keychainAsked?.(resolve)),
  saveKeychainTokens: async () => {},
  clearKeychainTokens: async () => {},
  onDeepLinks: async (handle: (url: string) => void) => {
    shell.links = handle
  },
  answerUnsavedChangesQuestions: (unsaved: () => boolean) => {
    shell.unsaved = unsaved
    return shell.answering()
  },
}))
vi.mock(import('@/platform/notifier'), async (importOriginal) => ({ ...(await importOriginal()), startNotificationClicks: () => {} }))
vi.mock(import('@/platform/menu'), async (importOriginal) => ({ ...(await importOriginal()), startMenuBridge: async () => () => {} }))
vi.mock(import('@/components/connect/connectChannel'), async (importOriginal) => ({
  ...(await importOriginal()),
  reportSignedOutReturn: (query: Record<string, unknown>) => {
    shell.signedOutReturns.push(query)
    return false
  },
}))
// The app and its screens are not what this is about: only where navigations land. Left out, the test loads the app's
// start only, not every screen the router names (which took it past its time on a busy machine).
vi.mock('@/App.vue', () => ({ default: { render: () => null } }))
vi.mock('@/views/AppShell.vue', () => ({ default: { render: () => null } }))
vi.mock('@/views/MailView.vue', () => ({ default: { render: () => null } }))
vi.mock('@/views/SettingsLayout.vue', () => ({ default: { render: () => null } }))
vi.mock('@/views/SettingsBillingView.vue', () => ({ default: { render: () => null } }))
vi.mock('@/views/AddAccountView.vue', () => ({ default: { render: () => null } }))

const SIGNED_IN = JSON.stringify({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 })

/** The provider's reply to connecting an account, as the system hands it to the app. */
const REPLY = 'tresso://auth/callback?next=%2Fsettings%2Faccounts%2Fnew&provider=google&state=s1&code=c1'
const REPLY_PAGE = '/settings/accounts/new?provider=google&state=s1&code=c1'

/** Starts the app afresh on `path`, as a launch or a reload does, and returns its router once the first screen is set. */
async function start(path = '/settings/billing'): Promise<Router> {
  vi.resetModules()
  document.body.innerHTML = '<div id="app"></div>'
  window.history.replaceState(null, '', path)
  const asked = new Promise<(tokens: string | null) => void>((resolve) => {
    shell.keychainAsked = resolve
  })
  const { default: router } = await import('@/router')
  const starting = import('@/main')
  const answer = await asked
  // Asked, not answered yet: the router has not started the first navigation.
  expect(router.currentRoute.value).toBe(START_LOCATION)
  answer(SIGNED_IN)
  await starting
  await router.isReady()
  return router
}

/** As a settings page with unsaved changes on "Keep editing": the reply's navigation is refused while `held()`. */
function holdBackReplies(router: Router, held: () => boolean): void {
  router.beforeEach((to) => !(held() && to.name === 'settings-accounts-new'))
}

describe('starting the app', () => {
  beforeEach(() => {
    shell.links = null
    shell.unsaved = null
    shell.answering = () => Promise.resolve(() => {})
    shell.signedOutReturns = []
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // The first import of the app's start transforms its modules: on a busy machine that alone takes seconds.
  it('in the desktop app, reads the sign-in before the first navigation, so a reload stays on the signed-in screen', { timeout: 20_000 }, async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))

    const router = await start('/settings/billing')

    expect(router.currentRoute.value.name).toBe('settings-billing')
  })

  it('takes a reply the app receives to its page, and keeps one a page holds back for when the user leaves', { timeout: 20_000 }, async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const router = await start()
    let held = false
    holdBackReplies(router, () => held)

    held = true
    shell.links!(REPLY)
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('settings-billing')

    held = false
    await router.push({ name: 'unified' })
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)
  })

  it('forgets a reply it keeps when the session ends', { timeout: 20_000 }, async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const router = await start()
    let held = true
    holdBackReplies(router, () => held)
    shell.links!(REPLY)
    await flushPromises()

    // Signing out: the server is not reached, which the sign-out says in the console.
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { useAuthStore } = await import('@/stores/auth')
    await useAuthStore().signOut()
    held = false
    await router.push({ name: 'unified' })

    // A reply still kept would have been taken to its page now, which the signed-out app turns back from.
    expect(shell.signedOutReturns).toEqual([])
    expect(router.currentRoute.value.name).toBe('unified')
  })

  it('prints a reply whose navigation fails once, as the router prints every failed navigation', { timeout: 20_000 }, async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const router = await start()
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const broken = new Error('The page could not be loaded')
    router.beforeEach((to) => {
      if (to.name === 'settings-accounts-new') throw broken
      return true
    })

    shell.links!(REPLY)
    await flushPromises()

    expect(printed.mock.calls.filter((call) => call.includes(broken))).toHaveLength(1)
    expect(router.currentRoute.value.name).toBe('settings-billing')
  })

  it('answers the shell, before the app quits, with the settings pages\' own state', { timeout: 20_000 }, async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    await start()

    const { hasUnsavedChanges } = await import('@/components/useDiscardGuard')
    expect(shell.unsaved).toBe(hasUnsavedChanges)
  })

  it('says once that quitting will not ask when the shell cannot be told that the page answers', { timeout: 20_000 }, async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    shell.answering = () => Promise.reject(new Error('not allowed'))

    await start()
    await flushPromises()

    const said = printed.mock.calls.filter(([text]) => text === 'Quitting will not ask about unsaved changes')
    expect(said).toHaveLength(1)
    expect(said[0]![1]).toEqual(new Error('not allowed'))
  })
})
