const NOTE_KEYS = ['note', 'notes', 'custom_message', 'customMessage', 'alert_message', 'alertMessage', 'message', 'comment', 'description'];
const NEST_KEYS = ['alert', 'data', 'payload', 'event'];
const DELIVERY_KEYS = ['external_id', 'externalId'];

function voiceOf(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const raw = obj.voice ?? obj.voice_slot ?? obj.voiceSlot;
  if (raw == null || raw === '') return null;
  const n = Number(String(raw).replace('#', ''));
  return [1, 2, 3].includes(n) ? n : null;
}

function externalIdOf(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of DELIVERY_KEYS) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 128);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, 128);
  }
  return null;
}

function parseObjectString(s) {
  const t = String(s).trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return null;
  try {
    const v = JSON.parse(t);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* 备注是普通文本 */ }
  return null;
}

function mergeSpoken(inner, outer) {
  return {
    text: inner.text,
    voice: inner.voice ?? outer.voice,
    priority: inner.priority ?? outer.priority,
    externalId: inner.externalId || outer.externalId
  };
}

// 从 OpenMarket 的请求体里取出要朗读的文字。
// 备注可能是整个 body，也可能包在 note/message 里；备注本身还可以是一段 JSON。
export function extractSpoken(payload, depth = 0) {
  if (depth > 4 || payload == null) return null;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) return null;
    const inner = parseObjectString(trimmed);
    if (inner) return extractSpoken(inner, depth + 1);
    return { text: trimmed, voice: null, priority: null, externalId: null };
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) return null;

  const voice = voiceOf(payload);
  const priority = ['low', 'normal', 'high'].includes(payload.priority) ? payload.priority : null;
  const externalId = externalIdOf(payload);
  const outer = { voice, priority, externalId };

  for (const k of NOTE_KEYS) {
    const v = payload[k];
    if (typeof v === 'string' && v.trim()) {
      const inner = parseObjectString(v);
      if (inner) {
        const nested = extractSpoken(inner, depth + 1);
        if (nested?.text) return mergeSpoken(nested, outer);
      }
      return { text: v.trim(), voice, priority, externalId };
    }
    if (Array.isArray(v)) {
      const bits = v.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
      if (bits.length) return { text: bits.join(' '), voice, priority, externalId };
    }
    if (v && typeof v === 'object') {
      const nested = extractSpoken(v, depth + 1);
      if (nested?.text) return mergeSpoken(nested, outer);
    }
  }

  const content = typeof payload.content === 'string' ? payload.content.trim() : '';
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  const direct = content || title || text;
  if (direct) return { text: direct, voice, priority, externalId };

  for (const k of NEST_KEYS) {
    const v = payload[k];
    if (v && typeof v === 'object') {
      const nested = extractSpoken(v, depth + 1);
      if (nested?.text) return mergeSpoken(nested, outer);
    }
  }
  if (Array.isArray(payload.embeds)) {
    for (const item of payload.embeds) {
      const nested = extractSpoken(item, depth + 1);
      if (nested?.text) return mergeSpoken(nested, outer);
    }
  }

  const symbol = ['symbol', 'ticker', 'market', 'instrument', 'pair'].map(k => payload[k]).find(v => typeof v === 'string' && v.trim());
  const cond = ['condition', 'alert_name', 'alertName', 'action'].map(k => payload[k]).find(v => typeof v === 'string' && v.trim());
  const priceRaw = payload.price ?? payload.value ?? payload.close ?? payload.last;
  const price = (typeof priceRaw === 'number' || typeof priceRaw === 'string') && String(priceRaw).trim() ? String(priceRaw).trim() : '';
  const parts = [symbol && symbol.trim(), cond && cond.trim(), price].filter(Boolean);
  if (!parts.length) return null;
  return { text: parts.join(' '), voice, priority, externalId };
}
