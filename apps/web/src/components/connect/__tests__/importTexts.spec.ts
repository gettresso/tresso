import { describe, expect, it } from 'vitest'
import {
  appName,
  approveHint,
  assistantNotice,
  checkHint,
  leftOutPill,
  leftOutText,
  doneLine,
  doneTitle,
  expiredCounts,
  listTime,
  nextLabel,
  passwordGoesTo,
  passwordLabel,
  refusedHint,
  runLine,
  sentenceText,
  stoppedReason,
  stoppedTitle,
  summaryLine,
  unreachableHint,
  words,
  type Sentence,
} from '../importTexts'

/** A sentence as its parts: words as they are, free text marked. */
function parts(sentence: Sentence): string[] {
  return sentence.map((part) => (part.free ? `[${part.text}]` : part.text))
}

describe('the words of Add several accounts', () => {
  it('writes a time as the boards do', () => {
    expect(listTime('2026-10-21T10:12:00Z', 'UTC')).toBe('Wednesday 21 October at 10:12')
    expect(listTime('2026-10-20T08:05:00Z', 'Europe/Amsterdam')).toBe('Tuesday 20 October at 10:05')
  })

  it('counts in the singular and the plural', () => {
    expect(summaryLine(1, 17)).toBe('1 needs another try. 17 to go.')
    expect(summaryLine(2, 0)).toBe('2 need another try.')
    expect(expiredCounts(1, 1)).toBe('The 1 account you connected stays connected. The other one was not added.')
    expect(expiredCounts(12, 18)).toBe('The 12 accounts you connected stay connected. The other 18 were not added.')
    expect(expiredCounts(0, 3)).toBe('The 3 accounts were not added.')
    expect(expiredCounts(2, 0)).toBe('The 2 accounts you connected stay connected.')
  })

  it('counts only accounts the list added in the ending', () => {
    expect(doneTitle(3, 3, 0, 0)).toBe('All 3 accounts added')
    expect(doneTitle(1, 1, 0, 0)).toBe('1 account added')
    expect(doneTitle(2, 3, 0, 1)).toBe('2 accounts added')
    expect(doneTitle(27, 30, 3, 0)).toBe('27 accounts added')
    expect(doneTitle(0, 2, 1, 1)).toBe('No accounts added')
    expect(doneLine(27, 3)).toBe('3 were skipped. Mail for the new accounts is coming in, newest first.')
    expect(doneLine(0, 1)).toBe('1 was skipped.')
    expect(doneLine(2, 0)).toBe('Mail for the new accounts is coming in, newest first.')
  })

  it('says why the API left an address out', () => {
    const lookalike = { address: 'kim@gmaіl.com', reason: 'lookalike', message: '' } as const
    expect([leftOutPill(lookalike), leftOutText(lookalike)]).toEqual(['Not valid', 'This address uses letters that look like other letters. It is left out.'])
    expect(leftOutText({ address: 'kim@x', reason: 'invalid', message: '' })).toBe('This is not a valid address. It is left out unless you fix it.')
    expect(leftOutText({ address: 'kim', reason: 'invalid', message: '' })).toBe('There is no @ in this address. It is left out unless you fix it.')
    expect(leftOutText({ address: 'kim@x.example', reason: 'duplicate', message: '' })).toBe('It is added once.')
  })

  it('cuts an app name at 60 characters', () => {
    expect(appName('Claude')).toBe('Claude')
    expect(appName('y'.repeat(61))).toBe(`${'y'.repeat(60)}…`)
  })

  it('names where a password goes', () => {
    expect(sentenceText(passwordGoesTo('imap.a.example', 'smtp.a.example'))).toBe('Tresso uses this password only to sign in at imap.a.example and smtp.a.example.')
    expect(sentenceText(passwordGoesTo('mail.a.example', 'mail.a.example'))).toBe('Tresso uses this password only to sign in at mail.a.example.')
  })

  it('says a list was made with an access token, and by an app', () => {
    expect(sentenceText(assistantNotice('your access token "Script"', true))).toBe('This list was made with your access token "Script". Check the addresses before you sign in.')
    expect(sentenceText(assistantNotice('Claude'))).toBe('This list was made by Claude. Check the addresses before you sign in.')
  })

  describe('free text in a sentence, set apart from its words', () => {
    it("sets apart the app's name, cut at 60 characters, and nothing else of the notice", () => {
      expect(parts(assistantNotice('مساعد البريد (2)'))).toEqual(['This list was made by ', '[مساعد البريد (2)]', '. Check the addresses before you sign in.'])
      expect(parts(assistantNotice('Script', true))).toEqual(['This list was made with ', '[Script]', '. Check the addresses before you sign in.'])
      expect(parts(assistantNotice('y'.repeat(61)))[1]).toBe(`[${'y'.repeat(60)}…]`)
    })

    it('sets apart the address in Next and in Stopped at', () => {
      expect(parts(nextLabel('noor@contoso.example'))).toEqual(['Next: ', '[noor@contoso.example]'])
      expect(parts(stoppedTitle('noor@contoso.example'))).toEqual(['Stopped at ', '[noor@contoso.example]'])
    })

    it('sets apart the address a password is for, and each server it goes to', () => {
      expect(parts(passwordLabel('طلبات@studio.example'))).toEqual(['Password for ', '[طلبات@studio.example]'])
      expect(parts(passwordGoesTo('imap.a.example', 'smtp.a.example'))).toEqual(['Tresso uses this password only to sign in at ', '[imap.a.example]', ' and ', '[smtp.a.example]', '.'])
      expect(parts(passwordGoesTo('mail.a.example', 'mail.a.example'))).toEqual(['Tresso uses this password only to sign in at ', '[mail.a.example]', '.'])
    })

    it('sets apart each address in the run line, in all three of its shapes', () => {
      expect(parts(runLine('one', 'kim@gmail.example', null))).toEqual(['Signing in to ', '[kim@gmail.example]', '. Nothing else starts after it.'])
      expect(parts(runLine('all', 'orders@studio.example', null))).toEqual(['Signing in one after another. Now: ', '[orders@studio.example]', '.'])
      expect(parts(runLine('all', 'noor@contoso.example', 'kim@gmail.example'))).toEqual([
        'Signing in one after another. Now: ',
        '[noor@contoso.example]',
        '. Next: ',
        '[kim@gmail.example]',
        '. After each sign-in the next one starts by itself.',
      ])
    })

    it('sets apart the domain, the link and the server in the row hints, with the words of before', () => {
      expect(sentenceText(approveHint('noor@contoso.example', null))).toBe('The IT team of contoso.example has to approve Tresso first.')
      expect(parts(approveHint('noor@contoso.example', 'https://login.example/consent'))).toEqual(['The IT team of ', '[contoso.example]', ' has to approve Tresso first. Send them ', '[https://login.example/consent]'])
      expect(parts(refusedHint('orders@studio.example'))).toEqual(['[studio.example]', ' did not accept this password. Check that all of it was filled in.'])
      expect(parts(unreachableHint({ host: 'imap.studio.example', port: 993 }))).toEqual(['[imap.studio.example]', ' did not answer on port 993.'])
      const server = { host: 'imap.studio.example', port: 993 }
      expect([checkHint('certificate', server), checkHint('blocked', server), checkHint('failed', server), checkHint('unreachable', server)].map(sentenceText)).toEqual([
        'The security certificate of imap.studio.example could not be verified.',
        'Tresso does not connect to imap.studio.example: it is a private address.',
        'imap.studio.example did not answer like a mail server.',
        'imap.studio.example did not answer on port 993.',
      ])
      expect(parts(checkHint('blocked', server))).toEqual(['Tresso does not connect to ', '[imap.studio.example]', ': it is a private address.'])
    })

    it('sets apart the domain and the server in the stop reason, and keeps a message whole', () => {
      const row = { address: 'noor@contoso.example', provider: null, failure: null, check: null, error: null }
      expect(parts(stoppedReason({ ...row, state: 'approve' }))).toEqual(['The IT team of ', '[contoso.example]', ' has to approve Tresso first. Other addresses of ', '[contoso.example]', ' will stop here too.'])
      expect(parts(stoppedReason({ ...row, state: 'refused' }))).toEqual(['[contoso.example]', ' did not accept the password for this address.'])
      const host = 'imap.contoso.example'
      expect(
        (['certificate', 'blocked', 'failed', 'unreachable'] as const).map((problem) => sentenceText(stoppedReason({ ...row, state: 'unreachable', check: { problem, host } }))),
      ).toEqual([
        'The security certificate of imap.contoso.example could not be verified. Nothing was connected for this address.',
        'Tresso does not connect to imap.contoso.example: it is a private address. Nothing was connected for this address.',
        'imap.contoso.example did not answer like a mail server. Nothing was connected for this address.',
        'imap.contoso.example did not answer. Nothing was connected for this address.',
      ])
      // Without a check the domain is the server it names.
      expect(parts(stoppedReason({ ...row, state: 'unreachable' }))).toEqual(['[contoso.example]', ' did not answer. Nothing was connected for this address.'])
      // Words only: the page's own, a provider failure, and a message as a whole.
      expect(parts(stoppedReason({ ...row, state: 'cancelled' }))).toEqual(['Sign-in was cancelled. Nothing was connected for this address.'])
      expect(parts(stoppedReason({ ...row, state: 'failed' }))).toEqual(['Nothing was connected for this address.'])
      expect(parts(stoppedReason({ ...row, state: 'wrong', provider: 'google', failure: 'wrong_account' }))).toEqual(['You signed in with a different Google account than this one. Sign in again with the address of this account.'])
      expect(parts(stoppedReason({ ...row, state: 'refused', error: 'The sign-in came back signed out.' }))).toEqual(['The sign-in came back signed out.'])
    })

    it('keeps words whole and leaves empty parts out', () => {
      expect(words('')).toEqual([])
      expect(words('Nothing starts by itself.')).toEqual([{ text: 'Nothing starts by itself.', free: false }])
      expect(parts(nextLabel(''))).toEqual(['Next: '])
    })
  })
})
