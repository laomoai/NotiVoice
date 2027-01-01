import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { sessions } from '../sessions.mjs'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { identity, normalizeEmail, verifyPassword } from '../identity.mjs'

const origin = 'https://test.invalid'
const password = randomUUID()
const google = { clientId: 'fixture', clientSecret: randomUUID() }
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')
const signed = (payload, header = {}) => {
  const input =
    encode({ alg: 'RS256', kid: 'first', ...header }) + '.' + encode(payload)
  return (
    input +
    '.' +
    sign('sha256', Buffer.from(input), privateKey).toString('base64url')
  )
}

function fixture(email = 'owner@gmail.com') {
  let clock = 1700000000000
  const calls = []
  const testState = {
    kid: 'first',
    jwt: '',
    fail: false,
    advance(ms) {
      clock += ms
    },
    calls,
    token(params, changes = {}, header = {}) {
      this.jwt = signed(
        {
          sub: '123',
          iss: 'https://accounts.google.com',
          aud: google.clientId,
          email,
          email_verified: true,
          exp: clock / 1000 + 3600,
          iat: clock / 1000,
          nonce: params.get('nonce'),
          ...changes,
        },
        header,
      )
    },
  }
  testState.options = {
    origin,
    password,
    email,
    google,
    now: () => clock,
    request: async (url, init) => {
      calls.push({ url, init })
      if (testState.fail) throw Error('offline')
      if (url === 'https://oauth2.googleapis.com/token')
        return Response.json({ id_token: testState.jwt })
      if (url !== 'https://www.googleapis.com/oauth2/v3/certs')
        throw Error('Unexpected host')
      return Response.json(
        {
          keys: [
            {
              ...publicKey.export({ format: 'jwk' }),
              kid: testState.kid,
              use: 'sig',
              alg: 'RS256',
            },
          ],
        },
        { headers: { 'cache-control': 'public, max-age=60' } },
      )
    },
  }
  testState.auth = identity(testState.options)
  testState.start = () => {
    const { url, state } = testState.auth.start()
    const params = new URL(url).searchParams
    return {
      params,
      url,
      callback: { state, cookieState: state, code: 'one-time' },
    }
  }
  return testState
}

test('实例所有者邮箱与密码同时匹配，无 Google 配置时关闭入口', async () => {
  const auth = identity({ origin, email: ' Owner@Example.Invalid ', password })
  assert.equal(auth.email, 'owner@example.invalid')
  assert.equal(auth.verify({ email: 'OWNER@example.invalid', password }), true)
  for (const body of [
    null,
    {},
    { password },
    { password, email: 'other@example.invalid' },
    { email: auth.email, password: password + ' ' },
  ])
    assert.equal(auth.verify(body), false)
  assert.equal(verifyPassword(undefined, password), false)
  for (const value of [
    '',
    'invalid',
    'a@.com',
    'a@@b.com',
    'x @b.co',
    'x@b-.com',
    {},
    2,
  ])
    assert.equal(normalizeEmail(value), '')
  assert.equal(auth.google, false)
  assert.equal(auth.start(), null)
  assert.equal(await auth.finish({}), false)
  assert.throws(() =>
    identity({
      origin,
      email: auth.email,
      password,
      google: { clientId: 'alone' },
    }),
  )
})

test('Google 授权码与会话及 PKCE 绑定，且成功或失败仅可消费一次', async () => {
  const f = fixture()
  const { params, url, callback } = f.start()
  assert.equal(new URL(url).origin, 'https://accounts.google.com')
  assert.equal(params.get('state'), callback.state)
  assert.equal(params.get('scope'), 'openid email')
  assert.equal(params.get('redirect_uri'), origin + '/auth/google/callback')
  assert.equal(params.get('code_challenge_method'), 'S256')
  assert(!url.includes(google.clientSecret))
  assert(!url.includes('owner'))
  assert.equal(
    await f.auth.finish({ ...callback, cookieState: 'wrong' }),
    false,
  )
  assert.equal(f.calls.length, 0)
  f.token(params)
  const results = await Promise.all([
    f.auth.finish(callback),
    f.auth.finish(callback),
  ])
  assert.deepEqual(results, [true, false])
  assert.equal(f.calls.length, 2)
  const exchange = f.calls[0].init
  assert.equal(exchange.method, 'POST')
  assert.equal(exchange.redirect, 'error')
  assert.equal(exchange.body.get('client_secret'), google.clientSecret)
  assert.equal(exchange.body.get('redirect_uri'), params.get('redirect_uri'))
  assert.equal(
    createHash('sha256')
      .update(exchange.body.get('code_verifier'))
      .digest('base64url'),
    params.get('code_challenge'),
  )
  const next = f.start()
  assert.equal(
    await f.auth.finish(next.callback),
    false,
    '旧 ID token 不属于新回调',
  )
  f.token(next.params)
  assert.equal(await f.auth.finish(next.callback), false, '失败的回调已失效')
  const offline = f.start()
  f.fail = true
  assert.equal(await f.auth.finish(offline.callback), false)
  f.fail = false
  assert.equal(await f.auth.finish(offline.callback), false)
})

test('错误账号、非法签发者、过期和伪造签名均拒绝', async () => {
  const f = fixture()
  for (const changes of [
    { email: 'stranger@gmail.com' },
    { email_verified: false },
    { email_verified: 'false' },
    { aud: 'other' },
    { azp: 'other' },
    { iss: 'https://untrusted.invalid' },
    { nonce: 'wrong' },
    { sub: '' },
    { iat: 1700000200 },
    { nbf: 1700000030 },
    { exp: 1700000000 },
  ]) {
    const { params, callback } = f.start()
    f.token(params, changes)
    assert.equal(await f.auth.finish(callback), false, JSON.stringify(changes))
  }
  const bad = f.start()
  f.token(bad.params)
  f.jwt = f.jwt.slice(0, f.jwt.lastIndexOf('.') + 1) + 'AA'
  assert.equal(await f.auth.finish(bad.callback), false)
  const none = f.start()
  f.token(none.params, {}, { alg: 'none' })
  assert.equal(await f.auth.finish(none.callback), false)
  const expired = f.start()
  f.advance(300000)
  const before = f.calls.length
  assert.equal(await f.auth.finish(expired.callback), false)
  assert.equal(f.calls.length, before)
})

test('Google 不负责托管的外部邮箱须使用密码，受管邮箱支持密钥轮换', async () => {
  const f = fixture('owner@example.invalid')
  const untrusted = f.start()
  f.token(untrusted.params)
  assert.equal(await f.auth.finish(untrusted.callback), false)
  for (const kid of ['first', 'second', 'second']) {
    const next = f.start()
    f.kid = kid
    f.token(next.params, { hd: 'example.invalid' }, { kid })
    assert.equal(await f.auth.finish(next.callback), true)
  }
  assert.equal(f.calls.filter((c) => c.url.endsWith('/certs')).length, 2)
})

test('Google 成功回调换新会话、清除临时 Cookie，旧会话及授权码失效', async (t) => {
  const f = fixture()
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const loggedOut = []
  const accounts = sessions(db, f.options, (sid) => loggedOut.push(sid))
  const original = accounts.login({ email: f.options.email, password })
  const previous = accounts.sid({ headers: { cookie: original } })
  assert(accounts.valid(previous))
  async function route(path, cookie) {
    let result
    await accounts.googleRoute(
      { headers: { cookie } },
      {
        writeHead(status, headers) {
          assert.equal(status, 303)
          result = headers
        },
        end() {},
      },
      new URL(path, origin),
      previous,
    )
    return result
  }
  const start = await route('/auth/google', original)
  const params = new URL(start.Location).searchParams
  const stateCookie = start['Set-Cookie'][0]
  assert(stateCookie.includes(params.get('state')))
  for (const attribute of ['HttpOnly', 'SameSite=Lax', 'Secure', 'Max-Age=300'])
    assert(stateCookie.includes(attribute))
  const now = Math.floor(Date.now() / 1000)
  f.token(params, { iat: now, exp: now + 60 })
  const redirect =
    '/auth/google/callback?code=fixture&state=' + params.get('state')
  const finish = await route(redirect, stateCookie)
  assert.equal(finish.Location, '/')
  assert(finish['Set-Cookie'][0].includes('Max-Age=0'))
  const next = accounts.sid({ headers: { cookie: finish['Set-Cookie'][1] } })
  assert(accounts.valid(next))
  assert(!accounts.valid(previous))
  assert.deepEqual(loggedOut, [previous])
  const replay = await route(redirect, stateCookie)
  assert.equal(replay.Location, '/?login=failed')
  assert.equal(replay['Set-Cookie'].length, 1)
})
