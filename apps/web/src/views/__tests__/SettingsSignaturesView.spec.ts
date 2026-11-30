import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import type { Signature, SyncedMailAccount, SyncedSignature } from '@tresso/core'
import { useMailStore } from '@/stores/mail'
import SettingsSignaturesView from '../SettingsSignaturesView.vue'
import source from '../SettingsSignaturesView.vue?raw'

const UPDATED_AT = '2026-10-19T08:00:00+00:00'

function account(id: string, displayName: string, defaultSignatureId: string | null): SyncedMailAccount {
  return { id, emailAddress: `${id}@company.example`, displayName, provider: 'imap', status: 'active', statusDetail: null, lastSyncedAt: null, defaultSignatureId, calendarStatus: 'unknown' as const, calendarStatusDetail: null }
}

function signature(id: string, name: string, html: string): SyncedSignature {
  return { id, name, html, updatedAt: UPDATED_AT }
}

/** Form validation runs asynchronously; let it and the requests it starts finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('SettingsSignaturesView', () => {
  const requests: { method: string; path: string; body: unknown }[] = []
  let mail: ReturnType<typeof useMailStore>
  /** What the next pull brings into the synced copy. */
  let afterSync: () => void
  /** Set to make the next write fail without an answer, as fetch does when the connection is gone. */
  let offline: boolean
  /** While set, every request waits for it before it answers (a save that is on its way). */
  let held: Promise<void> | null
  let wrapper: VueWrapper | null = null
  let router: Router

  beforeEach(() => {
    sessionStorage.setItem('auth.tokens', JSON.stringify({ accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 3_600_000 }))
    setActivePinia(createPinia())
    requests.length = 0
    afterSync = () => {}
    offline = false
    held = null
    mail = useMailStore()
    mail.ready = true
    mail.signatures = [signature('sig-support', 'Support', '<p>Support team</p>'), signature('sig-work', 'Work', '<p>Kim</p>')]
    mail.accounts = [account('work', 'Work', 'sig-work'), account('support', 'Support', 'sig-support'), account('home', 'Personal', null)]
    vi.spyOn(mail, 'syncNow').mockImplementation(async () => afterSync())
    // On the document (for the focus checks) the preview frames load, and measure their height with this.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        const body = init?.body ? (JSON.parse(String(init.body)) as Partial<Signature>) : undefined
        requests.push({ method, path: url.pathname, body })
        if (held !== null) {
          await held
        }
        if (offline) {
          throw new TypeError('Failed to fetch')
        }
        if (method === 'DELETE' && url.pathname.endsWith('/sig-broken')) {
          return new Response('{}', { status: 500 })
        }
        if (method === 'DELETE' && url.pathname.endsWith('/sig-refused')) {
          return new Response(JSON.stringify({ detail: 'This signature is in use by an automation.' }), { status: 409 })
        }
        if (method === 'DELETE') {
          return new Response(null, { status: 204 })
        }
        if (method === 'POST' && body?.name === 'Broken') {
          return new Response('{}', { status: 500 })
        }
        if (method === 'POST' && body?.name === 'Rejected') {
          return new Response(JSON.stringify({ detail: 'name: This name is not allowed.', violations: [{ propertyPath: 'name', message: 'This name is not allowed.' }] }), { status: 422 })
        }
        const saved: Signature = { id: method === 'POST' ? 'sig-new' : url.pathname.split('/').pop()!, name: '', html: '', defaultFor: [], updatedAt: UPDATED_AT, ...body }
        return new Response(JSON.stringify(saved), { status: method === 'POST' ? 201 : 200 })
      }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  /** Holds the requests from now on; the returned function lets them answer. */
  function holdRequests(): () => void {
    let release!: () => void
    held = new Promise<void>((resolve) => {
      release = resolve
    })
    return () => {
      held = null
      release()
    }
  }

  /** The page as the app shows it: under a router, so leaving it goes through its guard. */
  async function mountView(): Promise<VueWrapper> {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/settings/signatures', component: SettingsSignaturesView },
        { path: '/inbox', component: defineComponent({ render: () => h('p', 'Inbox') }) },
      ],
    })
    await router.push('/settings/signatures')
    await router.isReady()
    wrapper = mount(defineComponent({ render: () => h(RouterView) }), { attachTo: document.body, global: { plugins: [router] } })
    await flushPromises()
    return wrapper
  }

  function textarea(w: VueWrapper): HTMLTextAreaElement {
    return w.get('textarea').element as HTMLTextAreaElement
  }

  function nameInput(w: VueWrapper): HTMLInputElement {
    return w.get('input:not([type])').element as HTMLInputElement
  }

  function button(w: VueWrapper, label: string) {
    const found = w.findAll('button').find((b) => b.text() === label)
    if (found === undefined) throw new Error(`No button ${label}`)
    return found
  }

  function status(w: VueWrapper): string {
    return w.get('.header [role="status"]').text()
  }

  /** Opens the More menu (it sits on the body) and chooses Delete signature. */
  async function chooseDelete(w: VueWrapper): Promise<void> {
    await w.get('button[aria-haspopup="menu"]').trigger('click')
    await flushPromises()
    const items = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items.map((item) => item.textContent?.trim())).toEqual(['Delete signature'])
    expect(items[0]!.classList.contains('danger')).toBe(true)
    items[0]!.click()
    await flushPromises()
  }

  it('lists signatures with their defaults and previews the first in locked-down frames', async () => {
    const w = await mountView()

    expect(w.get('h2').text()).toBe('Signatures')
    expect(w.text()).toContain('Signatures in HTML, the same on every device.')
    const options = w.findAll('[role="option"]')
    expect(options.map((o) => o.text())).toEqual(['SupportDefault for 1 account', 'WorkDefault for 1 account'])
    expect(options[0]!.attributes('aria-selected')).toBe('true')
    expect(nameInput(w).value).toBe('Support')
    expect(textarea(w).value).toBe('<p>Support team</p>')
    expect(w.text()).toContain('Inline styles only. Scripts and external CSS are removed on save.')
    expect(w.text()).toContain('19 bytes')

    const frames = w.findAll('iframe')
    expect(frames).toHaveLength(2)
    for (const frame of frames) {
      expect(frame.attributes('sandbox')).toBe('allow-same-origin')
      expect(frame.attributes('srcdoc')).toContain('<body><p>Support team</p></body>')
    }
  })

  it('has one ink button: Save signature, idle until something changes; New signature is quiet and the shortcut is not drawn', async () => {
    const w = await mountView()

    expect(w.findAll('.button-primary').map((b) => b.text())).toEqual(['Save signature'])
    const save = button(w, 'Save signature')
    expect(save.attributes('aria-disabled')).toBe('true')
    expect(save.attributes('disabled')).toBeUndefined()
    expect(save.attributes('form')).toBe('signature-form')
    expect(save.find('kbd').exists()).toBe(false)
    expect(button(w, 'New signature').classes()).toContain('button-quiet')
    expect(w.findAll('button').some((b) => b.text() === 'Discard changes')).toBe(false)

    await w.get('textarea').setValue('<p>Support</p>')
    expect(button(w, 'Save signature').attributes('aria-disabled')).toBeUndefined()
    expect(button(w, 'Discard changes').classes()).toContain('button-quiet')
  })

  it('does nothing and says nothing when Save or the shortcut is pressed without changes', async () => {
    const w = await mountView()

    await button(w, 'Save signature').trigger('click')
    await w.get('form').trigger('submit')
    await w.get('textarea').trigger('keydown', { key: 's', metaKey: true })
    await settle()

    expect(requests).toEqual([])
    expect(status(w)).toBe('')
    expect(w.find('#signature-name-error').exists()).toBe(false)
  })

  it('leaves the page clean when a default account is ticked off and on again', async () => {
    mail.accounts = [account('work', 'Work', 'sig-support'), account('support', 'Support', 'sig-support'), account('home', 'Personal', null)]
    const w = await mountView()

    await w.findAll('.check')[0]!.get('input').setValue(false)
    expect(button(w, 'Save signature').attributes('aria-disabled')).toBeUndefined()
    await w.findAll('.check')[0]!.get('input').setValue(true)

    expect(button(w, 'Save signature').attributes('aria-disabled')).toBe('true')
    expect(w.findAll('button').some((b) => b.text() === 'Discard changes')).toBe(false)
    await w.findAll('[role="option"]')[1]!.trigger('click')
    await settle()
    expect(w.find('[role="alertdialog"]').exists()).toBe(false)
    expect(nameInput(w).value).toBe('Work')
    expect(requests).toEqual([])
  })

  it('keeps Save aria-disabled while a save is in flight, and a second press starts nothing', async () => {
    const w = await mountView()
    await w.get('textarea').setValue('<p>Support desk</p>')
    let finish: () => void = () => {}
    afterSync = () => new Promise<void>((resolve) => (finish = resolve))

    await w.get('form').trigger('submit')
    await settle()
    expect(button(w, 'Save signature').attributes('aria-disabled')).toBe('true')
    await w.get('form').trigger('submit')
    await w.get('textarea').trigger('keydown', { key: 's', ctrlKey: true })
    await settle()
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)

    finish()
    await settle()
    expect(status(w)).toBe('Saved. Scripts and external styles were removed.')
  })

  it('saves with the shortcut from the header buttons too, once, without the browser save dialog', async () => {
    const w = await mountView()
    await w.get('textarea').setValue('<p>Support desk</p>')

    const event = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
    button(w, 'Discard changes').element.dispatchEvent(event)
    await settle()

    expect(event.defaultPrevented).toBe(true)
    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/signatures/sig-support', body: { html: '<p>Support desk</p>' } }])
  })

  it('updates the preview and size while typing, and saves only what changed', async () => {
    const w = await mountView()
    await w.findAll('[role="option"]')[1]!.trigger('click')

    await w.get('textarea').setValue('<p onclick="x()">Kim Visser</p>')
    expect(w.get('iframe').attributes('srcdoc')).toContain('<p onclick="x()">Kim Visser</p>')
    expect(w.text()).toContain('31 bytes')

    afterSync = () => {
      mail.signatures = [mail.signatures[0]!, signature('sig-work', 'Work', '<p>Kim Visser</p>')]
    }
    const save = button(w, 'Save signature')
    ;(save.element as HTMLButtonElement).focus()
    await w.get('form').trigger('submit')
    await settle()

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/signatures/sig-work', body: { html: '<p onclick="x()">Kim Visser</p>' } }])
    expect(textarea(w).value).toBe('<p>Kim Visser</p>')
    expect(status(w)).toBe('Saved. Scripts and external styles were removed.')
    // Save signature stays enabled through the save, so the focus stays on it.
    expect(document.activeElement).toBe(save.element)
    expect(save.attributes('aria-disabled')).toBe('true')
  })

  it('says which signature a default replaces and saves the complete list with Ctrl S or Cmd S', async () => {
    const w = await mountView()
    await w.findAll('[role="option"]')[1]!.trigger('click')

    const labels = w.findAll('.check')
    expect(labels.map((l) => l.text())).toEqual(['Work', 'Support(now Support)', 'Personal(now no signature)'])

    await labels[1]!.get('input').setValue(true)
    expect(w.findAll('.check')[1]!.text()).toBe('Support')
    await labels[0]!.get('input').setValue(false)
    expect(w.findAll('.check')[0]!.text()).toBe('Work(now no signature)')

    await w.get('form').trigger('keydown', { key: 's', ctrlKey: true })
    await settle()

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/signatures/sig-work', body: { defaultFor: ['support'] } }])

    requests.length = 0
    await w.get('.field input').setValue('Work mail')
    await w.get('form').trigger('keydown', { key: 'S', metaKey: true })
    await settle()

    expect(requests).toEqual([{ method: 'PATCH', path: '/api/v1/signatures/sig-work', body: { name: 'Work mail' } }])
  })

  it('discards changes and puts the focus on the name', async () => {
    const w = await mountView()
    await w.get('.field input').setValue('Help desk')
    await w.get('textarea').setValue('<p>Help</p>')

    await button(w, 'Discard changes').trigger('click')
    await flushPromises()

    expect(nameInput(w).value).toBe('Support')
    expect(textarea(w).value).toBe('<p>Support team</p>')
    expect(w.findAll('button').some((b) => b.text() === 'Discard changes')).toBe(false)
    expect(document.activeElement).toBe(nameInput(w))
  })

  it('keeps a draft with changes when another device changes the signature, and follows it otherwise', async () => {
    const w = await mountView()
    await w.get('textarea').setValue('<p>Draft</p>')

    mail.signatures = [signature('sig-support', 'Support', '<p>From the phone</p>'), mail.signatures[1]!]
    await flushPromises()
    expect(textarea(w).value).toBe('<p>Draft</p>')

    await button(w, 'Discard changes').trigger('click')
    mail.signatures = [signature('sig-support', 'Support', '<p>From the laptop</p>'), mail.signatures[1]!]
    await flushPromises()
    expect(textarea(w).value).toBe('<p>From the laptop</p>')
  })

  it('creates a new signature and opens it once synced', async () => {
    const w = await mountView()
    await w.get('button.new').trigger('click')
    await flushPromises()
    expect(textarea(w).value).toBe('')
    expect(document.activeElement).toBe(nameInput(w))
    expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('New signatureNot saved yet')
    // A signature that is not saved yet has nothing to delete.
    expect(w.find('button[aria-haspopup="menu"]').exists()).toBe(false)

    await w.get('input:not([type])').setValue('Short reply')
    await w.get('textarea').setValue('<p>K.</p>')
    await w.findAll('.check')[2]!.get('input').setValue(true)
    afterSync = () => {
      mail.signatures = [...mail.signatures, signature('sig-new', 'Short reply', '<p>K.</p>')]
      mail.accounts = mail.accounts.map((a) => (a.id === 'home' ? { ...a, defaultSignatureId: 'sig-new', calendarStatus: 'unknown' as const, calendarStatusDetail: null } : a))
    }
    await w.get('form').trigger('submit')
    await settle()

    expect(requests).toEqual([{ method: 'POST', path: '/api/v1/signatures', body: { name: 'Short reply', html: '<p>K.</p>', defaultFor: ['home'] } }])
    const selected = w.get('[role="option"][aria-selected="true"]')
    expect(selected.text()).toBe('Short replyDefault for 1 account')
    expect(status(w)).toBe('Saved. Scripts and external styles were removed.')
  })

  it('asks for a name before saving', async () => {
    const w = await mountView()
    await w.get('button.new').trigger('click')

    await w.get('form').trigger('submit')
    await settle()

    const error = w.get('#signature-name-error')
    expect(error.text()).toBe('Give the signature a name.')
    expect(error.attributes('role')).toBe('alert')
    expect(w.get('.field input').attributes('aria-invalid')).toBe('true')
    expect(w.get('.field input').attributes('aria-describedby')).toBe('signature-name-error')
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
  })

  it('shows what the API rejected', async () => {
    const w = await mountView()
    await w.get('button.new').trigger('click')
    await w.get('.field input').setValue('Rejected')

    await w.get('form').trigger('submit')
    await settle()

    const attention = w.findAll('.attention')
    expect(attention).toHaveLength(1)
    expect(attention[0]!.classes()).toContain('danger')
    expect(attention[0]!.attributes('role')).toBe('status')
    expect(attention[0]!.text()).toBe('The signature was not saved. name: This name is not allowed.')
    expect(w.get('#signature-name-error').text()).toBe('This name is not allowed.')
    expect(mail.syncNow).not.toHaveBeenCalled()
  })

  it('shows only the lead sentence when the server answers without a detail', async () => {
    const w = await mountView()
    await w.get('button.new').trigger('click')
    await w.get('.field input').setValue('Broken')

    await w.get('form').trigger('submit')
    await settle()

    expect(w.get('.attention').text()).toBe('The signature was not saved. Check your connection and save again.')
  })

  it('shows only the lead sentence when a delete fails without a reason, and the server words when it gave one', async () => {
    mail.signatures = [signature('sig-broken', 'Broken', '<p>B</p>'), signature('sig-refused', 'Refused', '<p>R</p>')]
    const w = await mountView()

    await chooseDelete(w)
    await w.get('[role="alertdialog"] button.button-danger').trigger('click')
    await settle()
    expect(w.get('.attention').text()).toBe('The signature was not deleted. Check your connection and try again.')

    await w.findAll('[role="option"]')[1]!.trigger('click')
    await settle()
    await chooseDelete(w)
    await w.get('[role="alertdialog"] button.button-danger').trigger('click')
    await settle()
    expect(w.get('.attention').text()).toBe('The signature was not deleted. This signature is in use by an automation.')
  })

  it('asks to check the connection when a save gets no answer, and keeps the changes', async () => {
    const w = await mountView()
    await w.get('textarea').setValue('<p>Support desk</p>')
    offline = true

    await w.get('form').trigger('submit')
    await settle()

    expect(w.get('.attention').text()).toBe('The signature was not saved. Check your connection and save again.')
    expect(textarea(w).value).toBe('<p>Support desk</p>')
    expect(button(w, 'Save signature').attributes('aria-disabled')).toBeUndefined()
    expect(status(w)).toBe('')
  })

  it('deletes from the More menu after the question, and moves the focus to the next signature', async () => {
    const w = await mountView()

    const more = w.get('button[aria-haspopup="menu"]')
    expect(more.attributes('aria-label')).toBe('More for Support')
    await chooseDelete(w)

    const ask = w.get('[role="alertdialog"]')
    expect(ask.get('#signature-delete-title').text()).toBe('Delete Support?')
    expect(ask.get('#signature-delete-text').text()).toBe('It disappears on every device, and accounts that use it get no signature.')
    expect(ask.findAll('button').map((b) => b.text())).toEqual(['Delete signature', 'Keep it'])
    // Drawn as every in-page question: a strong title, the line, then the danger and the quiet button at full height.
    expect(ask.get('#signature-delete-title').element.tagName).toBe('P')
    expect(ask.get('#signature-delete-title strong').text()).toBe('Delete Support?')
    expect(ask.findAll('button').map((b) => b.classes())).toEqual([
      ['button', 'button-danger'],
      ['button', 'button-quiet'],
    ])
    expect(document.activeElement?.textContent?.trim()).toBe('Keep it')

    afterSync = () => {
      mail.signatures = mail.signatures.filter((s) => s.id !== 'sig-support')
      mail.accounts = mail.accounts.map((a) => (a.defaultSignatureId === 'sig-support' ? { ...a, defaultSignatureId: null, calendarStatus: 'unknown' as const, calendarStatusDetail: null } : a))
    }
    await ask.get('button.button-danger').trigger('click')
    await settle()

    expect(requests).toEqual([{ method: 'DELETE', path: '/api/v1/signatures/sig-support', body: undefined }])
    expect(w.findAll('[role="option"]').map((o) => o.text())).toEqual(['WorkDefault for 1 account'])
    expect(textarea(w).value).toBe('<p>Kim</p>')
    expect(w.find('[role="alertdialog"]').exists()).toBe(false)
    expect(status(w)).toBe('Signature deleted.')
    expect(document.activeElement).toBe(w.get('button[aria-haspopup="menu"]').element)
    expect(w.get('button[aria-haspopup="menu"]').attributes('aria-label')).toBe('More for Work')
  })

  it('keeps the signature when the user says so, with the focus back on the More button', async () => {
    const w = await mountView()
    await chooseDelete(w)

    await button(w, 'Keep it').trigger('click')
    await flushPromises()

    expect(w.find('[role="alertdialog"]').exists()).toBe(false)
    expect(requests).toEqual([])
    expect(document.activeElement).toBe(w.get('button[aria-haspopup="menu"]').element)
  })

  it('keeps the question open when deleting gets no answer', async () => {
    const w = await mountView()
    await chooseDelete(w)
    offline = true

    await w.get('[role="alertdialog"] button.button-danger').trigger('click')
    await settle()

    expect(w.get('.attention').text()).toBe('The signature was not deleted. Check your connection and try again.')
    expect(w.find('[role="alertdialog"]').exists()).toBe(true)
    expect(w.findAll('[role="option"]')).toHaveLength(2)
  })

  it('moves the focus to New signature, now the ink button, after deleting the last signature', async () => {
    mail.signatures = [signature('sig-work', 'Work', '<p>Kim</p>')]
    const w = await mountView()
    await chooseDelete(w)
    afterSync = () => {
      mail.signatures = []
    }

    await w.get('[role="alertdialog"] button.button-danger').trigger('click')
    await settle()

    expect(w.find('form').exists()).toBe(false)
    expect(w.text()).toContain('No signatures yet')
    const create = button(w, 'New signature')
    expect(create.classes()).toContain('button-primary')
    expect(document.activeElement).toBe(create.element)
    expect(status(w)).toBe('Signature deleted.')
  })

  it('invites to create the first signature, with New signature as the one ink button', async () => {
    mail.signatures = []

    const w = await mountView()

    expect(w.get('.empty').text()).toBe('No signatures yetCreate one to add it to new messages automatically.')
    expect(w.find('form').exists()).toBe(false)
    expect(w.findAll('.button-primary').map((b) => b.text())).toEqual(['New signature'])
    expect(w.findAll('button').some((b) => b.text() === 'Save signature')).toBe(false)
  })

  it('says how to get a default when there is no mail account', async () => {
    mail.accounts = []

    const w = await mountView()

    expect(w.get('.defaults').text()).toContain('Add a mail account to use this signature by default.')
    expect(w.findAll('.check')).toHaveLength(0)
  })

  it('shows the loading state until the synced copy is open', async () => {
    mail.ready = false

    const w = await mountView()

    expect(w.get('.state').text()).toContain('Loading signatures…')
    expect(w.get('.state').attributes('role')).toBe('status')
    expect(w.find('form').exists()).toBe(false)
  })
  describe('unsaved changes (the shared DiscardQuestion)', () => {
    function question(w: VueWrapper) {
      return w.find('[role="alertdialog"]')
    }

    function title(w: VueWrapper): string {
      return question(w).get('strong').text()
    }

    async function answer(w: VueWrapper, label: 'Discard changes' | 'Keep editing'): Promise<void> {
      const found = question(w).findAll('button').find((b) => b.text() === label)
      if (found === undefined) throw new Error(`No button ${label}`)
      await found.trigger('click')
      await settle()
    }

    function option(w: VueWrapper, index: number) {
      return w.findAll('[role="option"]')[index]!
    }

    it('never asks while nothing changed', async () => {
      const w = await mountView()

      await option(w, 1).trigger('click')
      await settle()
      expect(question(w).exists()).toBe(false)
      expect(nameInput(w).value).toBe('Work')

      await w.get('button.new').trigger('click')
      await settle()
      expect(question(w).exists()).toBe(false)
      expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('New signatureNot saved yet')

      await router.push('/inbox')
      await settle()
      expect(router.currentRoute.value.path).toBe('/inbox')
    })

    it('asks before another signature opens; Keep editing keeps the draft and the focus', async () => {
      const w = await mountView()
      await w.get('textarea').setValue('<p>Draft</p>')

      ;(option(w, 1).element as HTMLElement).focus()
      await option(w, 1).trigger('click')
      await settle()

      expect(title(w)).toBe('Discard your changes to Support?')
      expect(question(w).text()).toContain('They were not saved.')
      expect(question(w).findAll('button').map((b) => b.text())).toEqual(['Discard changes', 'Keep editing'])
      expect(document.activeElement?.textContent?.trim()).toBe('Keep editing')

      await answer(w, 'Keep editing')

      expect(question(w).exists()).toBe(false)
      expect(nameInput(w).value).toBe('Support')
      expect(textarea(w).value).toBe('<p>Draft</p>')
      expect(document.activeElement).toBe(option(w, 1).element)
    })

    it('opens the other signature once the changes are discarded', async () => {
      const w = await mountView()
      await w.get('textarea').setValue('<p>Draft</p>')

      await option(w, 1).trigger('click')
      await settle()
      await answer(w, 'Discard changes')

      expect(question(w).exists()).toBe(false)
      expect(nameInput(w).value).toBe('Work')
      expect(textarea(w).value).toBe('<p>Kim</p>')
      expect(document.activeElement).toBe(option(w, 1).element)
      expect(requests).toEqual([])
    })

    it('asks before New signature; Keep editing returns the focus to New signature', async () => {
      const w = await mountView()
      await w.get('.field input').setValue('Help desk')

      ;(w.get('button.new').element as HTMLElement).focus()
      await w.get('button.new').trigger('click')
      await settle()

      expect(title(w)).toBe('Discard your changes to Support?')
      await answer(w, 'Keep editing')

      expect(nameInput(w).value).toBe('Help desk')
      expect(document.activeElement).toBe(w.get('button.new').element)
    })

    it('starts the new signature once the changes are discarded', async () => {
      const w = await mountView()
      await w.get('.field input').setValue('Help desk')

      await w.get('button.new').trigger('click')
      await settle()
      await answer(w, 'Discard changes')

      expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('New signatureNot saved yet')
      expect(nameInput(w).value).toBe('')
      expect(document.activeElement).toBe(nameInput(w))
    })

    it('names an unsaved new signature in the question', async () => {
      const w = await mountView()
      await w.get('button.new').trigger('click')
      await settle()
      await w.get('.field input').setValue('Short reply')

      await option(w, 0).trigger('click')
      await settle()

      expect(title(w)).toBe('Discard this new signature?')
      await answer(w, 'Discard changes')
      expect(nameInput(w).value).toBe('Support')
      expect(w.findAll('[role="option"]')).toHaveLength(2)
    })

    it('asks before leaving the page; Keep editing stays, Discard changes goes', async () => {
      const w = await mountView()
      await w.get('textarea').setValue('<p>Draft</p>')
      ;(w.get('textarea').element as HTMLElement).focus()

      const stayed = router.push('/inbox')
      await settle()

      expect(title(w)).toBe('Discard your changes to Support?')
      await answer(w, 'Keep editing')
      await stayed
      expect(router.currentRoute.value.path).toBe('/settings/signatures')
      expect(textarea(w).value).toBe('<p>Draft</p>')
      expect(document.activeElement).toBe(w.get('textarea').element)

      const left = router.push('/inbox')
      await settle()
      await answer(w, 'Discard changes')
      await left
      await settle()

      expect(router.currentRoute.value.path).toBe('/inbox')
      expect(w.text()).toBe('Inbox')
      expect(requests).toEqual([])
    })

    it('does not ask after a successful save', async () => {
      const w = await mountView()
      await w.get('textarea').setValue('<p>Saved</p>')
      afterSync = () => {
        mail.signatures = [signature('sig-support', 'Support', '<p>Saved</p>'), mail.signatures[1]!]
      }
      await w.get('form').trigger('submit')
      await settle()

      await option(w, 1).trigger('click')
      await settle()
      expect(question(w).exists()).toBe(false)
      expect(nameInput(w).value).toBe('Work')
    })

    it('closes an open Delete question when it asks about changes', async () => {
      const w = await mountView()
      await w.get('textarea').setValue('<p>Draft</p>')
      await chooseDelete(w)
      expect(w.findAll('[role="alertdialog"]')).toHaveLength(1)

      await option(w, 1).trigger('click')
      await settle()

      const open = w.findAll('[role="alertdialog"]')
      expect(open).toHaveLength(1)
      expect(open[0]!.text()).toContain('Discard your changes to Support?')
      expect(w.text()).not.toContain('Delete Support?')
    })

    it('keeps the question and the draft when another device changes the signature meanwhile', async () => {
      const w = await mountView()
      await w.get('textarea').setValue('<p>Draft</p>')
      await option(w, 1).trigger('click')
      await settle()

      mail.signatures = [signature('sig-support', 'Support', '<p>From the phone</p>'), mail.signatures[1]!]
      await settle()

      expect(question(w).exists()).toBe(true)
      expect(textarea(w).value).toBe('<p>Draft</p>')
    })

    describe('while a save is on its way', () => {
      /** Saves a changed HTML of Support and holds the save; the synced copy brings the saved HTML once it is done. */
      async function startHeldSave(w: VueWrapper): Promise<() => void> {
        await w.get('textarea').setValue('<p>Support desk</p>')
        afterSync = () => {
          mail.signatures = [signature('sig-support', 'Support', '<p>Support desk</p>'), mail.signatures[1]!]
        }
        const release = holdRequests()
        await w.get('form').trigger('submit')
        await settle()
        return release
      }

      it('locks the name, the HTML and the default accounts, says why, and an edit tried meanwhile changes nothing', async () => {
        const w = await mountView()
        const release = await startHeldSave(w)

        expect(w.get('#signature-saving').text()).toBe('Your changes are being saved.')
        expect(w.get('#signature-saving').attributes('hidden')).toBeDefined()
        expect(nameInput(w).readOnly).toBe(true)
        expect(w.get('input:not([type])').attributes('aria-describedby')).toBe('signature-saving')
        expect(textarea(w).readOnly).toBe(true)
        expect(w.get('textarea').attributes('aria-describedby')).toBe('signature-saving')
        const boxes = w.findAll('.check input')
        expect(boxes.map((box) => box.attributes('aria-disabled'))).toEqual(['true', 'true', 'true'])
        expect(boxes.map((box) => box.attributes('aria-describedby'))).toEqual(['signature-saving', 'signature-saving', 'signature-saving'])
        expect(boxes.map((box) => box.attributes('disabled'))).toEqual([undefined, undefined, undefined])

        // Support is the default for the second account only: tick the third, untick the second.
        await boxes[2]!.setValue(true)
        await boxes[1]!.trigger('click')
        await settle()
        expect(boxes.map((box) => (box.element as HTMLInputElement).checked)).toEqual([false, true, false])

        release()
        await settle()

        expect(requests.filter((r) => r.method !== 'GET')).toEqual([{ method: 'PATCH', path: '/api/v1/signatures/sig-support', body: { html: '<p>Support desk</p>' } }])
        expect(status(w)).toBe('Saved. Scripts and external styles were removed.')
        expect(textarea(w).value).toBe('<p>Support desk</p>')
        expect(textarea(w).readOnly).toBe(false)
        expect(nameInput(w).readOnly).toBe(false)
        expect(w.get('textarea').attributes('aria-describedby')).toBeUndefined()
        expect(w.findAll('.check input').map((box) => box.attributes('aria-disabled'))).toEqual([undefined, undefined, undefined])
        expect(w.findAll('.check input').map((box) => (box.element as HTMLInputElement).checked)).toEqual([false, true, false])
        expect(w.find('#signature-saving').exists()).toBe(true)
        expect(button(w, 'Save signature').attributes('aria-disabled')).toBe('true')
      })

      it('lets a leave asked for meanwhile wait for the save, and go without a question once it saved', async () => {
        const w = await mountView()
        const release = await startHeldSave(w)

        const left = router.push('/inbox')
        await settle()
        expect(question(w).exists()).toBe(false)
        expect(router.currentRoute.value.path).toBe('/settings/signatures')

        release()
        await left
        await settle()

        expect(router.currentRoute.value.path).toBe('/inbox')
        expect(w.text()).toBe('Inbox')
        expect(requests.filter((r) => r.method !== 'GET')).toEqual([{ method: 'PATCH', path: '/api/v1/signatures/sig-support', body: { html: '<p>Support desk</p>' } }])
      })

      it('asks about the changes once the save the leave waited for failed, and keeps them on Keep editing', async () => {
        const w = await mountView()
        const release = await startHeldSave(w)

        const stayed = router.push('/inbox')
        await settle()
        expect(question(w).exists()).toBe(false)

        offline = true
        release()
        await settle()

        expect(title(w)).toBe('Discard your changes to Support?')
        expect(w.get('.attention').text()).toBe('The signature was not saved. Check your connection and save again.')
        expect(textarea(w).readOnly).toBe(false)
        await answer(w, 'Keep editing')
        await stayed
        expect(router.currentRoute.value.path).toBe('/settings/signatures')
        expect(textarea(w).value).toBe('<p>Support desk</p>')
      })

      it('makes Discard changes, New signature and More unavailable without taking them out of the tab order', async () => {
        const w = await mountView()
        const release = await startHeldSave(w)

        for (const label of ['Discard changes', 'New signature']) {
          expect(button(w, label).attributes('aria-disabled')).toBe('true')
          expect(button(w, label).attributes('disabled')).toBeUndefined()
        }
        const more = w.get('button[aria-haspopup="menu"]')
        expect(more.attributes('disabled')).toBeUndefined()
        expect(more.attributes('aria-disabled')).toBe('true')
        expect(more.attributes('aria-describedby')).toBe('signature-saving')

        await button(w, 'New signature').trigger('click')
        await button(w, 'Discard changes').trigger('click')
        await more.trigger('click')
        await settle()
        expect(document.body.querySelector('[role="menu"]')).toBeNull()
        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('SupportDefault for 1 account')
        expect(textarea(w).value).toBe('<p>Support desk</p>')

        release()
        await settle()
        expect(button(w, 'New signature').attributes('aria-disabled')).toBeUndefined()
        expect(w.get('button[aria-haspopup="menu"]').attributes('aria-disabled')).toBeUndefined()
      })

      it('dims those buttons as Save, at 0.4', () => {
        const css = source.slice(source.indexOf('<style'))

        expect(css).toMatch(/\.header \.button\[aria-disabled='true'\] \{\s*opacity: 0\.4;/)
        expect(css).toMatch(/\.save\[aria-disabled='true'\] \{\s*opacity: 0\.4;/)
      })

      it('keeps the focus on New signature when the shortcut saves from it', async () => {
        const w = await mountView()
        await w.get('textarea').setValue('<p>Support desk</p>')
        const release = holdRequests()
        const fresh = button(w, 'New signature').element as HTMLButtonElement
        fresh.focus()

        fresh.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))
        await settle()
        expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
        expect(document.activeElement).toBe(fresh)

        release()
        await settle()
        expect(document.activeElement).toBe(fresh)
      })

      it('moves the focus to Save signature when Discard changes goes with a save made from it', async () => {
        const w = await mountView()
        await w.get('textarea').setValue('<p>Support desk</p>')
        afterSync = () => {
          mail.signatures = [signature('sig-support', 'Support', '<p>Support desk</p>'), mail.signatures[1]!]
        }
        const release = holdRequests()
        const discard = button(w, 'Discard changes').element as HTMLButtonElement
        discard.focus()

        discard.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }))
        await settle()
        expect(document.activeElement).toBe(discard)

        release()
        await settle()
        expect(w.findAll('button').some((b) => b.text() === 'Discard changes')).toBe(false)
        expect(document.activeElement).toBe(button(w, 'Save signature').element)
        expect(status(w)).toBe('Saved. Scripts and external styles were removed.')
      })

      it('opens a signature picked meanwhile once the save is done, still saying it saved', async () => {
        const w = await mountView()
        const release = await startHeldSave(w)

        await option(w, 1).trigger('click')
        await settle()
        expect(question(w).exists()).toBe(false)
        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('SupportDefault for 1 account')

        release()
        await settle()

        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('WorkDefault for 1 account')
        expect(nameInput(w).value).toBe('Work')
        expect(status(w)).toBe('Saved. Scripts and external styles were removed.')
        expect(mail.signatures[0]!.html).toBe('<p>Support desk</p>')
        expect(document.activeElement).toBe(w.get('[role="option"][aria-selected="true"]').element)
      })
    })

    for (const how of ['another signature', 'New signature'] as const) {
      it(`keeps "Saved." when ${how} waited on the question and Save was pressed instead`, async () => {
        const w = await mountView()
        await w.get('textarea').setValue('<p>Support desk</p>')
        afterSync = () => {
          mail.signatures = [signature('sig-support', 'Support', '<p>Support desk</p>'), mail.signatures[1]!]
        }
        await (how === 'New signature' ? w.get('button.new') : option(w, 1)).trigger('click')
        await settle()
        expect(question(w).exists()).toBe(true)

        await w.get('form').trigger('submit')
        await settle()

        expect(question(w).exists()).toBe(false)
        expect(requests.filter((r) => r.method !== 'GET')).toEqual([{ method: 'PATCH', path: '/api/v1/signatures/sig-support', body: { html: '<p>Support desk</p>' } }])
        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe(how === 'New signature' ? 'New signatureNot saved yet' : 'WorkDefault for 1 account')
        expect(status(w)).toBe('Saved. Scripts and external styles were removed.')
      })
    }

    it('clears an earlier result on a plain switch without a save', async () => {
      const w = await mountView()
      await w.get('textarea').setValue('<p>Support desk</p>')
      afterSync = () => {
        mail.signatures = [signature('sig-support', 'Support', '<p>Support desk</p>'), mail.signatures[1]!]
      }
      await w.get('form').trigger('submit')
      await settle()
      expect(status(w)).toBe('Saved. Scripts and external styles were removed.')

      await option(w, 1).trigger('click')
      await settle()
      expect(status(w)).toBe('')
    })

    it('keeps the Delete question and the focus when a sync brings a new copy, and follows the new copy', async () => {
      const w = await mountView()
      await chooseDelete(w)
      expect(document.activeElement?.textContent?.trim()).toBe('Keep it')

      mail.signatures = mail.signatures.map((s) => (s.id === 'sig-support' ? { ...s, html: '<p>From the phone</p>' } : { ...s }))
      await settle()

      expect(w.find('.confirm[role="alertdialog"]').exists()).toBe(true)
      expect(document.activeElement?.textContent?.trim()).toBe('Keep it')
      expect(textarea(w).value).toBe('<p>From the phone</p>')
    })

    describe('while a delete is on its way', () => {
      async function startHeldDelete(w: VueWrapper): Promise<() => void> {
        await chooseDelete(w)
        afterSync = () => {
          mail.signatures = mail.signatures.filter((s) => s.id !== 'sig-support')
        }
        const release = holdRequests()
        await w.get('[role="alertdialog"] button.button-danger').trigger('click')
        await settle()
        return release
      }

      beforeEach(() => {
        mail.signatures = [...mail.signatures, signature('sig-home', 'Home', '<p>Home</p>')]
      })

      it('locks More with the reason of a delete, not of a save', async () => {
        const w = await mountView()
        const release = await startHeldDelete(w)

        const more = w.get('button[aria-haspopup="menu"]')
        expect(more.attributes('aria-disabled')).toBe('true')
        expect(more.attributes('aria-describedby')).toBeUndefined()
        release()
        await settle()
      })

      it('keeps the delete question and the focus when a sync brings a new copy during the delete', async () => {
        const w = await mountView()
        const release = await startHeldDelete(w)
        const remove = w.get('[role="alertdialog"] button.button-danger').element as HTMLButtonElement
        remove.focus()

        mail.signatures = mail.signatures.map((s) => ({ ...s, html: s.id === 'sig-support' ? '<p>From the phone</p>' : s.html }))
        await settle()

        expect(w.find('.confirm[role="alertdialog"]').exists()).toBe(true)
        expect(document.activeElement).toBe(remove)
        expect(textarea(w).value).toBe('<p>Support team</p>')
        offline = true
        release()
        await settle()
        expect(w.find('.confirm[role="alertdialog"]').exists()).toBe(true)
        expect(w.get('.attention').text()).toBe('The signature was not deleted. Check your connection and try again.')
      })

      it('holds a leave until the delete is done, then lets it go', async () => {
        const w = await mountView()
        const release = await startHeldDelete(w)

        const left = router.push('/inbox')
        await settle()
        expect(router.currentRoute.value.path).toBe('/settings/signatures')

        release()
        expect(await left).toBeUndefined()
        await settle()
        expect(router.currentRoute.value.path).toBe('/inbox')
        expect(requests.filter((r) => r.method !== 'GET')).toEqual([{ method: 'DELETE', path: '/api/v1/signatures/sig-support', body: undefined }])
      })

      it('drops a leave asked for during a delete that failed, and shows the failure', async () => {
        const w = await mountView()
        const release = await startHeldDelete(w)

        const left = router.push('/inbox')
        await settle()
        offline = true
        release()
        expect(await left).toBeDefined()
        await settle()

        expect(router.currentRoute.value.path).toBe('/settings/signatures')
        expect(w.get('.attention').text()).toBe('The signature was not deleted. Check your connection and try again.')
        expect(w.find('.confirm[role="alertdialog"]').exists()).toBe(true)
        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('SupportDefault for 1 account')
      })

      it('opens the signature picked meanwhile once the delete is done, instead of the next one', async () => {
        const w = await mountView()
        const release = await startHeldDelete(w)

        await option(w, 2).trigger('click')
        await settle()
        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('SupportDefault for 1 account')

        release()
        await settle()

        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('HomeNot a default')
        expect(nameInput(w).value).toBe('Home')
        expect(status(w)).toBe('Signature deleted.')
        expect(document.activeElement).toBe(w.get('[role="option"][aria-selected="true"]').element)
      })

      it('drops the pick when the delete failed, and keeps the signature with its question', async () => {
        const w = await mountView()
        const release = await startHeldDelete(w)

        await option(w, 2).trigger('click')
        await settle()
        offline = true
        release()
        await settle()

        expect(w.get('.attention').text()).toBe('The signature was not deleted. Check your connection and try again.')
        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('SupportDefault for 1 account')
        expect(w.find('.confirm[role="alertdialog"]').exists()).toBe(true)

        // A later pick is not taken over by the dropped one.
        offline = false
        await option(w, 1).trigger('click')
        await settle()
        expect(w.get('[role="option"][aria-selected="true"]').text()).toBe('WorkDefault for 1 account')
      })
    })
  })
})
