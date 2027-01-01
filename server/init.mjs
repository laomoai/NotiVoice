import { writeFileSync } from 'node:fs'
import { token } from './store.mjs'
writeFileSync(
  new URL('.env', import.meta.url),
  'WEB_PASSWORD=' +
    token() +
    '\nMODEL_STORAGE_KEY=' +
    token() +
    '\nAPI_TOKEN=' +
    token() +
    '\nPUBLIC_ORIGIN=http://127.0.0.1:3418\n',
  { flag: 'wx', mode: 0o600 },
)
console.log('已生成 server/.env，登录密码保存在 WEB_PASSWORD。')
