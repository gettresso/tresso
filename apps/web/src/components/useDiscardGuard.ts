import { computed, onScopeDispose, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { isNavigationFailure, NavigationFailureType, onBeforeRouteLeave, onBeforeRouteUpdate, useRouter, type RouteLocationNormalized } from 'vue-router'
import { isDesktop } from '@/platform/desktop'

/** What DiscardQuestion says: `v-bind="question"` passes it on as its props. */
export interface DiscardQuestionText {
  /** What is being edited, as the user knows it ("Discard your changes to <name>?"); null says "Discard your changes?". */
  name: string | null
  /** A whole title of the page's own instead ("Discard this new signature?"); null uses the one with the name. */
  title: string | null
}

export interface DiscardGuardOptions {
  /** Whether the form holds changes that are not saved, right now. */
  dirty: MaybeRefOrGetter<boolean>
  /** Whether a save of the form is on its way: a leave meanwhile waits for it instead of asking. */
  saving?: MaybeRefOrGetter<boolean>
  /** What is being edited, for the question's title. */
  name?: MaybeRefOrGetter<string | null | undefined>
  /** A whole title instead of "Discard your changes to <name>?". */
  title?: MaybeRefOrGetter<string | null | undefined>
}

export interface DiscardGuard {
  /** The question is open: show DiscardQuestion while this is true. */
  asking: Ref<boolean>
  question: ComputedRef<DiscardQuestionText>
  /**
   * Asks before the form's changes go: true at once when there are none, otherwise once the user answered (true for
   * "Discard changes", false for "Keep editing"). While a save is on its way it first waits for that save: true once
   * it saved the form, the question only when the form still holds changes. While the question is open or the save
   * is awaited, asking again gets the same answer.
   */
  confirmLeave: () => Promise<boolean>
  /** "Discard changes": whatever waited on the question goes ahead. */
  discard: () => void
  /** "Keep editing": whatever waited on the question stops, the form stays as it is. */
  keep: () => void
  /**
   * Runs a navigation the page makes itself after its changes are done with (saved, deleted, or the item is gone),
   * without the question. Only navigations that start while `navigate` runs pass, so nothing is let through later.
   */
  withoutAsking: <T>(navigate: () => Promise<T>) => Promise<T>
}

/** The browser's unload question of every page that holds changes now, so a forced leave can switch them all off. */
const unloadQuestions = new Set<(event: BeforeUnloadEvent) => void>()

/** For each guard whose page is there: whether its form holds unsaved changes, or a save of them is on its way. */
const holding = new Set<() => boolean>()

/**
 * Whether a page with a guard holds changes that are not saved, or is saving them, right now. The desktop app asks
 * before it quits, restarts for an update or reloads from its menu bar (main.ts, stores/updates.ts).
 */
export function hasUnsavedChanges(): boolean {
  for (const holds of holding) {
    if (holds()) return true
  }
  return false
}

function switchOffUnloadQuestions(): void {
  for (const question of unloadQuestions) window.removeEventListener('beforeunload', question)
  unloadQuestions.clear()
}

/**
 * Reloads the page without the browser's unload question of any form with unsaved changes. Only for a reload the app
 * forces because staying would leave the page in a wrong or unsafe state (another user signed in in another tab): the
 * user could otherwise stay, and a Save would then write the previous user's form into the new user's settings. A
 * reload the user asked for keeps the question and calls `window.location.reload()` itself.
 */
export function reloadWithoutAsking(): void {
  switchOffUnloadQuestions()
  window.location.reload()
}

/**
 * Leaves for another address without the browser's unload question, for the same kind of case as `reloadWithoutAsking`:
 * where staying could only keep a page the user cannot use (the payment screen covers the app and it ignores input).
 */
export function assignWithoutAsking(url: string): void {
  switchOffUnloadQuestions()
  window.location.assign(url)
}

/**
 * Unsaved edits are never thrown away silently. A settings page with a Save calls this once in its setup and shows
 * DiscardQuestion while `asking`: leaving the page (any in-app navigation, also to the same page for another item, and
 * Back) waits for the user's answer, and is cancelled on "Keep editing". Switching to another item inside the page asks
 * first with `if (await confirmLeave()) ...`. A change of only the query or the hash does not ask. When the form stops
 * holding changes while the question is open (the user pressed Save, which the question does not cover), the question
 * closes and whatever waited on it goes ahead.
 *
 * While a save is on its way (`saving`), a leave or a switch waits for it without a question, and a second one joins
 * the same wait; a question that was open when the save started closes and its leave waits too. Once the save ends it goes ahead when the form holds no changes any more, and asks only when it still
 * does (the save failed). A page that locks its form while saving can pass its own flag.
 *
 * After a save or delete the page leaves with `withoutAsking(() => router.push(...))`: the form may still count as
 * changed until it is filled again, and this does not depend on the page resetting it first.
 *
 * After "Discard changes" for a navigation, that navigation is not asked about again when a later guard sends it
 * elsewhere (such as the sign-in redirect); the pass ends with the navigation, also when it fails, is stopped, or was
 * replaced by one that already ended on this page.
 *
 * Notes for a page that adopts it:
 * - Call it in the routed page itself or a component inside it, never in a layout around several pages: the router
 *   asks a route's own components before it leaves.
 * - A page that owns child routes is asked on every change of child, since its path changes.
 * - When the edited item disappears (deleted on another device) while the page stays, call `keep()` so an open question
 *   closes and nothing goes ahead on it; when the page leaves for that reason, leave with `withoutAsking`.
 *
 * Closing the tab or reloading in a browser asks the browser's own question while the form holds changes or a save is
 * on its way, which an unload would cut off (a `beforeunload` handler, present only then, so the back-forward cache
 * keeps working otherwise). A reload or leave the app forces itself goes through `reloadWithoutAsking` or
 * `assignWithoutAsking`. The desktop app gets none of that: closing its window only hides it, and a web view's unload
 * question is not reliable. It asks in its own way instead: quitting it (macOS), its restart for an update and Reload
 * in its menu bar ask `hasUnsavedChanges` and then show the system's question (apps/desktop/src-tauri/src/quit.rs,
 * stores/updates.ts).
 */
export function useDiscardGuard(options: DiscardGuardOptions): DiscardGuard {
  const router = useRouter()
  const asking = ref(false)
  let pending: Promise<boolean> | null = null
  let answer: ((value: boolean) => void) | null = null
  let navigatingOnPurpose = 0
  /** The navigations that wait on the open question (none when it was asked only for a switch inside the page). */
  let waiting = new Set<RouteLocationNormalized>()
  /** Ends the pass after "Discard changes" for a navigation, once that navigation is over; null while none is on. */
  let endPass: (() => void) | null = null

  const question = computed<DiscardQuestionText>(() => ({
    name: toValue(options.name)?.trim() || null,
    title: toValue(options.title)?.trim() || null,
  }))

  /** The form holds changes, or a save of them is on its way: leaving would lose them, or cut the save off. */
  const holds = (): boolean => Boolean(toValue(options.dirty)) || Boolean(toValue(options.saving))
  holding.add(holds)

  /**
   * Lets the navigations the user discarded for, and the ones a later guard redirects them to, through until they are
   * over. Every navigation ends in afterEach or onError (a redirect starts a new one that does), so the pass ends with
   * the first navigation that ends, with one exception: one of `discardedFor` that the router cancelled for another
   * of them that is still going. Once none of them is left, the pass ends too, also when what replaced them had ended
   * on this page before the answer (a change of only the query, a switch to another item without asking).
   */
  function passUntilNavigationEnds(discardedFor: Set<RouteLocationNormalized>): void {
    if (endPass !== null) return
    const stopAfter = router.afterEach((to, _from, failure) => {
      if (isNavigationFailure(failure, NavigationFailureType.cancelled) && discardedFor.delete(to) && discardedFor.size > 0) return
      endPass?.()
    })
    const stopError = router.onError(() => endPass?.())
    endPass = () => {
      endPass = null
      stopAfter()
      stopError()
    }
  }

  function settle(value: boolean): void {
    const resolve = answer
    if (value && waiting.size > 0 && resolve !== null) passUntilNavigationEnds(waiting)
    answer = null
    pending = null
    waiting = new Set()
    asking.value = false
    resolve?.(value)
  }

  function confirmLeave(): Promise<boolean> {
    if (pending !== null) return pending
    const saving = Boolean(toValue(options.saving))
    if (!saving && !toValue(options.dirty)) return Promise.resolve(true)
    pending = new Promise<boolean>((resolve) => {
      answer = resolve
    })
    // While a save is on its way the leave waits for it silently; the question opens only if the save leaves changes.
    asking.value = !saving
    return pending
  }

  async function withoutAsking<T>(navigate: () => Promise<T>): Promise<T> {
    navigatingOnPurpose += 1
    try {
      return await navigate()
    } finally {
      navigatingOnPurpose -= 1
    }
  }

  // A navigation waits for the answer; a second one while the question is open gets the same answer, and the router
  // goes on with the latest of them only.
  function guard(to: RouteLocationNormalized): true | Promise<boolean> {
    if (navigatingOnPurpose > 0 || endPass !== null) return true
    const leaving = confirmLeave()
    if (pending !== null) waiting.add(to)
    return leaving
  }
  onBeforeRouteLeave((to) => guard(to))
  // The same page for another item (another id in the address) keeps this component: that is a leave too.
  onBeforeRouteUpdate((to, from) => (to.path === from.path ? true : guard(to)))

  function holdUnload(event: BeforeUnloadEvent): void {
    event.preventDefault()
    // Older browsers show their question only when this is set.
    event.returnValue = ''
  }

  function setUnloadQuestion(on: boolean): void {
    if (on && !isDesktop) {
      window.addEventListener('beforeunload', holdUnload)
      unloadQuestions.add(holdUnload)
    } else {
      window.removeEventListener('beforeunload', holdUnload)
      unloadQuestions.delete(holdUnload)
    }
  }

  watch(
    () => Boolean(toValue(options.dirty)),
    (dirty) => {
      if (!dirty && pending !== null) settle(true)
    },
    { immediate: true },
  )

  // A save started while the question was open (the user pressed Save instead of answering): the question closes and
  // the leave waits for the save like one made during it. The save a leave waited for ended: with the form saved it
  // goes ahead, with changes left (it failed) it asks.
  watch(
    () => Boolean(toValue(options.saving)),
    (saving) => {
      if (saving) {
        asking.value = false
        return
      }
      if (pending === null || asking.value) return
      if (toValue(options.dirty)) asking.value = true
      else settle(true)
    },
  )

  watch(holds, setUnloadQuestion, { immediate: true })

  // The page went away while asking (signed out): nothing waits on the question any more.
  onScopeDispose(() => {
    settle(false)
    endPass?.()
    setUnloadQuestion(false)
    holding.delete(holds)
  })

  return { asking, question, confirmLeave, discard: () => settle(true), keep: () => settle(false), withoutAsking }
}
