import { describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import ConnectAppPassword from '../ConnectAppPassword.vue'

type Props = InstanceType<typeof ConnectAppPassword>['$props']

function mountStep(props: Partial<Props> = {}): VueWrapper {
  return mount(ConnectAppPassword, {
    props: {
      provider: 'icloud',
      address: 'kim@icloud.com',
      askAddress: false,
      passwordError: null,
      emailError: null,
      formError: null,
      busy: false,
      password: '',
      email: 'kim@icloud.com',
      ...props,
    },
  })
}

function buttons(wrapper: VueWrapper): string[] {
  return wrapper.findAll('button').map((button) => button.text())
}

describe('ConnectAppPassword', () => {
  it("draws iCloud's heading, its steps, the button to Apple's page and one ink Connect", () => {
    const wrapper = mountStep()

    const heading = wrapper.get('h1#connect-title')
    expect(heading.text()).toBe('Connect iCloud Mail with an app password')
    expect(heading.attributes('tabindex')).toBe('-1')
    expect(wrapper.get('.cf-lead').text()).toContain('Apple does not let other apps use your Apple Account password.')
    expect(wrapper.findAll('ol li').map((item) => item.get('.cf-body').text())).toEqual([
      'Go to account.apple.com and sign in with your Apple Account.',
      'Open Sign-In and Security, then choose App-Specific Passwords.',
      'Click the + button, type Tresso as the name and click Create.',
      'Copy the password Apple shows you and paste it below.',
    ])
    expect(wrapper.findAll('ol .number').map((number) => [number.text(), number.attributes('aria-hidden')])).toEqual([
      ['1', 'true'],
      ['2', 'true'],
      ['3', 'true'],
      ['4', 'true'],
    ])
    expect(wrapper.get('button.cf-small').text()).toBe('Open account.apple.com')
    expect(wrapper.get('button.cf-small svg').attributes('aria-hidden')).toBe('true')
    expect(wrapper.text()).toContain('App password for kim@icloud.com')
    expect(wrapper.text()).toContain('This only works when two-factor authentication is on for your Apple Account.')
    expect(wrapper.findAll('.button-primary').map((button) => button.text())).toEqual(['Connect'])
    expect(wrapper.get('.button-primary').attributes('type')).toBe('submit')
    // The dialog's head arrow goes back; the step has no footer Back of its own.
    expect(buttons(wrapper)).toEqual(['Open account.apple.com', 'Connect'])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it("draws Yahoo's own words and page", () => {
    const wrapper = mountStep({ provider: 'yahoo', address: 'kim@yahoo.com' })

    expect(wrapper.get('h1').text()).toBe('Connect Yahoo Mail with an app password')
    expect(wrapper.findAll('ol li .cf-body').map((item) => item.text())).toEqual([
      'Go to login.yahoo.com and sign in. Open Account info, then Account security.',
      'Click Generate app password. On some accounts it is under App passwords.',
      'Type Tresso as the app name and click Generate password.',
      'Copy the password Yahoo shows you and paste it below.',
    ])
    expect(wrapper.get('button.cf-small').text()).toBe('Open login.yahoo.com')
    expect(wrapper.get('input[type="password"]').attributes('placeholder')).toBe('16 letters')
    expect(wrapper.text()).toContain('You can make an app password once two-step verification is on for your Yahoo account.')
  })

  it("asks the dialog to open the provider's own page, from the fixed guide", async () => {
    const icloud = mountStep()
    await icloud.get('button.cf-small').trigger('click')
    expect(icloud.emitted('open')).toEqual([['https://account.apple.com/account/manage']])

    const yahoo = mountStep({ provider: 'yahoo' })
    await yahoo.get('button.cf-small').trigger('click')
    expect(yahoo.emitted('open')).toEqual([['https://login.yahoo.com/account/security']])
  })

  it('keeps the field a password field that password managers neither fill nor save', () => {
    const input = mountStep().get('input[type="password"]')

    expect(input.attributes('autocomplete')).toBe('off')
    expect(input.attributes('data-1p-ignore')).toBeDefined()
    expect(input.attributes('data-lpignore')).toBe('true')
    expect(input.attributes('data-bwignore')).toBeDefined()
    expect(input.attributes('data-form-type')).toBe('other')
    expect(input.attributes('spellcheck')).toBe('false')
    expect(input.classes()).toContain('mono')
    expect(input.attributes('placeholder')).toBe('abcd-efgh-ijkl-mnop')
  })

  it('hands the typed password to the dialog and submits it with Connect', async () => {
    const wrapper = mountStep()

    await wrapper.get('input[type="password"]').setValue('abcd-efgh-ijkl-mnop')
    expect(wrapper.emitted('update:password')).toEqual([['abcd-efgh-ijkl-mnop']])
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('connect')).toHaveLength(1)
  })

  it('shows the hint under the field until there is a problem, tied to the field', () => {
    const wrapper = mountStep()
    const input = wrapper.get('input[type="password"]')
    const note = wrapper.get(`#${input.attributes('aria-describedby')}`)

    expect(note.classes()).toContain('cf-hint')
    expect(input.attributes('aria-invalid')).toBeUndefined()
  })

  it('says under the field when it is empty', () => {
    const wrapper = mountStep({ passwordError: 'empty' })
    const input = wrapper.get('input[type="password"]')
    const note = wrapper.get(`#${input.attributes('aria-describedby')}`)

    expect(input.attributes('aria-invalid')).toBe('true')
    expect(note.classes()).toContain('cf-error')
    expect(note.attributes('role')).toBe('alert')
    expect(note.text()).toBe('Paste the app password you made at Apple.')
  })

  it('says under the field when the provider refused the password', () => {
    const wrapper = mountStep({ provider: 'yahoo', passwordError: 'refused' })
    const input = wrapper.get('input[type="password"]')
    const note = wrapper.get(`#${input.attributes('aria-describedby')}`)

    expect(input.attributes('aria-invalid')).toBe('true')
    expect(note.classes()).toContain('cf-error')
    expect(note.text()).toBe('Yahoo did not accept this password. Check that you copied all of it, or make a new one.')
    expect(wrapper.find('.cf-danger-row').exists()).toBe(false)
  })

  it("shows any other failure the dialog reports as one red row, in the dialog's words", () => {
    const wrapper = mountStep({ formError: "Tresso could not reach Apple's incoming mail server. Try again in a moment." })
    const row = wrapper.get('.cf-danger-row')

    expect(row.attributes('role')).toBe('alert')
    expect(row.get('span').text()).toBe("Tresso could not reach Apple's incoming mail server. Try again in a moment.")
    expect(row.get('svg').attributes('aria-hidden')).toBe('true')
    expect(wrapper.get('input[type="password"]').attributes('aria-invalid')).toBeUndefined()
    expect(wrapper.findAll('.button-primary').map((button) => button.text())).toEqual(['Connect'])
  })

  it('asks for the address when none was typed yet, with its error tied to the field', async () => {
    const wrapper = mountStep({ askAddress: true, address: null, email: '' })
    const input = wrapper.get('input[type="email"]')

    expect(input.attributes('autocomplete')).toBe('email')
    expect(wrapper.text()).toContain('App password for this address')
    await input.setValue('kim@icloud.com')
    expect(wrapper.emitted('update:email')).toEqual([['kim@icloud.com']])

    await wrapper.setProps({ emailError: 'Enter a valid email address.' })
    const invalid = wrapper.get('input[type="email"]')
    expect(invalid.attributes('aria-invalid')).toBe('true')
    expect(wrapper.get(`#${invalid.attributes('aria-describedby')}`).text()).toBe('Enter a valid email address.')
  })

  it('leaves out the address field when the address is known', () => {
    expect(mountStep().find('input[type="email"]').exists()).toBe(false)
  })

  it('cannot be sent twice while the dialog is busy', () => {
    expect(mountStep({ busy: true }).get('.button-primary').attributes('disabled')).toBeDefined()
    expect(mountStep().get('.button-primary').attributes('disabled')).toBeUndefined()
  })
})
