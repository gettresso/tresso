import { describe, expect, it } from 'vitest'
import { ApiError, serverSaid } from '@/api/errors'

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/problem+json', ...headers } })
}

describe('ApiError.fromResponse', () => {
  it('keeps the detail as the server message when the body has one', async () => {
    const error = await ApiError.fromResponse('/accounts', jsonResponse(422, { title: 'Unprocessable Entity', detail: 'The password is wrong.' }))

    expect(error.message).toBe('The password is wrong.')
    expect(error.serverMessage).toBe('The password is wrong.')
    expect(error.status).toBe(422)
  })

  it('falls back to the title when the body has no detail', async () => {
    const error = await ApiError.fromResponse('/accounts', jsonResponse(403, { title: 'Access Denied' }))

    expect(error.message).toBe('Access Denied')
    expect(error.serverMessage).toBe('Access Denied')
  })

  it('has no server message when the body names neither, and keeps our own sentence', async () => {
    const error = await ApiError.fromResponse('/accounts', jsonResponse(500, { code: 'boom' }))

    expect(error.message).toBe('Request to /accounts failed (500).')
    expect(error.serverMessage).toBeNull()
    expect(error.code).toBe('boom')
  })

  it('treats an empty detail as no detail and uses a non-empty title', async () => {
    const error = await ApiError.fromResponse('/accounts', jsonResponse(400, { detail: '', title: 'Bad Request' }))

    expect(error.message).toBe('')
    expect(error.serverMessage).toBe('Bad Request')
  })

  it('has no server message when both detail and title are empty or blank', async () => {
    const error = await ApiError.fromResponse('/accounts', jsonResponse(400, { detail: '', title: '  ' }))

    expect(error.message).toBe('')
    expect(error.serverMessage).toBeNull()
  })

  it('ignores a detail or title that is not a string', async () => {
    const error = await ApiError.fromResponse('/accounts', jsonResponse(400, { detail: 42, title: ['x'] }))

    expect(error.message).toBe('Request to /accounts failed (400).')
    expect(error.serverMessage).toBeNull()
  })

  it('has no server message when the body is not JSON', async () => {
    const error = await ApiError.fromResponse('/accounts', new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'Retry-After': '3' } }))

    expect(error.message).toBe('Request to /accounts failed (502).')
    expect(error.serverMessage).toBeNull()
    expect(error.retryAfterMs).toBe(3000)
    expect(error.violations).toEqual({})
  })
})

describe('ApiError constructor', () => {
  it('has no server message unless one is passed', () => {
    expect(new ApiError(401, 'Not signed in.').serverMessage).toBeNull()
    expect(new ApiError(422, 'Too long.', {}, null, null, 'The notes are too long.').serverMessage).toBe('The notes are too long.')
  })
})

describe('serverSaid', () => {
  it('returns the server message of an ApiError', async () => {
    expect(serverSaid(await ApiError.fromResponse('/accounts', jsonResponse(422, { detail: 'The password is wrong.' })))).toBe('The password is wrong.')
  })

  it('returns the words of every 4xx answer', async () => {
    for (const status of [400, 403, 404, 409, 422, 429, 499]) {
      expect(serverSaid(await ApiError.fromResponse('/accounts', jsonResponse(status, { detail: 'Too many connection checks.' })))).toBe('Too many connection checks.')
    }
  })

  it('returns null for a server crash as production answers it, so the caller says its own sentence', async () => {
    const error = await ApiError.fromResponse('/accounts', jsonResponse(500, { type: '/errors/500', title: 'Internal Server Error', status: 500, detail: 'Internal Server Error' }))

    expect(error.serverMessage).toBe('Internal Server Error')
    expect(serverSaid(error)).toBeNull()
  })

  it('returns null for any answer of 500 or above, even one with a detail', async () => {
    expect(serverSaid(await ApiError.fromResponse('/accounts', jsonResponse(503, { title: 'Service Unavailable', detail: 'Planning is paused for maintenance.' })))).toBeNull()
    expect(serverSaid(await ApiError.fromResponse('/accounts', jsonResponse(502, { detail: 'Bad gateway' })))).toBeNull()
    expect(serverSaid(new ApiError(500, 'Boom.', {}, null, null, 'Boom.'))).toBeNull()
  })

  it('returns null for an ApiError the server gave no words for', async () => {
    expect(serverSaid(await ApiError.fromResponse('/accounts', jsonResponse(500, {})))).toBeNull()
  })

  it('returns null for an Error that is not an ApiError', () => {
    expect(serverSaid(new TypeError('Failed to fetch'))).toBeNull()
  })

  it('returns null for a thrown string', () => {
    expect(serverSaid('Something went wrong')).toBeNull()
  })
})
