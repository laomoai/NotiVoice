import { get } from 'node:http'
get(
  'http://127.0.0.1:3418/healthz',
  { headers: { host: new URL(process.env.PUBLIC_ORIGIN).host } },
  (response) => {
    response.resume()
    process.exitCode = response.statusCode === 200 ? 0 : 1
  },
).on('error', () => {
  process.exitCode = 1
})
