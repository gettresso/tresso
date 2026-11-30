import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref, watch } from 'vue'
import { createMemoryHistory, createRouter, RouterView, useRoute, useRouter, type Router } from 'vue-router'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'
import { desktopLinkRoute, openLinks, signInRoute, type LinkOpener } from '../signInLinks'

// The desktop app, where these links arrive.
vi.mock('@/platform/desktop', () => ({ isDesktop: true }))

const REDIRECT = 'tresso://auth/callback'

describe('signInRoute', () => {
  it('routes a sign-in result to the callback screen with its parameters', () => {
    expect(signInRoute(`${REDIRECT}?code=abc&state=xyz`, REDIRECT)).toEqual({ name: 'auth-callback', query: { code: 'abc', state: 'xyz' } })
  })

  it('keeps an error the authorization server sent back', () => {
    expect(signInRoute(`${REDIRECT}?error=access_denied&error_description=Denied%20by%20you&state=xyz`, REDIRECT)).toEqual({
      name: 'auth-callback',
      query: { error: 'access_denied', error_description: 'Denied by you', state: 'xyz' },
    })
  })

  it('routes the answer to connecting a mail account to the page it started on, without its next', () => {
    expect(signInRoute(`${REDIRECT}?next=%2Fsettings%2Faccounts%2Fnew&provider=google&state=xyz&code=abc`, REDIRECT)).toEqual({
      name: 'settings-accounts-new',
      query: { provider: 'google', state: 'xyz', code: 'abc' },
    })
    expect(signInRoute(`${REDIRECT}?next=%2Fsettings%2Faccounts&provider=microsoft&connectError=expired`, REDIRECT)).toEqual({
      name: 'settings-accounts',
      query: { provider: 'microsoft', connectError: 'expired' },
    })
  })

  it('routes the answer for an address of an import list to that list, by its id only', () => {
    const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
    expect(signInRoute(`${REDIRECT}?next=%2Fsettings%2Faccounts%2Fimport%2F${id.toUpperCase()}&provider=google&state=xyz&code=abc`, REDIRECT)).toEqual({
      name: 'settings-accounts-import',
      params: { importId: id },
      query: { provider: 'google', state: 'xyz', code: 'abc' },
    })
    expect(signInRoute(`${REDIRECT}?next=%2Fsettings%2Faccounts%2Fimport%2Fnot-an-id&provider=google&state=xyz`, REDIRECT)).toBeNull()
    expect(signInRoute(`${REDIRECT}?next=%2Fsettings%2Faccounts%2Fimport%2F${id}%2F..%2F..%2Faccess-tokens&provider=google`, REDIRECT)).toBeNull()
    expect(signInRoute(`${REDIRECT}?next=%2Fsettings%2Faccounts%2Fimport%2F${id}%3Fx%3D1&provider=google`, REDIRECT)).toBeNull()
  })

  it('ignores a next that is not a page connecting a mail account comes back to', () => {
    expect(signInRoute(`${REDIRECT}?next=%2Fsettings%2Faccess-tokens&provider=google&state=xyz&code=abc`, REDIRECT)).toBeNull()
    expect(signInRoute(`${REDIRECT}?next=https%3A%2F%2Fevil.example%2F&provider=google&state=xyz`, REDIRECT)).toBeNull()
    expect(signInRoute(`${REDIRECT}?next=toString&provider=google&state=xyz`, REDIRECT)).toBeNull()
  })

  it('ignores links that are not this app\'s redirect URI', () => {
    expect(signInRoute('tresso://compose?to=kim@example.com', REDIRECT)).toBeNull()
    expect(signInRoute('tresso://auth/callback-other?code=abc', REDIRECT)).toBeNull()
    expect(signInRoute('https://evil.example/auth/callback?code=abc', REDIRECT)).toBeNull()
  })
})

describe('desktopLinkRoute', () => {
  it('routes a sign-in answer to the callback screen while a sign-in is under way', () => {
    expect(desktopLinkRoute(`${REDIRECT}?code=abc&state=xyz`, REDIRECT, true)).toEqual({ name: 'auth-callback', query: { code: 'abc', state: 'xyz' } })
  })

  it('ignores a sign-in answer when no sign-in is under way, instead of showing a failed sign-in', () => {
    expect(desktopLinkRoute(`${REDIRECT}?code=abc&state=xyz`, REDIRECT, false)).toBeNull()
    expect(desktopLinkRoute(`${REDIRECT}?error=access_denied&state=xyz`, REDIRECT, false)).toBeNull()
  })

  it('still routes the answer to connecting a mail account, which keeps its own sign-in state', () => {
    expect(desktopLinkRoute(`${REDIRECT}?next=%2Fsettings%2Faccounts&provider=google&state=xyz&code=abc`, REDIRECT, false)).toEqual({
      name: 'settings-accounts',
      query: { provider: 'google', state: 'xyz', code: 'abc' },
    })
  })
})

describe('openLinks', () => {
  /** A settings page with a form, which asks before its unsaved changes go. */
  const dirty = ref(false)
  const Notifications = defineComponent({
    setup() {
      const guard = useDiscardGuard({ dirty, name: 'Notifications' })
      return () => [h('h2', 'Notifications'), guard.asking.value ? h(DiscardQuestion, { ...guard.question.value, onDiscard: guard.discard, onKeep: guard.keep }) : null]
    },
  })
  /** The provider's reply to a connect the user started, as desktopLinkRoute reads it. */
  const REPLY = { name: 'settings-accounts-new', query: { provider: 'google', state: 's1', code: 'c1' } }
  const REPLY_PAGE = '/settings/accounts/new?provider=google&state=s1&code=c1'
  /** The reply to another sign-in the user started (another account). */
  const SECOND_REPLY = { name: 'settings-accounts-new', query: { provider: 'microsoft', state: 's2', code: 'c2' } }

  /**
   * The page a reply leads to. While `takes`, it takes each reply as the connect pages do: off the address first (they
   * keep no one-time code in the address bar or the history), then on with it; `taken` lists the codes in that order.
   */
  const takes = ref(false)
  let taken: string[] = []
  const AddAccount = defineComponent({
    setup() {
      const route = useRoute()
      const pageRouter = useRouter()
      watch(
        () => route.query.code,
        (code) => {
          if (!takes.value || typeof code !== 'string') return
          void pageRouter.replace({ query: {} })
          taken.push(code)
        },
        { immediate: true },
      )
      return () => h('p', 'Add account')
    },
  })

  let router: Router
  let links: LinkOpener
  let wrapper: VueWrapper | null = null
  let signedOut = false
  let broken = false

  beforeEach(async () => {
    dirty.value = false
    takes.value = false
    taken = []
    signedOut = false
    broken = false
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'unified', component: { render: () => h('p', 'Inbox') } },
        { path: '/settings/notifications', name: 'settings-notifications', component: Notifications },
        { path: '/settings/calendar', name: 'settings-calendar', component: { render: () => h('p', 'Calendar') } },
        { path: '/settings/accounts/new', name: 'settings-accounts-new', component: AddAccount },
      ],
    })
    // The app's own guard: a signed-out window cannot finish connecting an account.
    router.beforeEach((to) => (signedOut && to.name === 'settings-accounts-new' ? { name: 'unified' } : true))
    // A reply page whose code could not be loaded.
    router.beforeEach((to) => {
      if (broken && to.name === 'settings-accounts-new') throw new Error('The page could not be loaded')
      return true
    })
    links = openLinks(router)
    await router.push('/settings/notifications')
    wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  const question = () => wrapper!.find('[role="alertdialog"]')

  /** The reply arrives while the form holds changes, and the user keeps editing. */
  async function keepEditing(reply: typeof REPLY = REPLY): Promise<void> {
    dirty.value = true
    const opening = links.open(reply)
    await flushPromises()
    expect(question().text()).toContain('Discard your changes to Notifications?')
    await question().find('.button-quiet').trigger('click')
    await opening
    expect(router.currentRoute.value.fullPath).toBe('/settings/notifications')
  }

  it('goes to the page the link leads to at once while no page holds changes', async () => {
    await links.open(REPLY)
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)
  })

  it('asks first while a page holds changes, and goes there on "Discard changes"', async () => {
    dirty.value = true
    const opening = links.open(REPLY)
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/settings/notifications')
    await question().find('.button-danger').trigger('click')
    await opening
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)
  })

  it('keeps the reply on "Keep editing", and finishes it when the user leaves the page after saving', async () => {
    await keepEditing()

    // Saved: the page holds nothing any more, and the user goes elsewhere.
    dirty.value = false
    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)

    // Taken up once: the next leave is the user's own.
    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe('/settings/calendar')
  })

  it('finishes a kept reply when the user leaves by discarding their changes when asked', async () => {
    await keepEditing()

    const leaving = router.push('/settings/calendar')
    await flushPromises()
    await question().find('.button-danger').trigger('click')
    await leaving
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)
  })

  it('keeps the reply while the user keeps editing again, or changes only the query', async () => {
    await keepEditing()

    const leaving = router.push('/settings/calendar')
    await flushPromises()
    await question().find('.button-quiet').trigger('click')
    await leaving
    await router.push('/settings/notifications?tab=email')
    expect(router.currentRoute.value.fullPath).toBe('/settings/notifications?tab=email')

    dirty.value = false
    await router.push('/')
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)
  })

  it('finishes the reply when the user leaves for another page while the question is open', async () => {
    dirty.value = true
    const opening = links.open(REPLY)
    await flushPromises()
    const leaving = router.push('/settings/calendar')
    await flushPromises()
    await question().find('.button-danger').trigger('click')
    await Promise.all([opening, leaving])
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)
  })

  it('forgets a kept reply when the session it answers ended', async () => {
    await keepEditing()

    links.forget()
    dirty.value = false
    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe('/settings/calendar')
  })

  it('does not take a reply up again once another guard sent it elsewhere', async () => {
    signedOut = true
    await links.open(REPLY)
    expect(router.currentRoute.value.fullPath).toBe('/')

    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe('/settings/calendar')
  })

  it('takes every kept reply to its page once, oldest first, each once the page took the one before', async () => {
    takes.value = true
    await keepEditing(REPLY)
    // A second reply asks again, and the user keeps editing again.
    await keepEditing(SECOND_REPLY)

    dirty.value = false
    await router.push('/settings/calendar')
    await flushPromises()

    expect(taken).toEqual(['c1', 'c2'])
    expect(router.currentRoute.value.fullPath).toBe('/settings/accounts/new')
    // All taken: the next leave is the user's own.
    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe('/settings/calendar')
  })

  it('lets a reply that comes while the page has the one before wait until that page took it', async () => {
    await links.open(REPLY)
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)

    await links.open(SECOND_REPLY)
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)

    // The page takes the first reply off the address: the second follows.
    await router.replace({ query: {} })
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/settings/accounts/new?provider=microsoft&state=s2&code=c2')
  })

  it('takes the same reply once, also when the system hands it over twice', async () => {
    takes.value = true
    await keepEditing(REPLY)
    await links.open(REPLY)

    dirty.value = false
    await router.push('/settings/calendar')
    await flushPromises()

    expect(taken).toEqual(['c1'])
    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe('/settings/calendar')
  })

  it('leaves a reply alone that is on screen already, and does not bring it back later', async () => {
    await router.push(REPLY_PAGE)

    await links.open(REPLY)
    expect(router.currentRoute.value.fullPath).toBe(REPLY_PAGE)

    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe('/settings/calendar')
  })

  it('drops a reply whose page cannot be loaded, rather than trying it on every leave', async () => {
    broken = true
    await expect(links.open(REPLY)).rejects.toThrow('The page could not be loaded')
    expect(router.currentRoute.value.fullPath).toBe('/settings/notifications')

    await router.push('/settings/calendar')
    expect(router.currentRoute.value.fullPath).toBe('/settings/calendar')
  })
})
