import { isNavigationFailure, NavigationFailureType, type RouteLocationNormalized, type RouteLocationRaw, type Router } from 'vue-router'

/**
 * The pages a provider sign-in (connecting Gmail or Microsoft 365) may come back to, by the `next` the API puts in the
 * link, besides the page of an import list ({@link IMPORT_PAGE}). Nothing else: a link is not trusted to pick a page.
 */
const CONNECT_PAGES = new Map([
  ['/settings/accounts/new', 'settings-accounts-new'],
  ['/settings/accounts', 'settings-accounts'],
])

/** The page of a mail account import list: /settings/accounts/import/<uuid>, nothing more. */
const IMPORT_PAGE = /^\/settings\/accounts\/import\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

/**
 * Where a link the desktop app was opened with leads. Both kinds of sign-in come back through this app's redirect URI:
 * signing in to Tresso goes to the callback screen with its parameters (code and state, or the error); connecting a
 * mail account at Google or Microsoft carries the page it started on in `next`, which gets the provider's answer to
 * finish there. Anything else is not ours and is ignored.
 */
export function signInRoute(link: string, redirectUri: string): RouteLocationRaw | null {
  const queryStart = link.indexOf('?')
  const base = queryStart === -1 ? link : link.slice(0, queryStart)
  if (base !== redirectUri) {
    return null
  }
  const { next, ...query } = Object.fromEntries(new URLSearchParams(queryStart === -1 ? '' : link.slice(queryStart + 1)))
  if (next === undefined) {
    return { name: 'auth-callback', query }
  }
  const page = CONNECT_PAGES.get(next)
  if (page !== undefined) {
    return { name: page, query }
  }
  // The page of a mail account import list, by its id only.
  const importList = IMPORT_PAGE.exec(next)
  return importList === null ? null : { name: 'settings-accounts-import', params: { importId: importList[1]!.toLowerCase() }, query }
}

/**
 * Where a link the desktop app receives leads, like {@link signInRoute}, except for an answer to signing in to Tresso
 * when no sign-in is under way in this window: one that was finished already, or a stray link from a web page. That
 * one is ignored instead of replacing the current screen with a failed sign-in.
 */
export function desktopLinkRoute(link: string, redirectUri: string, signInPending: boolean): RouteLocationRaw | null {
  const route = signInRoute(link, redirectUri)
  const signInAnswer = route !== null && typeof route === 'object' && 'name' in route && route.name === 'auth-callback'
  return signInAnswer && !signInPending ? null : route
}

/** Opens the pages the desktop app's links lead to: {@link openLinks}. */
export interface LinkOpener {
  /**
   * Goes to the page a link leads to, or keeps the link while a page with unsaved changes holds it back, or while the
   * page of a link that came before has not taken that one yet. Rejects when the navigation throws (the router prints
   * that itself).
   */
  open(route: RouteLocationRaw): Promise<void>
  /** Forgets the links that wait: the session whose answers they carry ended. */
  forget(): void
}

/** A link the app received: where it leads, and that address in full. */
interface Link {
  route: RouteLocationRaw
  fullPath: string
}

/**
 * Opens the pages the desktop app's links lead to. Such a link carries a one-time answer (the provider's reply to a
 * connect the user started, or to signing an account in again), so none is dropped. A page with unsaved changes asks
 * before it is left, as for any navigation (useDiscardGuard): "Discard changes" goes to the link's page. On "Keep
 * editing" the link waits, and the next time the user leaves that page (after saving, or discarding when it asks) it
 * leads to the link's page instead of where the user was going, which finishes what the user started. Changing only the
 * query or the hash is no leave.
 *
 * The link is not let past the question: the user did not choose to leave the form, so leaving it for them would throw
 * their edits away without a word. Kept, the answer costs nothing but the wait.
 *
 * Every link that waits is taken to its page once, in the order they came, not only the newest: each answers a sign-in
 * of its own, which may well still count (another account, an address of the import list, a connect the user did not
 * give up), and its page decides that (the connect dialog ignores the answer to a sign-in the user gave up). The next
 * one follows once the page took the one before off its address, which each of those pages does first; the same link
 * twice is taken once.
 */
export function openLinks(router: Router): LinkOpener {
  /** The links that wait for their page, oldest first. */
  const waiting: Link[] = []
  /** The link on its way to its page, with its navigation once that passed here (null until then). */
  let sending: { link: Link; navigation: RouteLocationNormalized | null } | null = null
  /** The address of the link whose page has it now, until the page took it off the address. */
  let shown: string | null = null

  const leadsTo = (to: RouteLocationNormalized, link: Link): boolean =>
    to.fullPath === link.fullPath || to.redirectedFrom?.fullPath === link.fullPath
  const isSending = (to: RouteLocationNormalized): boolean =>
    sending !== null && (sending.navigation === null ? leadsTo(to, sending.link) : sending.navigation === to)

  /** Takes the oldest waiting link to its page, unless one is on its way or its page has not taken it yet. */
  async function sendNext(): Promise<void> {
    const next = waiting[0]
    if (next === undefined || sending !== null || shown !== null) return
    const failure = await router.replace(next.route)
    // Already on that very address: its page has it.
    if (isNavigationFailure(failure, NavigationFailureType.duplicated) && waiting[0] === next) {
      waiting.shift()
      shown = next.fullPath
    }
  }

  router.beforeResolve((to, from) => {
    // A link sent instead of a leave, on its way.
    if (sending !== null && sending.navigation === null && leadsTo(to, sending.link)) {
      sending.navigation = to
      return true
    }
    // A waiting link's own navigation (also when another guard sent it elsewhere: signed out, to the sign-in).
    const own = waiting.findIndex((link) => leadsTo(to, link))
    if (own !== -1) {
      sending = { link: waiting.splice(own, 1)[0]!, navigation: to }
      return true
    }
    // Nothing waits, or the user is still on the page that held the links back.
    if (waiting.length === 0 || to.path === from.path) return true
    // The user leaves it: the oldest link's page instead. Once: should that fail too, the next leave is the user's own.
    const link = waiting.shift()!
    sending = { link, navigation: null }
    return link.route
  })

  router.afterEach((to, from, failure) => {
    if (sending !== null && isSending(to)) {
      const { link } = sending
      sending = null
      if (failure === undefined) {
        if (to.fullPath === link.fullPath) {
          shown = link.fullPath
        } else {
          // Another guard sent it elsewhere: nothing on a page to wait for.
          sendNext().catch(() => undefined)
        }
      } else if (isNavigationFailure(failure, NavigationFailureType.aborted) || isNavigationFailure(failure, NavigationFailureType.cancelled)) {
        // Held back again ("Keep editing") or overtaken by another navigation: it waits, first in line.
        waiting.unshift(link)
      }
      return
    }
    // The page took the link off its address (or the user moved on from it): the next one follows. A navigation that
    // throws here is printed by the router (router/index.ts).
    if (failure === undefined && shown !== null && from.fullPath === shown && to.fullPath !== shown) {
      shown = null
      sendNext().catch(() => undefined)
    }
  })

  // A link whose navigation threw (its page could not be loaded) is dropped rather than tried on every leave. The router
  // prints the failure (router/index.ts); this prints nothing.
  router.onError((_error, to) => {
    if (sending !== null && isSending(to)) sending = null
    const own = waiting.findIndex((link) => leadsTo(to, link))
    if (own !== -1) waiting.splice(own, 1)
  })

  return {
    async open(route) {
      const fullPath = router.resolve(route).fullPath
      // The same link twice (the system handed it over again) is taken once.
      if (shown === fullPath || sending?.link.fullPath === fullPath || waiting.some((link) => link.fullPath === fullPath)) return
      waiting.push({ route, fullPath })
      await sendNext()
    },
    forget() {
      waiting.length = 0
      sending = null
      shown = null
    },
  }
}
