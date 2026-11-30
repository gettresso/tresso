import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { MailAccountCheck, ServerSettings } from '@tresso/core'
import ConnectManual from '../ConnectManual.vue'
import ServerFields from '../../ServerFields.vue'

const IMAP: ServerSettings = { host: 'imap.studio-noord.example', port: 993, security: 'tls' }
const SMTP: ServerSettings = { host: 'smtp.studio-noord.example', port: 465, security: 'tls' }
const LEAD = 'We filled in what we could guess for studio-noord.example. Your mail provider or IT team can give you the right settings.'

type Props = InstanceType<typeof ConnectManual>['$props']

let mounted: VueWrapper | null = null

function check(overrides: Partial<MailAccountCheck>): MailAccountCheck {
  return { emailAddress: 'kim@studio-noord.example', imap: 'ok', smtp: 'ok', folders: null, detail: null, ...overrides }
}

/** The step as the dialog shows it, attached to the page so focus can be read. */
async function mountStep(props: Partial<Props> = {}) {
  mounted = mount(ConnectManual, {
    attachTo: document.body,
    props: {
      address: 'kim@studio-noord.example',
      askAddress: false,
      lead: LEAD,
      note: null,
      errors: {},
      check: null,
      formError: null,
      formDetail: null,
      allowUnencrypted: false,
      busy: false,
      imap: IMAP,
      smtp: SMTP,
      username: 'kim@studio-noord.example',
      password: 'secret',
      email: 'kim@studio-noord.example',
      ...props,
    },
  })
  await flushPromises()
  return mounted
}

/** The server, port and security fields of one side, in that order. */
function side(wrapper: VueWrapper, protocol: 'imap' | 'smtp') {
  const fields = wrapper.findAllComponents(ServerFields).find((fieldset) => fieldset.props('protocol') === protocol)!
  return { host: fields.get('.host input'), port: fields.get('.port input'), security: fields.get('select') }
}

/** A field's name as its label gives it, without the hidden "(required)" a schema may add. */
function nameOf(field: Element): string {
  const label = (field as HTMLInputElement).labels?.[0]
  if (!label) return ''
  const copy = label.cloneNode(true) as HTMLElement
  for (const part of copy.querySelectorAll('input, select, .error, .cf-error, .required, .visually-hidden')) part.remove()
  return copy.textContent?.trim() ?? ''
}

/** The text of the elements a field's aria-describedby points at. */
function descriptionOf(field: Element): string {
  const ids = field.getAttribute('aria-describedby')?.split(' ') ?? []
  return ids.map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' ')
}

function invalid(wrapper: VueWrapper): string[] {
  return wrapper.findAll('[aria-invalid="true"]').map((field) => nameOf(field.element))
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
})

describe('ConnectManual', () => {
  it('manual: the heading, the found settings, the sign-in and one ink button Connect', async () => {
    const wrapper = await mountStep()

    expect(wrapper.get('h1').text()).toBe('Set up manually')
    expect(wrapper.get('h1').attributes('tabindex')).toBe('-1')
    expect(wrapper.get('.cf-lead').text()).toBe(LEAD)
    expect(wrapper.findAll('legend').map((legend) => legend.text())).toEqual(['Incoming mail (IMAP)', 'Outgoing mail (SMTP)', 'Sign in'])
    expect(wrapper.findAll('input.mono').map((input) => (input.element as HTMLInputElement).value)).toEqual(['imap.studio-noord.example', '993', 'smtp.studio-noord.example', '465'])
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['Connect'])
    expect(wrapper.findAll('.button-primary')).toHaveLength(1)
    expect(wrapper.get('.button-primary').attributes('type')).toBe('submit')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('.cf-info').exists()).toBe(false)
    expect(invalid(wrapper)).toEqual([])
    // Nothing to fix: focus stays where the dialog put it.
    expect(document.activeElement).toBe(document.body)
  })

  it('no longer gives the server fields a status chip', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'unreachable', smtp: 'not_checked' }) })

    for (const fields of wrapper.findAllComponents(ServerFields)) expect(fields.props('status')).toBeUndefined()
    expect(wrapper.find('legend .status').exists()).toBe(false)
  })

  it('keeps password semantics on the password and asks no browser to fill either sign-in field', async () => {
    const wrapper = await mountStep()
    const [user, secret] = wrapper.findAll('.sign-in input')

    expect(user!.attributes('autocomplete')).toBe('off')
    expect(secret!.attributes('type')).toBe('password')
    expect(secret!.attributes('autocomplete')).toBe('off')
    expect(secret!.attributes('maxlength')).toBe('1024')
    expect(secret!.attributes()).toHaveProperty('data-1p-ignore')
    expect(secret!.attributes('data-lpignore')).toBe('true')
    // The value lives in the input only, never in the markup.
    expect(wrapper.html()).not.toContain('secret')
  })

  it('gives server, port and security of both sides a name through their labels', async () => {
    const wrapper = await mountStep()

    for (const protocol of ['imap', 'smtp'] as const) {
      const fields = side(wrapper, protocol)
      expect([fields.host, fields.port, fields.security].map((field) => nameOf(field.element))).toEqual(['Server', 'Port', 'Security'])
    }
    expect(wrapper.findAll('.sign-in input').map((field) => nameOf(field.element))).toEqual(['Username', 'Password'])
  })

  it('manual-note: the provider that needs an app password says so above the form', async () => {
    const note = 'Google normally signs you in through its own page, which this server does not offer. Make an app password in your Google account settings and use it as the password below.'
    const wrapper = await mountStep({ note })

    expect(wrapper.get('.cf-info').text()).toBe(note)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('describes a message under the security setting and the server name', async () => {
    const wrapper = await mountStep({ errors: { 'imap.host': 'Enter the server name, for example imap.studio-noord.example.', 'smtp.security': 'Choose SSL/TLS or STARTTLS.' } })

    expect(descriptionOf(side(wrapper, 'imap').host.element)).toBe('Enter the server name, for example imap.studio-noord.example.')
    expect(side(wrapper, 'smtp').security.attributes('aria-invalid')).toBe('true')
    expect(descriptionOf(side(wrapper, 'smtp').security.element)).toBe('Choose SSL/TLS or STARTTLS.')
    expect(document.activeElement).toBe(side(wrapper, 'imap').host.element)
  })

  it('manual-invalid: marks every field to fix, says why under it, and focuses the first', async () => {
    const wrapper = await mountStep({
      username: '',
      password: '',
      errors: { 'smtp.port': 'Use a number from 1 to 65535.', username: 'Enter the username, usually your email address.', password: 'Enter the password for this mail account.' },
    })

    expect(invalid(wrapper)).toEqual(['Port', 'Username', 'Password'])
    expect(side(wrapper, 'smtp').port.attributes('aria-invalid')).toBe('true')
    expect(side(wrapper, 'imap').port.attributes('aria-invalid')).toBeUndefined()
    expect(descriptionOf(side(wrapper, 'smtp').port.element)).toBe('Use a number from 1 to 65535.')
    const [user, secret] = wrapper.findAll('.sign-in input')
    expect(descriptionOf(user!.element)).toBe('Enter the username, usually your email address.')
    expect(descriptionOf(secret!.element)).toBe('Enter the password for this mail account.')
    // The messages are read through the field that takes focus, not as alerts of their own.
    expect(wrapper.findAll('.sign-in .cf-error').map((error) => error.attributes('role'))).toEqual([undefined, undefined])
    expect(wrapper.find('.cf-danger-row').exists()).toBe(false)
    expect(document.activeElement).toBe(side(wrapper, 'smtp').port.element)
  })

  it('manual-invalid: asks for the address on the form when none was typed first, tied to its message', async () => {
    const wrapper = await mountStep({ address: null, askAddress: true, email: 'kim', errors: { emailAddress: 'Enter a valid email address.' } })
    const input = wrapper.get('input[type="email"]')

    expect(nameOf(input.element)).toBe('Email address')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(descriptionOf(input.element)).toBe('Enter a valid email address.')
    expect(wrapper.get('.cf-field .cf-error').attributes('role')).toBeUndefined()
    expect(wrapper.find('.cf-danger-row').exists()).toBe(false)
    expect(document.activeElement).toBe(input.element)
  })

  it('manual-invalid: an address typed on the first step that the dialog refuses shows in the banner, as there is no field for it here', async () => {
    const wrapper = await mountStep({ errors: { emailAddress: 'This address is already connected. You find it under Settings, Accounts.' } })

    expect(wrapper.find('input[type="email"]').exists()).toBe(false)
    expect(wrapper.findAll('.cf-danger-row')).toHaveLength(1)
    expect(wrapper.get('.cf-danger-row').attributes('role')).toBe('alert')
    expect(wrapper.get('.cf-danger-row').text()).toBe('This address is already connected. You find it under Settings, Accounts.')
  })

  it('moves focus to the first field to fix when the dialog reports errors on the open step', async () => {
    const wrapper = await mountStep()
    expect(document.activeElement).toBe(document.body)

    await wrapper.setProps({ errors: { 'imap.host': 'Enter the server name, for example imap.studio-noord.example.' } })
    await flushPromises()

    expect(document.activeElement).toBe(side(wrapper, 'imap').host.element)
    expect(descriptionOf(side(wrapper, 'imap').host.element)).toBe('Enter the server name, for example imap.studio-noord.example.')
  })

  it('manual-error: an incoming server that did not answer marks that side and says the rest in one banner', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'unreachable', smtp: 'not_checked', detail: 'Connection timed out after 10 seconds' }) })
    const banner = wrapper.get('.cf-danger-row')

    expect(wrapper.findAll('.cf-danger-row')).toHaveLength(1)
    expect(banner.attributes('role')).toBe('alert')
    expect(banner.classes()).toEqual(expect.arrayContaining(['cf-danger-row', 'top']))
    expect(banner.get('.banner-title').text()).toBe('We could not reach the incoming mail server imap.studio-noord.example')
    expect(banner.get('.banner-text').text()).toBe('The server did not answer on port 993, so check the server name and the port. Outgoing mail was not checked yet.')
    expect(banner.get('.cf-technical').text()).toBe('Connection timed out after 10 seconds')
    expect(side(wrapper, 'imap').host.attributes('aria-invalid')).toBe('true')
    expect(side(wrapper, 'imap').port.attributes('aria-invalid')).toBe('true')
    expect(side(wrapper, 'smtp').host.attributes('aria-invalid')).toBeUndefined()
    expect(wrapper.findAll('.sign-in [aria-invalid="true"]')).toHaveLength(0)
    expect(document.activeElement).toBe(side(wrapper, 'imap').host.element)
  })

  it('manual-certificate: names the server whose certificate failed', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'certificate', smtp: 'not_checked', detail: 'certificate is valid for mail.hosting.example, not imap.studio-noord.example' }) })
    const banner = wrapper.get('.cf-danger-row')

    expect(banner.get('.banner-title').text()).toBe('The security certificate of the incoming mail server imap.studio-noord.example could not be verified')
    expect(banner.get('.banner-text').text()).toBe('Tresso only connects when the certificate is valid for the server name, so check the name. Outgoing mail was not checked yet.')
    expect(banner.get('.cf-technical').text()).toBe('certificate is valid for mail.hosting.example, not imap.studio-noord.example')
    expect(side(wrapper, 'imap').host.attributes('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(side(wrapper, 'imap').host.element)
  })

  it('manual-blocked: a private or unencrypted server, with no server words when the check gave none', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'blocked', smtp: 'not_checked' }) })
    const banner = wrapper.get('.cf-danger-row')

    expect(banner.get('.banner-title').text()).toBe('Tresso may not connect to the incoming mail server imap.studio-noord.example')
    expect(banner.get('.banner-text').text()).toBe(
      'This server is on a private network or the connection is not encrypted, so use its public name with SSL/TLS or STARTTLS. Outgoing mail was not checked yet.',
    )
    expect(banner.find('.cf-technical').exists()).toBe(false)
    expect(side(wrapper, 'imap').host.attributes('aria-invalid')).toBe('true')
  })

  it('manual-blocked: offers an unencrypted connection only where the server allows one', async () => {
    const strict = await mountStep({ check: check({ imap: 'blocked', smtp: 'not_checked' }) })
    expect(side(strict, 'imap').security.findAll('option').map((option) => option.attributes('value'))).toEqual(['tls', 'starttls'])
    strict.unmount()

    const local = await mountStep({ allowUnencrypted: true, check: check({ imap: 'blocked', smtp: 'not_checked' }) })
    expect(side(local, 'imap').security.findAll('option').map((option) => option.attributes('value'))).toEqual(['tls', 'starttls', 'none'])
  })

  it('manual-failed: an outgoing server that is not a mail server marks the outgoing side only', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'ok', smtp: 'failed', detail: 'Unexpected greeting: HTTP/1.1 400 Bad Request' }) })
    const banner = wrapper.get('.cf-danger-row')

    expect(banner.get('.banner-title').text()).toBe('The outgoing mail server smtp.studio-noord.example did not answer like a mail server')
    expect(banner.get('.banner-text').text()).toBe('Check the server name, the port and the security setting.')
    expect(banner.get('.cf-technical').text()).toBe('Unexpected greeting: HTTP/1.1 400 Bad Request')
    expect(side(wrapper, 'imap').host.attributes('aria-invalid')).toBeUndefined()
    expect(side(wrapper, 'smtp').host.attributes('aria-invalid')).toBe('true')
    expect(side(wrapper, 'smtp').port.attributes('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(side(wrapper, 'smtp').host.element)
  })

  it('manual-failed: an incoming server that is not a mail server adds that outgoing mail was not checked', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'failed', smtp: 'not_checked' }) })

    expect(wrapper.get('.banner-title').text()).toBe('The incoming mail server imap.studio-noord.example did not answer like a mail server')
    expect(wrapper.get('.banner-text').text()).toBe('Check the server name, the port and the security setting. Outgoing mail was not checked yet.')
  })

  it('names an outgoing server that did not answer, its certificate or its refusal on the outgoing side', async () => {
    const unreachable = await mountStep({ check: check({ smtp: 'unreachable' }) })
    expect(unreachable.get('.banner-title').text()).toBe('We could not reach the outgoing mail server smtp.studio-noord.example')
    expect(unreachable.get('.banner-text').text()).toBe('The server did not answer on port 465, so check the server name and the port.')
    expect(side(unreachable, 'smtp').port.attributes('aria-invalid')).toBe('true')
    unreachable.unmount()

    const certificate = await mountStep({ check: check({ smtp: 'certificate' }) })
    expect(certificate.get('.banner-title').text()).toBe('The security certificate of the outgoing mail server smtp.studio-noord.example could not be verified')
    certificate.unmount()

    const blocked = await mountStep({ check: check({ smtp: 'blocked' }) })
    expect(blocked.get('.banner-title').text()).toBe('Tresso may not connect to the outgoing mail server smtp.studio-noord.example')
    expect(side(blocked, 'smtp').host.attributes('aria-invalid')).toBe('true')
    expect(side(blocked, 'imap').host.attributes('aria-invalid')).toBeUndefined()
  })

  it('manual-auth: a refused incoming sign-in shows at the password, with no banner, and focuses it', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'auth_failed', smtp: 'not_checked', detail: '[AUTHENTICATIONFAILED] Invalid credentials' }) })
    const secret = wrapper.get('input[type="password"]')
    const error = wrapper.get('.sign-in .cf-error')

    expect(wrapper.find('.cf-danger-row').exists()).toBe(false)
    expect(error.text()).toBe('The mail server did not accept this username or password.')
    expect(secret.attributes('aria-invalid')).toBe('true')
    expect(secret.attributes('aria-describedby')).toBe(error.attributes('id'))
    expect(error.attributes('role')).toBeUndefined()
    expect(invalid(wrapper)).toEqual(['Password'])
    expect(document.activeElement).toBe(secret.element)
  })

  it('manual-smtp-auth: a refused outgoing sign-in is one banner that says what to check, and marks the outgoing server', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'ok', smtp: 'auth_failed', detail: '535 5.7.8 Authentication credentials invalid' }) })
    const banner = wrapper.get('.cf-danger-row')

    expect(banner.get('.banner-title').text()).toBe('The outgoing mail server did not accept this username or password')
    expect(banner.get('.banner-text').text()).toBe('Incoming mail works with them, but smtp.studio-noord.example refused them, so check the outgoing server and port.')
    expect(banner.get('.cf-technical').text()).toBe('535 5.7.8 Authentication credentials invalid')
    // One username and password serve both servers, and incoming accepted them: the outgoing server is what to change.
    expect(invalid(wrapper)).toEqual(['Server', 'Port'])
    expect(side(wrapper, 'smtp').host.attributes('aria-invalid')).toBe('true')
    expect(side(wrapper, 'smtp').port.attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('.sign-in .cf-error').exists()).toBe(false)
    expect(document.activeElement).toBe(side(wrapper, 'smtp').host.element)
  })

  it('keeps one alert, the banner, however many things are wrong', async () => {
    const wrapper = await mountStep({
      check: check({ imap: 'unreachable', smtp: 'not_checked' }),
      errors: { username: 'Enter the username, usually your email address.' },
    })

    expect(wrapper.findAll('[role="alert"]').map((alert) => alert.classes())).toEqual([expect.arrayContaining(['cf-danger-row', 'top'])])
  })

  it('shows a request that failed in the same banner, as one sentence', async () => {
    const wrapper = await mountStep({ formError: 'Tresso could not reach the server. Check your connection and try again.' })

    expect(wrapper.findAll('.cf-danger-row')).toHaveLength(1)
    expect(wrapper.get('.cf-danger-row').text()).toBe('Tresso could not reach the server. Check your connection and try again.')
    expect(wrapper.find('.cf-technical').exists()).toBe(false)
  })

  it("puts the mail server's own words under the sentence", async () => {
    const wrapper = await mountStep({ formError: 'Tresso could not reach the server. Try again in a moment.', formDetail: 'Connection timed out' })

    expect(wrapper.findAll('.cf-danger-row')).toHaveLength(1)
    expect(wrapper.get('.cf-danger-row .banner-text').text()).toBe('Tresso could not reach the server. Try again in a moment.')
    expect(wrapper.get('.cf-danger-row .cf-technical').text()).toBe('Connection timed out')
  })

  it('moves focus to the banner when a failure has no field to fix', async () => {
    const wrapper = await mountStep({ formError: 'Tresso could not connect this account. Check your connection and try again.' })
    const row = wrapper.get('.cf-danger-row')

    expect(row.attributes('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(row.element)
  })

  it('moves focus to the field to fix rather than the banner when there is one', async () => {
    const wrapper = await mountStep({ check: check({ imap: 'auth_failed', smtp: 'not_checked' }), formError: 'Tresso could not connect this account. Check your connection and try again.' })

    expect(document.activeElement).toBe(wrapper.get('input[type="password"]').element)
  })

  it('keeps the password from being filled or saved by password managers', async () => {
    const input = (await mountStep()).get('input[type="password"]')

    expect(input.attributes('autocomplete')).toBe('off')
    expect(input.attributes('data-1p-ignore')).toBeDefined()
    expect(input.attributes('data-lpignore')).toBe('true')
    expect(input.attributes('data-bwignore')).toBeDefined()
    expect(input.attributes('data-form-type')).toBe('other')
  })

  it('asks the dialog to connect on submit and sends nothing itself', async () => {
    const wrapper = await mountStep()

    await wrapper.get('form').trigger('submit')

    expect(wrapper.emitted('connect')).toEqual([[]])
    expect(wrapper.emitted('back')).toBeUndefined()
  })

  it('cannot be submitted twice while the dialog is busy', async () => {
    const wrapper = await mountStep({ busy: true })

    expect(wrapper.get('.button-primary').attributes('disabled')).toBeDefined()
  })

  it('passes edits back to the dialog', async () => {
    const wrapper = await mountStep()

    await side(wrapper, 'imap').host.setValue('mail.studio-noord.example')
    await wrapper.findAll('.sign-in input')[0]!.setValue('kim')
    await wrapper.get('input[type="password"]').setValue('other')

    const last = (event: string) => wrapper.emitted(event)?.slice(-1)[0]
    expect(last('update:imap')).toEqual([{ ...IMAP, host: 'mail.studio-noord.example' }])
    expect(last('update:username')).toEqual(['kim'])
    expect(last('update:password')).toEqual(['other'])
  })
})
