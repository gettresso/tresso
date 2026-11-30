import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, ref } from 'vue'
import { RouterView } from 'vue-router'
import type { SyncedSmartInbox } from '@tresso/core'
import { useMailStore } from '@/stores/mail'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import { useDiscardGuard, type DiscardGuard } from '@/components/useDiscardGuard'
import SettingsSmartInboxEditView from '@/views/SettingsSmartInboxEditView.vue'
import router from '../index'

const FAILURE = 'Failed to fetch dynamically imported module'

/** A page with a form that holds changes, guarded as the settings pages are. */
const dirty = ref(true)
let guard: DiscardGuard
const GuardedPage = defineComponent({
  setup() {
    guard = useDiscardGuard({ dirty, name: 'Work' })
    return () => [h('h2', 'Settings'), guard.asking.value ? h(DiscardQuestion, { ...guard.question.value, onDiscard: () => guard.discard(), onKeep: () => guard.keep() }) : null]
  },
})

// Pages of these tests only, next to the app's own routes; none needs a sign-in.
router.addRoute({ path: '/test/plain', name: 'test-plain', component: { render: () => h('p', 'Plain') } })
router.addRoute({ path: '/test/guarded', name: 'test-guarded', component: GuardedPage })
router.addRoute({ path: '/test/smart/:smartInboxId', name: 'test-smart-inbox', component: SettingsSmartInboxEditView })
// A lazy page whose code cannot be loaded (offline, or removed by a deploy): its navigation throws.
router.addRoute({ path: '/test/broken', name: 'test-broken', component: () => Promise.reject(new Error(FAILURE)) })

function smartInbox(id: string, extra: Partial<SyncedSmartInbox> = {}): SyncedSmartInbox {
  return { id, builtin: null, name: id, instructions: '', includeSenders: [], excludeSenders: [], verdict: 'do', autoCreateTodo: false, position: 0, ...extra }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('a failed navigation', () => {
  let printed: MockInstance<typeof console.error>
  let wrapper: VueWrapper | null = null

  beforeEach(async () => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    dirty.value = true
    const mail = useMailStore()
    mail.ready = true
    mail.smartInboxes = [smartInbox('invoices', { name: 'Invoices' })]
    vi.spyOn(mail, 'syncNow').mockResolvedValue()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ times: ['08:00'], timeZone: 'Europe/Amsterdam', configured: true, nextBatchAt: '2026-10-20T10:00:00Z' }))),
    )
    await router.push('/test/plain')
    printed = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  /** How often the console got the failure of the navigation. */
  function prints(): number {
    return printed.mock.calls.filter(([error]) => error instanceof Error && error.message === FAILURE).length
  }

  async function open(path: string): Promise<VueWrapper> {
    await router.push(path)
    wrapper = mount(defineComponent({ render: () => h(RouterView) }), { global: { plugins: [router] }, attachTo: document.body })
    await settle()
    return wrapper
  }

  async function failAway(): Promise<unknown> {
    const result = await router.push('/test/broken').catch((error: unknown) => error)
    await settle()
    return result
  }

  it('is printed once from a page that listens for nothing', async () => {
    await open('/test/plain')

    expect(await failAway()).toBeInstanceOf(Error)

    expect(prints()).toBe(1)
    expect(router.currentRoute.value.name).toBe('test-plain')
  })

  it('is printed once from the smart inbox page, which listens for navigation errors itself', async () => {
    const page = await open('/test/smart/invoices')
    expect(page.find('#smart-inbox-name').exists()).toBe(true)

    expect(await failAway()).toBeInstanceOf(Error)

    expect(prints()).toBe(1)
  })

  it('is printed once while the discard guard listens for the end of a navigation the user discarded for', async () => {
    const page = await open('/test/guarded')

    const leaving = failAway()
    await settle()
    expect(guard.asking.value).toBe(true)
    await page.get('[role="alertdialog"] .button-danger').trigger('click')
    expect(await leaving).toBeInstanceOf(Error)

    expect(prints()).toBe(1)
    expect(router.currentRoute.value.name).toBe('test-guarded')
  })

  it('is printed once when the smart inbox page and the discard guard both listen', async () => {
    const page = await open('/test/smart/invoices')
    await page.get('#smart-inbox-name').setValue('Bills')
    await settle()

    const leaving = failAway()
    await settle()
    const question = page.findAllComponents(DiscardQuestion)[0]!
    expect(question.exists()).toBe(true)
    await question.get('.button-danger').trigger('click')
    expect(await leaving).toBeInstanceOf(Error)

    expect(prints()).toBe(1)
    expect(router.currentRoute.value.name).toBe('test-smart-inbox')
  })
})
