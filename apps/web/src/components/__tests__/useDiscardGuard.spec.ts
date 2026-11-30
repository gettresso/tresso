import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import DiscardQuestion from '../DiscardQuestion.vue'
import { hasUnsavedChanges, reloadWithoutAsking, useDiscardGuard, type DiscardGuard } from '../useDiscardGuard'

const platform = vi.hoisted(() => ({ desktop: false }))
vi.mock('@/platform/desktop', () => ({
  get isDesktop() {
    return platform.desktop
  },
}))

/** A settings page with a form, as the pages adopt the guard: the question shows under the form while asking. */
const dirty = ref(false)
const name = ref<string | null>('Work')
const saving = ref(false)
let guard: DiscardGuard

const Page = defineComponent({
  setup() {
    guard = useDiscardGuard({ dirty, name, saving })
    return () => [
      h('h2', 'Settings'),
      h('button', { class: 'save', type: 'button' }, 'Save'),
      guard.asking.value ? h(DiscardQuestion, { ...guard.question.value, onDiscard: guard.discard, onKeep: guard.keep }) : null,
    ]
  },
})

describe('useDiscardGuard', () => {
  let router: Router
  let wrapper: VueWrapper | null = null

  beforeEach(async () => {
    dirty.value = false
    saving.value = false
    name.value = 'Work'
    platform.desktop = false
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/page/:id', component: Page },
        { path: '/elsewhere', component: { render: () => h('p', 'Elsewhere') } },
        { path: '/other', component: { render: () => h('p', 'Other') } },
        { path: '/guarded', component: { render: () => h('p', 'Guarded') } },
      ],
    })
    // A later guard of the app: the sign-in redirect, a page that refuses, one that breaks.
    router.beforeEach((to) => {
      if (to.path === '/guarded') return '/elsewhere'
      if (to.query.refuse !== undefined) return false
      if (to.query.break !== undefined) throw new Error('Broken guard')
      return true
    })
    await router.push('/other')
    await router.push('/settings/page/1')
    wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  const question = () => wrapper!.find('[role="alertdialog"]')

  it('lets the page go without a question when nothing changed', async () => {
    await expect(guard.confirmLeave()).resolves.toBe(true)
    expect(guard.asking.value).toBe(false)

    await router.push('/elsewhere')
    expect(router.currentRoute.value.path).toBe('/elsewhere')
  })

  it('asks when the form holds changes, and gives the answer: discard goes ahead', async () => {
    dirty.value = true
    const answer = guard.confirmLeave()
    await nextTick()
    expect(guard.asking.value).toBe(true)
    expect(question().text()).toContain('Discard your changes to Work?')

    await question().find('.button-danger').trigger('click')
    await expect(answer).resolves.toBe(true)
    await nextTick()
    expect(guard.asking.value).toBe(false)
    expect(question().exists()).toBe(false)
  })

  it('gives false for "Keep editing"', async () => {
    dirty.value = true
    const answer = guard.confirmLeave()
    await nextTick()
    await question().find('.button-quiet').trigger('click')
    await expect(answer).resolves.toBe(false)
    await nextTick()
    expect(question().exists()).toBe(false)
  })

  it('holds a navigation until the answer, and cancels it on "Keep editing"', async () => {
    dirty.value = true
    const leaving = router.push('/elsewhere')
    await flushPromises()
    expect(question().exists()).toBe(true)
    expect(router.currentRoute.value.path).toBe('/settings/page/1')

    await question().find('.button-quiet').trigger('click')
    await leaving
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
    expect(question().exists()).toBe(false)
  })

  it('goes on with the navigation on "Discard changes"', async () => {
    dirty.value = true
    const leaving = router.push('/elsewhere')
    await flushPromises()
    await question().find('.button-danger').trigger('click')
    await leaving
    expect(router.currentRoute.value.path).toBe('/elsewhere')
  })

  it('asks before the same page shows another item', async () => {
    dirty.value = true
    const switching = router.push('/settings/page/2')
    await flushPromises()
    expect(question().exists()).toBe(true)
    await question().find('.button-quiet').trigger('click')
    await switching
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
  })

  it('asks once for a second navigation while the question is open, and goes to the latest', async () => {
    dirty.value = true
    const first = router.push('/elsewhere')
    await flushPromises()
    const second = router.push('/other')
    await flushPromises()
    expect(wrapper!.findAll('[role="alertdialog"]')).toHaveLength(1)
    expect(guard.confirmLeave()).toBe(guard.confirmLeave())

    await question().find('.button-danger').trigger('click')
    await Promise.all([first, second])
    expect(router.currentRoute.value.path).toBe('/other')
  })

  it('lets a navigation the page makes after a save through without asking, and only that one', async () => {
    dirty.value = true
    await guard.withoutAsking(() => router.push('/settings/page/2'))
    expect(router.currentRoute.value.path).toBe('/settings/page/2')
    expect(question().exists()).toBe(false)

    const leaving = router.push('/elsewhere')
    await flushPromises()
    expect(question().exists()).toBe(true)
    await question().find('.button-quiet').trigger('click')
    await leaving
    expect(router.currentRoute.value.path).toBe('/settings/page/2')
  })

  it('says "Discard your changes?" without a name', async () => {
    dirty.value = true
    name.value = '  '
    void guard.confirmLeave()
    await nextTick()
    expect(guard.question.value).toEqual({ name: null, title: null })
    expect(question().find('strong').text()).toBe('Discard your changes?')
    guard.keep()
  })

  /** Makes the form dirty, starts a navigation away, and checks that it asks (and is still on the page). */
  async function leaveAsking(to: string): Promise<{ leaving: Promise<unknown> }> {
    dirty.value = true
    const leaving = router.push(to)
    await flushPromises()
    expect(question().exists()).toBe(true)
    // Wrapped: an async function would otherwise wait for the navigation itself.
    return { leaving }
  }

  it('does not ask again when a later guard sends the discarded navigation elsewhere', async () => {
    const { leaving } = await leaveAsking('/guarded')
    await question().find('.button-danger').trigger('click')
    await leaving
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/elsewhere')

    // The pass ended with that navigation: the next leave asks again.
    await router.push('/settings/page/1')
    await flushPromises()
    const { leaving: again } = await leaveAsking('/other')
    guard.keep()
    await again
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
  })

  it('ends the pass when a later guard stops the navigation', async () => {
    const { leaving } = await leaveAsking('/other?refuse')
    await question().find('.button-danger').trigger('click')
    await leaving
    expect(router.currentRoute.value.path).toBe('/settings/page/1')

    const { leaving: again } = await leaveAsking('/elsewhere')
    guard.keep()
    await again
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
  })

  it('ends the pass when a later guard fails', async () => {
    const { leaving } = await leaveAsking('/other?break')
    await question().find('.button-danger').trigger('click')
    await expect(leaving).rejects.toThrow('Broken guard')
    expect(router.currentRoute.value.path).toBe('/settings/page/1')

    const { leaving: again } = await leaveAsking('/elsewhere')
    guard.keep()
    await again
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
  })

  it('does not let a navigation pass after "Discard changes" for a switch inside the page', async () => {
    dirty.value = true
    const answer = guard.confirmLeave()
    await nextTick()
    await question().find('.button-danger').trigger('click')
    await expect(answer).resolves.toBe(true)

    const { leaving } = await leaveAsking('/elsewhere')
    guard.keep()
    await leaving
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
  })

  it('ends the pass when what replaced the discarded navigation ended on this page first (only the query changed)', async () => {
    const { leaving } = await leaveAsking('/elsewhere')
    await router.push('/settings/page/1?tab=more')
    expect(router.currentRoute.value.fullPath).toBe('/settings/page/1?tab=more')
    await question().find('.button-danger').trigger('click')
    await leaving
    await flushPromises()
    // The router dropped the navigation the user discarded for: still here, and the next leave asks.
    expect(router.currentRoute.value.fullPath).toBe('/settings/page/1?tab=more')

    const { leaving: again } = await leaveAsking('/other')
    guard.keep()
    await again
    expect(router.currentRoute.value.fullPath).toBe('/settings/page/1?tab=more')
  })

  it('ends the pass when a switch to another item without asking replaced the discarded navigation', async () => {
    const { leaving } = await leaveAsking('/elsewhere')
    await guard.withoutAsking(() => router.push('/settings/page/2'))
    expect(router.currentRoute.value.path).toBe('/settings/page/2')
    await question().find('.button-danger').trigger('click')
    await leaving
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings/page/2')

    const { leaving: again } = await leaveAsking('/other')
    guard.keep()
    await again
    expect(router.currentRoute.value.path).toBe('/settings/page/2')
  })

  it('closes the question and goes ahead once the form holds no changes any more (the user saved)', async () => {
    const { leaving } = await leaveAsking('/elsewhere')
    dirty.value = false
    await leaving
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/elsewhere')
    expect(guard.asking.value).toBe(false)
  })

  it('does not ask for a change of only the query or the hash', async () => {
    dirty.value = true
    await router.push('/settings/page/1?tab=more')
    expect(router.currentRoute.value.fullPath).toBe('/settings/page/1?tab=more')
    await router.push('/settings/page/1?tab=more#signature')
    expect(router.currentRoute.value.hash).toBe('#signature')
    expect(guard.asking.value).toBe(false)
  })

  it('answers "Keep editing" when the page goes away while asking', async () => {
    dirty.value = true
    const answer = guard.confirmLeave()
    wrapper!.unmount()
    wrapper = null
    await expect(answer).resolves.toBe(false)
  })

  it('asks again after a navigation without asking that failed', async () => {
    dirty.value = true
    await expect(
      guard.withoutAsking(() => {
        throw new Error('Thrown')
      }),
    ).rejects.toThrow('Thrown')
    await expect(guard.withoutAsking(() => Promise.reject(new Error('Rejected')))).rejects.toThrow('Rejected')

    const { leaving } = await leaveAsking('/elsewhere')
    guard.keep()
    await leaving
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
  })

  it('asks before Back, and stays on "Keep editing"', async () => {
    dirty.value = true
    router.back()
    await vi.waitFor(() => expect(question().exists()).toBe(true))
    await question().find('.button-quiet').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings/page/1')
  })

  it('goes Back on "Discard changes"', async () => {
    dirty.value = true
    router.back()
    await vi.waitFor(() => expect(question().exists()).toBe(true))
    await question().find('.button-danger').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/other'))
  })

  describe('while a save is on its way', () => {
    it('holds a leave without asking, and lets it go once the save stored the form', async () => {
      dirty.value = true
      saving.value = true
      const leaving = router.push('/elsewhere')
      await flushPromises()
      expect(question().exists()).toBe(false)
      expect(router.currentRoute.value.path).toBe('/settings/page/1')

      dirty.value = false
      saving.value = false
      await leaving
      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })

    it('asks once the save ended with the changes still there (it failed)', async () => {
      dirty.value = true
      saving.value = true
      const leaving = router.push('/elsewhere')
      await flushPromises()
      expect(question().exists()).toBe(false)

      saving.value = false
      await flushPromises()
      expect(question().exists()).toBe(true)
      await question().find('.button-quiet').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/settings/page/1')
    })

    it('holds a switch inside the page the same way', async () => {
      dirty.value = true
      saving.value = true
      const answer = guard.confirmLeave()
      await nextTick()
      expect(guard.asking.value).toBe(false)
      dirty.value = false
      saving.value = false
      await expect(answer).resolves.toBe(true)
    })

    it('lets a second navigation join the same wait, and goes to the latest', async () => {
      dirty.value = true
      saving.value = true
      const first = router.push('/elsewhere')
      await flushPromises()
      const second = router.push('/other')
      await flushPromises()
      expect(guard.confirmLeave()).toBe(guard.confirmLeave())
      expect(question().exists()).toBe(false)

      saving.value = false
      await flushPromises()
      expect(wrapper!.findAll('[role="alertdialog"]')).toHaveLength(1)
      await question().find('.button-danger').trigger('click')
      await Promise.all([first, second])
      expect(router.currentRoute.value.path).toBe('/other')
    })

    it('waits also when the form shows no changes while the save runs', async () => {
      saving.value = true
      const answer = guard.confirmLeave()
      let answered = false
      void answer.then(() => (answered = true))
      await flushPromises()
      expect(answered).toBe(false)
      saving.value = false
      await expect(answer).resolves.toBe(true)
      expect(guard.asking.value).toBe(false)
    })

    it('closes an open question when the user saves instead of answering, and goes ahead once it is saved', async () => {
      dirty.value = true
      const leaving = router.push('/elsewhere')
      await flushPromises()
      expect(question().exists()).toBe(true)

      saving.value = true
      await flushPromises()
      expect(question().exists()).toBe(false)
      expect(router.currentRoute.value.path).toBe('/settings/page/1')

      dirty.value = false
      saving.value = false
      await leaving
      expect(router.currentRoute.value.path).toBe('/elsewhere')
      expect(question().exists()).toBe(false)
    })

    it('asks again when the save started from an open question failed', async () => {
      dirty.value = true
      const leaving = router.push('/elsewhere')
      await flushPromises()
      saving.value = true
      await flushPromises()
      expect(question().exists()).toBe(false)

      saving.value = false
      await flushPromises()
      expect(question().exists()).toBe(true)
      await question().find('.button-danger').trigger('click')
      await leaving
      expect(router.currentRoute.value.path).toBe('/elsewhere')
    })

    it('answers "Keep editing" when the page goes away during the wait', async () => {
      dirty.value = true
      saving.value = true
      const answer = guard.confirmLeave()
      wrapper!.unmount()
      wrapper = null
      await expect(answer).resolves.toBe(false)
      saving.value = false
      await nextTick()
    })
  })

  describe('closing the tab in a browser', () => {
    function unload(): Event {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event
    }

    it('asks the browser to hold the page only while the form holds changes', async () => {
      expect(unload().defaultPrevented).toBe(false)
      dirty.value = true
      await nextTick()
      expect(unload().defaultPrevented).toBe(true)
      dirty.value = false
      await nextTick()
      expect(unload().defaultPrevented).toBe(false)
    })

    it('is not registered at all without changes, and goes with the page', async () => {
      wrapper!.unmount()
      const add = vi.spyOn(window, 'addEventListener')
      wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: document.body })
      await flushPromises()
      expect(add.mock.calls.filter(([type]) => type === 'beforeunload')).toEqual([])
      add.mockRestore()

      dirty.value = true
      await nextTick()
      wrapper.unmount()
      wrapper = null
      expect(unload().defaultPrevented).toBe(false)
    })

    it('asks the browser to hold the page while a save is on its way, which an unload would cut off', async () => {
      saving.value = true
      await nextTick()
      expect(unload().defaultPrevented).toBe(true)
      saving.value = false
      await nextTick()
      expect(unload().defaultPrevented).toBe(false)
    })

    it('reloads without the question when the app forces the reload', async () => {
      const reload = vi.fn<() => void>()
      vi.stubGlobal('location', { ...window.location, reload })
      try {
        dirty.value = true
        await nextTick()
        expect(unload().defaultPrevented).toBe(true)

        reloadWithoutAsking()

        expect(reload).toHaveBeenCalledOnce()
        expect(unload().defaultPrevented).toBe(false)
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('does nothing in the desktop app', async () => {
      platform.desktop = true
      wrapper!.unmount()
      wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: document.body })
      await flushPromises()
      dirty.value = true
      await nextTick()
      expect(unload().defaultPrevented).toBe(false)
    })
  })

  describe('what the desktop app asks before it quits or restarts', () => {
    it('says whether the page holds changes or saves them, at the moment it is asked', () => {
      expect(hasUnsavedChanges()).toBe(false)
      dirty.value = true
      expect(hasUnsavedChanges()).toBe(true)
      dirty.value = false
      saving.value = true
      expect(hasUnsavedChanges()).toBe(true)
      saving.value = false
      expect(hasUnsavedChanges()).toBe(false)
    })

    it('says so in the desktop app, which has no unload question', async () => {
      platform.desktop = true
      wrapper!.unmount()
      wrapper = mount({ render: () => h(RouterView) }, { global: { plugins: [router] }, attachTo: document.body })
      await flushPromises()
      dirty.value = true
      expect(hasUnsavedChanges()).toBe(true)
    })

    it('counts every form with a guard, and none once its page is gone', async () => {
      const first = ref(false)
      const second = ref(true)
      router.addRoute({
        path: '/settings/two',
        component: defineComponent({
          setup() {
            useDiscardGuard({ dirty: first })
            useDiscardGuard({ dirty: second, saving: ref(false) })
            return () => h('p', 'Two forms')
          },
        }),
      })
      await router.push('/settings/two')
      await flushPromises()
      expect(hasUnsavedChanges()).toBe(true)
      second.value = false
      expect(hasUnsavedChanges()).toBe(false)
      first.value = true
      expect(hasUnsavedChanges()).toBe(true)

      wrapper!.unmount()
      wrapper = null
      expect(hasUnsavedChanges()).toBe(false)
    })

    it('says nothing is unsaved once the page that held changes went away', () => {
      dirty.value = true
      wrapper!.unmount()
      wrapper = null
      expect(hasUnsavedChanges()).toBe(false)
    })
  })
})
