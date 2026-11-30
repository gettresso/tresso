import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ConnectChecks from '../ConnectChecks.vue'

const LABELS = ['Signing in to imap.fastmail.com', 'Checking that Tresso can send mail', 'Finding your folders']

function lines(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('ol.checks > li').map((line) => ({
    state: ['done', 'running', 'pending'].find((name) => line.classes().includes(name)),
    label: line.get('.label').text(),
    said: line.get('.visually-hidden').text(),
    mark: line.find('.tick').exists() ? 'tick' : line.find('.spin').exists() ? 'spinner' : line.find('.dot').exists() ? 'dot' : 'none',
  }))
}

describe('ConnectChecks', () => {
  it('draws one mark per line: done ticked, the running one with the spinner, the rest waiting', () => {
    const wrapper = mount(ConnectChecks, { props: { labels: LABELS, stage: 1 } })

    expect(lines(wrapper)).toEqual([
      { state: 'done', label: 'Signing in to imap.fastmail.com', said: '(done)', mark: 'tick' },
      { state: 'running', label: 'Checking that Tresso can send mail', said: '(in progress)', mark: 'spinner' },
      { state: 'pending', label: 'Finding your folders', said: '(waiting)', mark: 'dot' },
    ])
    // The marks are drawings only; the words next to them say the state.
    for (const mark of wrapper.findAll('.mark')) expect(mark.attributes('aria-hidden')).toBe('true')
    // A calm list, no pills or badges.
    expect(wrapper.find('.pill').exists()).toBe(false)
  })

  it('ticks every line once all are done', () => {
    const wrapper = mount(ConnectChecks, { props: { labels: LABELS, stage: 3 } })
    expect(lines(wrapper).map((line) => line.mark)).toEqual(['tick', 'tick', 'tick'])
  })

  it('says nothing when it appears, then each line that starts running, once and politely', async () => {
    const wrapper = mount(ConnectChecks, { props: { labels: LABELS, stage: 0 } })
    const status = wrapper.get('[role="status"]')
    expect(wrapper.findAll('[role="status"]')).toHaveLength(1)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(status.text()).toBe('')

    await wrapper.setProps({ stage: 1 })
    expect(status.text()).toBe('Checking that Tresso can send mail')
    await wrapper.setProps({ stage: 2 })
    expect(status.text()).toBe('Finding your folders')
    // All done: the dialog goes on to the next step, which says what happened.
    await wrapper.setProps({ stage: 3 })
    expect(status.text()).toBe('')
  })
})
