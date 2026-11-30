import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import type { BillingStatus } from '@tresso/core'

const desktop = vi.hoisted(() => ({ isDesktop: false, opened: [] as string[] }))

vi.mock('@/platform/desktop', () => ({
  get isDesktop() {
    return desktop.isDesktop
  },
  openInBrowser: async (url: string) => {
    desktop.opened.push(url)
  },
}))

vi.mock('@/platform/webPush', () => ({ disableWebPush: async () => undefined }))

const { useAuthStore } = await import('@/stores/auth')
const { useBillingStore } = await import('@/stores/billing')
const { useDiscardGuard } = await import('@/components/useDiscardGuard')

/** A settings page behind the payment screen that holds unsaved changes, so the browser would ask before leaving. */
async function pageWithUnsavedChanges(): Promise<VueWrapper> {
  const Page = defineComponent({
    setup() {
      useDiscardGuard({ dirty: true })
      return () => h('p', 'Settings')
    },
  })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: Page }] })
  await router.push('/')
  return mount({ render: () => h(RouterView) }, { global: { plugins: [router] } })
}

/** Whether the browser would ask before the page goes, right now. */
function unloadAsks(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

const BLOCKED: BillingStatus = {
  enabled: true,
  entitled: false,
  plans: ['monthly'],
  organizations: [
    { id: 'org-1', name: 'Kim', personal: true, status: 'trial', entitled: false, trialEndsAt: '2026-10-01T00:00:00Z', currentPeriodEnd: null, seats: 1, canManage: true },
  ],
}

describe('billing store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    desktop.isDesktop = false
    desktop.opened = []
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('reloads the app once the server gives a blocked user access again', async () => {
    const auth = useAuthStore()
    auth.paymentRequired = true
    const reload = vi.fn<() => void>()
    vi.stubGlobal('location', { ...window.location, reload })
    vi.spyOn(auth, 'api').mockResolvedValueOnce(BLOCKED).mockResolvedValueOnce({ ...BLOCKED, entitled: true })
    const billing = useBillingStore()

    await billing.load()
    expect(reload).not.toHaveBeenCalled()

    await billing.load()
    expect(reload).toHaveBeenCalledOnce()
    expect(billing.status?.entitled).toBe(true)
  })

  it('reloads without the unload question of a page with unsaved changes behind the payment screen', async () => {
    const page = await pageWithUnsavedChanges()
    expect(unloadAsks()).toBe(true)
    const auth = useAuthStore()
    auth.paymentRequired = true
    const asked: boolean[] = []
    vi.stubGlobal('location', { ...window.location, reload: vi.fn<() => void>(() => void asked.push(unloadAsks())) })
    vi.spyOn(auth, 'api').mockResolvedValueOnce({ ...BLOCKED, entitled: true })

    await useBillingStore().load()

    expect(asked).toEqual([false])
    page.unmount()
  })

  it('leaves for Checkout from the payment screen without the unload question of a page with unsaved changes', async () => {
    const page = await pageWithUnsavedChanges()
    const auth = useAuthStore()
    auth.paymentRequired = true
    vi.spyOn(auth, 'send').mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    const asked: boolean[] = []
    vi.stubGlobal('location', { ...window.location, assign: vi.fn<(url: string) => void>(() => void asked.push(unloadAsks())) })

    await useBillingStore().open('org-1', { plan: 'monthly' })

    expect(asked).toEqual([false])
    page.unmount()
  })

  it('keeps the unload question when leaving for Stripe outside the payment screen', async () => {
    const page = await pageWithUnsavedChanges()
    const auth = useAuthStore()
    vi.spyOn(auth, 'send').mockResolvedValue({ url: 'https://billing.stripe.com/p/session_1' })
    const asked: boolean[] = []
    vi.stubGlobal('location', { ...window.location, assign: vi.fn<(url: string) => void>(() => void asked.push(unloadAsks())) })

    await useBillingStore().open('org-1', 'portal')

    expect(asked).toEqual([true])
    page.unmount()
  })

  it('turns its buttons on again when the page did not go after leaving for Stripe', async () => {
    vi.useFakeTimers()
    const auth = useAuthStore()
    vi.spyOn(auth, 'send').mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    vi.stubGlobal('location', { ...window.location, assign: vi.fn<(url: string) => void>() })
    const billing = useBillingStore()

    await billing.open('org-1', { plan: 'monthly' })
    expect(billing.opening).toBe(true)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(billing.opening).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(billing.opening).toBe(false)
  })

  it('keeps its buttons off once the page went, and turns them on when Back brings it back', async () => {
    vi.useFakeTimers()
    const auth = useAuthStore()
    vi.spyOn(auth, 'send').mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    vi.stubGlobal('location', { ...window.location, assign: vi.fn<(url: string) => void>() })
    const billing = useBillingStore()

    await billing.open('org-1', { plan: 'monthly' })
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(billing.opening).toBe(true)

    window.dispatchEvent(new Event('pageshow'))
    expect(billing.opening).toBe(false)
  })

  it('turns its buttons on again when leaving for Stripe failed at once', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'send').mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    vi.stubGlobal('location', {
      ...window.location,
      assign: vi.fn<(url: string) => void>(() => {
        throw new Error('The page could not be opened.')
      }),
    })
    const billing = useBillingStore()

    await billing.open('org-1', { plan: 'monthly' })

    expect(billing.opening).toBe(false)
    expect(billing.error).toContain('could not be opened')
  })

  it('takes a server without billing for one that does not bill', async () => {
    const auth = useAuthStore()
    const { ApiError } = await import('@/api/errors')
    vi.spyOn(auth, 'api').mockRejectedValue(new ApiError(404, 'Not Found'))
    const billing = useBillingStore()

    expect((await billing.load()).enabled).toBe(false)
    expect(billing.status?.enabled).toBe(false)
  })

  it('keeps no answer that arrives after a sign-out', async () => {
    const auth = useAuthStore()
    let answer: (status: BillingStatus) => void = () => undefined
    vi.spyOn(auth, 'api').mockReturnValue(new Promise((resolve) => (answer = resolve as (status: BillingStatus) => void)) as never)
    const billing = useBillingStore()
    const loading = billing.load()

    auth.generation++
    answer(BLOCKED)
    await loading

    expect(billing.status).toBeNull()
  })

  it('opens only an https page, and keeps its buttons off while the web page leaves', async () => {
    const auth = useAuthStore()
    const send = vi.spyOn(auth, 'send').mockResolvedValueOnce({ url: 'javascript:alert(1)' })
    const assign = vi.fn<(url: string) => void>()
    vi.stubGlobal('location', { ...window.location, assign })
    const billing = useBillingStore()

    await billing.open('org-1', { plan: 'monthly' })
    expect(assign).not.toHaveBeenCalled()
    expect(billing.error).toContain('not a secure web address')

    send.mockResolvedValueOnce({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    await billing.open('org-1', { plan: 'monthly' })
    expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_1')
    expect(billing.opening).toBe(true)
  })

  it('opens Checkout here on the web, and in the system browser on desktop', async () => {
    const auth = useAuthStore()
    const send = vi.spyOn(auth, 'send').mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1' })
    const assign = vi.fn<(url: string) => void>()
    vi.stubGlobal('location', { ...window.location, assign })
    const billing = useBillingStore()

    await billing.open('org-1', { plan: 'monthly' })
    expect(send).toHaveBeenCalledWith('POST', '/api/v1/billing/checkout', { organizationId: 'org-1', plan: 'monthly' })
    expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_1')

    desktop.isDesktop = true
    await billing.open('org-1', 'portal')
    expect(send).toHaveBeenLastCalledWith('POST', '/api/v1/billing/portal', { organizationId: 'org-1' })
    expect(desktop.opened).toEqual(['https://checkout.stripe.com/c/pay/cs_1'])
  })

  it('shows why a Stripe page could not be opened', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'send').mockRejectedValue(new Error('This organization already has a subscription; manage it in the billing portal.'))
    const billing = useBillingStore()

    await billing.open('org-1', { plan: 'monthly' })

    expect(billing.error).toContain('already has a subscription')
    expect(billing.opening).toBe(false)
  })
})

describe('auth store and 402', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('puts up the payment screen when the server answers 402, and takes it down on sign-out', async () => {
    const auth = useAuthStore()
    auth.tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ title: 'Payment Required', status: 402 }), { status: 402 })))

    await expect(auth.api('/api/v1/me')).rejects.toMatchObject({ status: 402 })
    expect(auth.paymentRequired).toBe(true)

    await auth.signOut()
    expect(auth.paymentRequired).toBe(false)
  })

  it('does not sign out a newer session for a 401 that answers the previous one', async () => {
    const auth = useAuthStore()
    auth.tokens = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }
    let answer: (response: Response) => void = () => undefined
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))))
    const request = auth.api('/api/v1/me')
    await Promise.resolve()

    auth.generation++
    answer(new Response('{}', { status: 401 }))

    // Dropped as an answer of the previous session, not taken for the server's refusal of this one.
    await expect(request).rejects.toMatchObject({ name: 'SessionEndedDuringRequestError' })
    expect(auth.tokens).not.toBeNull()
  })
})
