import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto'

const digest = (value) => createHash('sha256').update(value).digest()
const random = () => randomBytes(32).toString('base64url')
const callbackLifetime = 300_000

export function normalizeEmail(value) {
  if (typeof value !== 'string') return ''
  const email = value.trim().toLowerCase()
  if (email.length > 254 || /[\s\x00-\x1f\x7f]/u.test(email)) return ''
  const [name, domain, ...extra] = email.split('@')
  if (!name || name.length > 64 || !domain?.includes('.') || extra.length)
    return ''
  if (name.startsWith('.') || name.endsWith('.') || name.includes('..'))
    return ''
  if (
    !domain
      .split('.')
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return ''
  return email
}

export function verifyPassword(value, expected) {
  return (
    typeof value === 'string' &&
    typeof expected === 'string' &&
    expected.length > 0 &&
    timingSafeEqual(digest(value), digest(expected))
  )
}

// Pin Google's providers. Never fetch a URL supplied by a callback or a JWT.
const authorizeURL = 'https://accounts.google.com/o/oauth2/v2/auth'
const tokenURL = 'https://oauth2.googleapis.com/token'
const certsURL = 'https://www.googleapis.com/oauth2/v3/certs'
const requestOptions = () => ({
  redirect: 'error',
  signal: AbortSignal.timeout(8000),
})

function googleKeys(request, now) {
  let keys = new Map()
  let freshUntil = 0
  let inFlight
  async function refresh() {
    const response = await request(certsURL, requestOptions())
    if (!response.ok) throw Error('google_keys_unavailable')
    const data = await response.json()
    const next = new Map()
    for (const jwk of data.keys) {
      if (
        jwk.kty === 'RSA' &&
        jwk.use === 'sig' &&
        jwk.alg === 'RS256' &&
        jwk.kid
      ) {
        next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }))
      }
    }
    const lifetime = Number(
      /\bmax-age=(\d+)/i.exec(response.headers.get('cache-control'))?.[1] ?? 0,
    )
    const age = Number(response.headers.get('age') || 0)
    freshUntil = now() + 1000 * Math.max(0, Math.min(86400, lifetime - age))
    keys = next
  }
  return async (kid) => {
    if (freshUntil <= now() || !keys.has(kid)) {
      inFlight ??= refresh().finally(() => {
        inFlight = undefined
      })
      await inFlight
    }
    return keys.get(kid)
  }
}

async function authorizeOwner(
  jwt,
  { nonce, clientId, email, signingKey, now },
) {
  if (typeof jwt !== 'string' || jwt.length > 16384) return false
  const pieces = jwt.split('.')
  if (pieces.length !== 3 || !pieces.every((p) => /^[a-zA-Z0-9_-]+$/.test(p)))
    return false
  const [header, payload, signature] = pieces
  const meta = JSON.parse(Buffer.from(header, 'base64url'))
  if (
    meta.alg !== 'RS256' ||
    typeof meta.kid !== 'string' ||
    !meta.kid ||
    meta.crit
  )
    return false
  const key = await signingKey(meta.kid)
  if (
    !key ||
    !verifySignature(
      'RSA-SHA256',
      Buffer.from(header + '.' + payload),
      key,
      Buffer.from(signature, 'base64url'),
    )
  )
    return false
  const claims = JSON.parse(Buffer.from(payload, 'base64url'))
  const seconds = now() / 1000
  if (
    !['accounts.google.com', 'https://accounts.google.com'].includes(
      claims.iss,
    ) ||
    claims.aud !== clientId ||
    (claims.azp !== undefined && claims.azp !== clientId) ||
    typeof claims.sub !== 'string' ||
    !claims.sub ||
    claims.nonce !== nonce ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp <= seconds ||
    !Number.isSafeInteger(claims.iat) ||
    claims.iat > seconds + 60 ||
    (claims.nbf !== undefined &&
      (!Number.isSafeInteger(claims.nbf) || claims.nbf > seconds))
  )
    return false
  // https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
  // Google cannot vouch for continued ownership of arbitrary third-party mailboxes.
  return (
    claims.email_verified === true &&
    normalizeEmail(claims.email) === email &&
    (email.endsWith('@gmail.com') ||
      (typeof claims.hd === 'string' && !!claims.hd.trim()))
  )
}

export function identity({
  origin,
  email,
  password,
  google,
  request = fetch,
  now = Date.now,
}) {
  const owner = normalizeEmail(email)
  if (!owner) throw Error('请设置有效的所有者邮箱')
  const clientId = google?.clientId?.trim()
  const clientSecret = google?.clientSecret?.trim()
  if (!!clientId !== !!clientSecret)
    throw Error('Google 客户端 ID 和密钥必须同时设置')
  const enabled = !!clientId
  const redirect = origin + '/auth/google/callback'
  const pending = new Map()
  const signingKey = googleKeys(request, now)

  return {
    email: owner,
    google: enabled,
    verify(body) {
      return (
        verifyPassword(body?.password, password) &&
        normalizeEmail(body?.email) === owner
      )
    },
    start() {
      if (!enabled) return null
      const startTime = now()
      for (const [state, entry] of pending)
        if (entry.expires <= startTime) pending.delete(state)
      if (pending.size >= 128) return null
      const state = random(),
        nonce = random(),
        verifier = random()
      pending.set(state, {
        nonce,
        verifier,
        expires: startTime + callbackLifetime,
      })
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: 'code',
        scope: 'openid email',
        prompt: 'select_account',
        state,
        nonce,
        code_challenge: digest(verifier).toString('base64url'),
        code_challenge_method: 'S256',
      })
      return { url: authorizeURL + '?' + params, state }
    },
    async finish({ code, state, cookieState } = {}) {
      if (!enabled || !state || state !== cookieState) return false
      const entry = pending.get(state)
      // Consume before network I/O, including provider cancellation or failure.
      pending.delete(state)
      if (
        !entry ||
        entry.expires <= now() ||
        typeof code !== 'string' ||
        !code ||
        code.length > 4096
      )
        return false
      try {
        const result = await request(tokenURL, {
          ...requestOptions(),
          method: 'POST',
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirect,
            grant_type: 'authorization_code',
            code_verifier: entry.verifier,
          }),
        })
        if (!result.ok) return false
        const token = await result.json()
        const approved = await authorizeOwner(token.id_token, {
          nonce: entry.nonce,
          clientId,
          email: owner,
          signingKey,
          now,
        })
        return approved && now() < entry.expires
      } catch {
        // No ID tokens, provider messages or authorization codes in logs or errors.
        return false
      }
    },
  }
}
