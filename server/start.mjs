import { service } from './http.mjs'
process.umask(0o077)
const {
  PUBLIC_ORIGIN = 'http://127.0.0.1:3418',
  WEB_PASSWORD,
  API_TOKEN,
  WEBHOOK_TOKEN,
  OPENMARKET_APP_ID,
  DB_PATH = 'notivoice.sqlite',
  HOST = '127.0.0.1',
  PORT = '3418',
} = process.env
const server = service({
  origin: PUBLIC_ORIGIN,
  password: WEB_PASSWORD,
  email: process.env.OWNER_EMAIL,
  google: {clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET},
  apiToken: API_TOKEN,
  webhookToken: WEBHOOK_TOKEN,
  openMarketAppId: OPENMARKET_APP_ID,
  path: DB_PATH,
  retention: Number(process.env.RETENTION_DAYS || 0),
  ai: {
    storageKey: process.env.MODEL_STORAGE_KEY,
    url: process.env.AI_URL || undefined,
    key: process.env.AI_KEY,
    model: process.env.AI_MODEL,
    profileManagementDisabled:process.env.AI_PROFILE_MANAGEMENT_DISABLED==='1',
  },
  publicCapabilities:{mcp:process.env.PUBLIC_MCP_ENABLED==='1',mcpVerified:process.env.PUBLIC_MCP_VERIFIED==='1'},
}).listen(Number(PORT), HOST, () => console.log('NotiVoice', PUBLIC_ORIGIN))

for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () => {
    server.close()
    setTimeout(() => process.exit(1), 12000).unref()
  })
