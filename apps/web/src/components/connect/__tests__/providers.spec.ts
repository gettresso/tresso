import { describe, expect, it } from 'vitest'
import { markKind, PICKER_ORDER } from '../providers'

describe('the mark of a provider', () => {
  it('is Google for Google, Microsoft for Outlook and Microsoft 365, and the mail icon for every other server', () => {
    expect(Object.fromEntries(PICKER_ORDER.map((choice) => [choice, markKind(choice)]))).toEqual({
      google: 'google',
      outlook: 'microsoft',
      m365: 'microsoft',
      icloud: 'mail',
      yahoo: 'mail',
      exchange: 'mail',
      manual: 'mail',
    })
  })
})
