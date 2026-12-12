// backend/src/services/storeCatalog/http.js — chamadas HTTP das lojas (com tempo limite e erros em português).
const config = { pauseMs: 550, timeoutMs: 25000 };
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function fail(status, message) { return Object.assign(new Error(message), { status }); }

async function request(url, { method = 'GET', headers = {}, body, platform = 'a loja' } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch (e) {
    throw fail(502, `Não consegui falar com ${platform} (${e.name === 'TimeoutError' ? 'demorou demais' : e.message}).`);
  }
  let json = null;
  try { json = await res.json(); } catch { /* sem corpo JSON */ }
  if (res.status === 401 || res.status === 403) throw fail(400, `${platform} recusou o acesso. Confira as chaves e se a permissão de produtos (leitura e escrita) foi liberada.`);
  if (res.status === 429) throw fail(429, `${platform} pediu para desacelerar (limite de requisições). Tente de novo em instantes.`);
  if (!res.ok) {
    const detail = typeof json?.message === 'string' ? json.message : typeof json?.description === 'string' ? json.description : '';
    throw fail(502, `${platform} respondeu erro ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}.`);
  }
  return { json, headers: res.headers };
}

const toCents = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const fromCents = (c) => (c / 100).toFixed(2);
const stripHtml = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const pick = (v) => (v && typeof v === 'object' ? v.pt || v.es || v.en || Object.values(v)[0] || '' : v || '');

module.exports = { config, sleep, request, fail, toCents, fromCents, stripHtml, pick };
