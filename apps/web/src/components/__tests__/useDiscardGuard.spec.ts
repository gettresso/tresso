import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import DiscardQuestion from '../DiscardQuestion.vue'
import { useDiscardGuard, type DiscardGuard } from '../useDiscardGuard'

/** A settings page with a form, as the pages adopt the guard: the question shows under the form while asking. */
const dirty = ref(false)
const name = ref<string | null>('Work')
let guard: DiscardGuard

const Page = defineComponent({
  setup() {
    guard = useDiscardGuard({ dirty, name })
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
    name.value = 'Work'
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/page/:id', component: Page },
        { path: '/elsewhere', component: { render: () => h('p', 'Elsewhere') } },
        { path: '/other', component: { render: () => h('p', 'Other') } },
      ],
    })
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
})
