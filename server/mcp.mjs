// Stateless Streamable HTTP. No resource, prompt or read access.
import {repeatedVoiceSelector} from './speech.mjs'
import {isVoiceSlot} from './voice-catalog.mjs'
import {runtimeVersion} from './version.mjs'
export async function mcp({ raw, send, app, deliver, catalog, credentialMatch=()=>false }) {
  let body
  try {
    body = JSON.parse(raw)
  } catch {
    return send(400, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    })
  }
  if(credentialMatch(body))return send(422,{jsonrpc:'2.0',id:null,error:{code:-32602,message:'Private content rejected'}})
  const id = body?.id
  const error = (code, message) =>
    send(200, { jsonrpc: '2.0', id: id ?? null, error: { code, message } })
  const result = (value) => send(200, { jsonrpc: '2.0', id, result: value })
  if (
    body?.jsonrpc !== '2.0' ||
    typeof body.method !== 'string' ||
    (id !== undefined && !['number', 'string'].includes(typeof id))
  )
    return error(-32600, 'Invalid Request')
  if (id === undefined) return send(202, null)
  if (body.method === 'initialize') {
    const requested = body.params?.protocolVersion
    return result({
      protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(
        requested,
      )
        ? requested
        : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'NotiVoice', version: runtimeVersion.version },
    })
  }
  if (body.method === 'ping') return result({})
  if (body.method === 'tools/list')
    return result({
      tools: [
        {
          name: 'notify',
          description:
            '发送一条任务结果通知到已授权的 NotiVoice。请勿发送凭证。',
          inputSchema: {
            type: 'object',
            required: ['text'],
            properties: {
              text: { type: 'string', minLength: 1, maxLength: 1000 },
              event_id: { type: 'string', minLength: 1, maxLength: 128 },
              voice: { type: 'integer', enum: catalog.read().entries.filter(x=>x.available).map(x=>x.slot), description: '本条通知音色；省略使用'+(catalog.read().mode==='catalog'?'统一默认值':'迁移前连接默认值') },
            },
            additionalProperties: false,
          },
        },
      ],
    })
  if (body.method !== 'tools/call') return error(-32601, 'Method not found')
  const args = body.params?.arguments
  if (
    repeatedVoiceSelector(raw) ||
    body.params?.name !== 'notify' ||
    typeof args?.text !== 'string' ||
    !args.text.trim() ||
    args.text.length > 1000 ||
    Object.keys(args).some((k) => !['text', 'event_id', 'voice'].includes(k)) ||
    (args.event_id !== undefined &&
      (typeof args.event_id !== 'string' || !args.event_id.trim() || args.event_id.length > 128)) ||
    (Object.hasOwn(args,'voice') && !isVoiceSlot(args.voice))
  )
    return error(-32602, 'Invalid params')
  const receipt = await deliver(app, {
    text: args.text.trim(),
    externalId: args.event_id,
    voice: args.voice,
  })
  if(receipt.error==='invalid_voice')return error(-32602,'Invalid voice selector')
  return result({
    isError: !receipt.ok,
    ...(receipt.ok ? {structuredContent:{id:receipt.id,seq:receipt.seq,voice_slot:receipt.voice_slot,duplicate:!!receipt.duplicate}} : {}),
    content: [
      {
        type: 'text',
        text: receipt.ok
          ? receipt.duplicate
            ? '已收到过此通知'
            : '已接收通知'
          : '通知未接收，请检查来源状态或内容长度',
      },
    ],
  })
}
