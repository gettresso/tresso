import { retryAfterMs } from '@tresso/core'

/** A failed API request, with what the API said about it (RFC 9457 problem details and validation violations). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Messages per field path, e.g. "imap.host". */
    readonly violations: Record<string, string> = {},
    /** How long the server asked to wait before trying again (Retry-After), in ms; null when it did not say. */
    readonly retryAfterMs: number | null = null,
    /** The problem's `code` when the body named one (the chat endpoints' `not_the_relay`, say); null otherwise. */
    readonly code: string | null = null,
    /**
     * The server's own words for the failure: the body's non-empty `detail`, else its non-empty `title`; null when the
     * server gave neither, so `message` holds a sentence of our own (or one a caller chose).
     */
    readonly serverMessage: string | null = null,
  ) {
    super(message)
    this.name = 'ApiError'
  }

  static async fromResponse(path: string, response: Response): Promise<ApiError> {
    let detail: string | null = null
    let serverMessage: string | null = null
    let code: string | null = null
    const violations: Record<string, string> = {}
    try {
      const body = (await response.json()) as { detail?: unknown; title?: unknown; violations?: unknown; code?: unknown }
      detail = typeof body.detail === 'string' ? body.detail : typeof body.title === 'string' ? body.title : null
      serverMessage = nonEmpty(body.detail) ?? nonEmpty(body.title)
      code = typeof body.code === 'string' ? body.code : null
      if (Array.isArray(body.violations)) {
        for (const violation of body.violations as { propertyPath?: unknown; message?: unknown }[]) {
          if (typeof violation.propertyPath === 'string' && typeof violation.message === 'string' && !(violation.propertyPath in violations)) {
            violations[violation.propertyPath] = violation.message
          }
        }
      }
    } catch {
      // Not JSON: keep the generic message.
    }

    return new ApiError(response.status, detail ?? `Request to ${path} failed (${response.status}).`, violations, retryAfterMs(response.headers.get('Retry-After')), code, serverMessage)
  }
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * What the server itself said about a failed request, or null when it said nothing (or the failure never reached it).
 *
 * A server error (status 500 or above) counts as saying nothing: in production API Platform replaces the detail of
 * every 5xx answer with the status text ("Internal Server Error", "Service Unavailable"), so passing it on would put
 * that phrase in a sentence for people. Callers then fall back to their own plain sentence.
 */
export function serverSaid(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status >= 500) return null
  return error.serverMessage
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
