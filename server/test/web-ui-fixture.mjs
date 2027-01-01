// Loopback-only in-memory service; all AI responses deterministic and no external requests.
import { service } from '../http.mjs'
const port = Number(process.argv[2])
const origin = 'http://127.0.0.1:' + port
const server = service({
  origin, email: 'owner@example.invalid',
  password: 'synthetic-password-fixture-only',
  apiToken: 'synthetic-api-fixture-only-not-real',
  path: ':memory:',
  ai: {
    url: 'https://example.invalid/ai',
    model: 'fixture-model', key: 'synthetic-key-fixture-only',
    request: async () => Response.json({ choices: [{ message: {content:'已完成通知任务'} }] }),
  },
})
server.listen(port, '127.0.0.1', () => console.log('ready'))
