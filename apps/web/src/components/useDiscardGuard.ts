import { computed, onScopeDispose, ref, toValue, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'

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
   * "Discard changes", false for "Keep editing"). While the question is open, asking again gets the same answer.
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

/**
 * Unsaved edits are never thrown away silently. A settings page with a Save calls this once in its setup and shows
 * DiscardQuestion while `asking`: leaving the page (any in-app navigation, also to the same page for another item)
 * waits for the user's answer, and is cancelled on "Keep editing". Switching to another item inside the page asks
 * first with `if (await confirmLeave()) ...`.
 *
 * After a save or delete the page leaves with `withoutAsking(() => router.push(...))`: the form may still count as
 * changed until it is filled again, and this does not depend on the page resetting it first.
 *
 * Closing the tab or window is not asked about: no view of the app does that (no `beforeunload`), and the question
 * there would be the browser's own, not this one.
 */
export function useDiscardGuard(options: DiscardGuardOptions): DiscardGuard {
  const asking = ref(false)
  let pending: Promise<boolean> | null = null
  let answer: ((value: boolean) => void) | null = null
  let navigatingOnPurpose = 0

  const question = computed<DiscardQuestionText>(() => ({
    name: toValue(options.name)?.trim() || null,
    title: toValue(options.title)?.trim() || null,
  }))

  function settle(value: boolean): void {
    const resolve = answer
    answer = null
    pending = null
    asking.value = false
    resolve?.(value)
  }

  function confirmLeave(): Promise<boolean> {
    if (pending !== null) return pending
    if (!toValue(options.dirty)) return Promise.resolve(true)
    pending = new Promise<boolean>((resolve) => {
      answer = resolve
    })
    asking.value = true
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
  const guard = (): true | Promise<boolean> => (navigatingOnPurpose > 0 ? true : confirmLeave())
  onBeforeRouteLeave(guard)
  // The same page for another item (another id in the address) keeps this component: that is a leave too.
  onBeforeRouteUpdate((to, from) => (to.path === from.path ? true : guard()))

  // The page went away while asking (signed out): nothing waits on the question any more.
  onScopeDispose(() => settle(false))

  return { asking, question, confirmLeave, discard: () => settle(true), keep: () => settle(false), withoutAsking }
}
