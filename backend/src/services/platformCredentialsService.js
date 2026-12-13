// backend/src/services/platformCredentialsService.js
//
// Cofre da plataforma (Administração > Integrações e arquivos). Três tipos de item:
//  - token: chave/segredo pedido por marketplaces e integrações (ex.: NUVEMSHOP_CLIENT_SECRET). Fica criptografado.
//           O sistema usa o valor do painel quando a variável não existe no .env (o .env sempre tem prioridade).
//  - file:  arquivo de verificação servido publicamente num caminho (ex.: /google123abc.html, /.well-known/xyz.txt).
//  - meta:  <meta name="..." content="..."> inserida no <head> da página inicial (verificação de domínio da Meta, Google...).
// Itens desabilitados não têm efeito nenhum.
const path = require('path');
const prisma = require('../config/db');
const { encrypt, decrypt } = require('./crypto/settingsCrypto');

const MAX_FILE_BYTES = 1_400_000;
const KIND_LABEL = { token: 'Token / chave', file: 'Arquivo público', meta: 'Meta tag' };
const RESERVED = ['/api', '/uploads', '/nfe-app', '/assets', '/socket.io', '/suporte', '/login', '/registrar', '/index.html', '/sw.js', '/manifest.webmanifest', '/workbox'];
const MIMES = { '.txt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf', '.js': 'text/javascript; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };
const fail = (status, message) => Object.assign(new Error(message), { status });

// ---- cache em memória (leitura síncrona nas rotas e no .env fallback) ----
const cache = { tokens: new Map(), files: new Map(), metas: [] };

async function load() {
  const rows = await prisma.platformCredential.findMany({ where: { enabled: true } });
  const next = { tokens: new Map(), files: new Map(), metas: [] };
  for (const r of rows) {
    try {
      if (r.kind === 'token') next.tokens.set(r.key, decrypt(r.valueEnc));
      else if (r.kind === 'file') next.files.set(r.publicPath, { mime: r.mime || 'application/octet-stream', buf: Buffer.from(decrypt(r.valueEnc), 'base64') });
      else if (r.kind === 'meta') next.metas.push({ name: r.key.replace(/^meta:/, ''), content: decrypt(r.valueEnc) });
    } catch (e) { console.warn(`Cofre: não consegui ler o item "${r.key}": ${e.message}`); }
  }
  cache.tokens = next.tokens; cache.files = next.files; cache.metas = next.metas;
}

/** Valor de um token do cofre (ou '' se não existir/estiver desabilitado). */
const get = (key) => cache.tokens.get(key) || '';
/** .env primeiro; se estiver vazio, usa o cofre. */
const envOrVault = (envValue, key) => envValue || get(key);

const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function metaTagsHtml() {
  return cache.metas.map((m) => `<meta name="${escAttr(m.name)}" content="${escAttr(m.content)}">`).join('\n    ');
}
function injectIntoHtml(html) {
  const tags = metaTagsHtml();
  return tags ? String(html).replace('</head>', `    ${tags}\n  </head>`) : html;
}

function publicFileMiddleware(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const f = cache.files.get(req.path);
  if (!f) return next();
  res.set({ 'Content-Type': f.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
  return res.send(f.buf);
}

// ---- validação ----
function normPublicPath(p) {
  let v = String(p || '').trim();
  if (!v.startsWith('/')) v = `/${v}`;
  if (!/^\/[A-Za-z0-9._\-/]{1,180}$/.test(v) || v.includes('..') || v.includes('//') || v.endsWith('/')) {
    throw fail(400, 'Caminho inválido. Use letras, números, ponto, hífen e barras, por exemplo /google123abc.html ou /.well-known/arquivo.txt.');
  }
  const low = v.toLowerCase();
  if (RESERVED.some((r) => low === r || low.startsWith(`${r}/`))) throw fail(400, 'Esse caminho é usado pelo próprio sistema. Escolha outro.');
  return v;
}

const publicView = (r, { includeValue = false } = {}) => {
  let preview = '';
  try {
    if (r.kind !== 'file' && r.valueEnc) { const v = decrypt(r.valueEnc); preview = includeValue ? v : `${'•'.repeat(Math.min(8, v.length))}${v.slice(-4)}`; }
  } catch { preview = '(ilegível)'; }
  return {
    id: r.id, kind: r.kind, kindLabel: KIND_LABEL[r.kind], key: r.key, label: r.label, publicPath: r.publicPath, mime: r.mime,
    notes: r.notes, enabled: r.enabled, preview, updatedAt: r.updatedAt, inEnv: r.kind === 'token' ? Boolean(process.env[r.key]) : false
  };
};

async function list() {
  const rows = await prisma.platformCredential.findMany({ orderBy: [{ kind: 'asc' }, { key: 'asc' }] });
  return rows.map((r) => publicView(r));
}

async function save(input, id) {
  const kind = String(input.kind || '');
  if (!KIND_LABEL[kind]) throw fail(400, 'Tipo inválido.');
  const label = String(input.label || '').trim().slice(0, 100);
  const notes = String(input.notes || '').trim().slice(0, 1000) || null;
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
  const existing = id ? await prisma.platformCredential.findUnique({ where: { id } }) : null;
  if (id && !existing) throw fail(404, 'Item não encontrado.');
  const data = { kind, label: label || 'Sem nome', notes, enabled };
  const value = input.value === undefined || input.value === '' ? null : String(input.value);

  if (kind === 'token') {
    const key = String(input.key || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(key)) throw fail(400, 'O nome da chave deve ter letras maiúsculas, números e _ (ex.: NUVEMSHOP_CLIENT_SECRET).');
    if (!value && !existing) throw fail(400, 'Informe o valor do token.');
    if (value && value.length > 4000) throw fail(400, 'Valor grande demais.');
    Object.assign(data, { key, publicPath: null, mime: null, ...(value ? { valueEnc: encrypt(value.trim()) } : {}) });
  } else if (kind === 'meta') {
    const name = String(input.key || '').trim().replace(/^meta:/, '');
    if (!/^[A-Za-z][A-Za-z0-9:._-]{1,80}$/.test(name)) throw fail(400, 'Nome da meta tag inválido (ex.: facebook-domain-verification).');
    if (!value && !existing) throw fail(400, 'Informe o conteúdo (content) da meta tag.');
    if (value && value.length > 500) throw fail(400, 'Conteúdo grande demais (máximo 500 caracteres).');
    Object.assign(data, { key: `meta:${name}`, publicPath: null, mime: null, ...(value ? { valueEnc: encrypt(value.trim()) } : {}) });
  } else {
    const publicPath = normPublicPath(input.publicPath);
    const ext = path.extname(publicPath).toLowerCase();
    const mime = MIMES[ext] || 'text/plain; charset=utf-8';
    let content = null;
    if (input.contentBase64) {
      const buf = Buffer.from(String(input.contentBase64), 'base64');
      if (!buf.length) throw fail(400, 'O arquivo está vazio.');
      if (buf.length > MAX_FILE_BYTES) throw fail(400, 'Arquivo grande demais (máximo 1,3 MB).');
      content = buf.toString('base64');
    } else if (value) {
      content = Buffer.from(value, 'utf8').toString('base64'); // texto colado
    }
    if (!content && !existing) throw fail(400, 'Envie o arquivo ou cole o conteúdo.');
    Object.assign(data, { key: `file:${publicPath}`, publicPath, mime, ...(content ? { valueEnc: encrypt(content) } : {}) });
  }

  try {
    const row = existing
      ? await prisma.platformCredential.update({ where: { id }, data })
      : await prisma.platformCredential.create({ data });
    await load();
    return publicView(row);
  } catch (e) {
    if (e.code === 'P2002') throw fail(409, 'Já existe um item com esse nome/caminho. Edite o existente.');
    throw e;
  }
}

async function setEnabled(id, enabled) {
  const row = await prisma.platformCredential.update({ where: { id }, data: { enabled: Boolean(enabled) } }).catch(() => null);
  if (!row) throw fail(404, 'Item não encontrado.');
  await load();
  return publicView(row);
}

async function remove(id) {
  const row = await prisma.platformCredential.delete({ where: { id } }).catch(() => null);
  if (!row) throw fail(404, 'Item não encontrado.');
  await load();
  return { ok: true };
}

async function reveal(id) {
  const row = await prisma.platformCredential.findUnique({ where: { id } });
  if (!row) throw fail(404, 'Item não encontrado.');
  if (row.kind === 'file') return { value: Buffer.from(decrypt(row.valueEnc), 'base64').toString('utf8').slice(0, 20000) };
  return { value: decrypt(row.valueEnc) };
}

module.exports = { load, get, envOrVault, metaTagsHtml, injectIntoHtml, publicFileMiddleware, list, save, setEnabled, remove, reveal, normPublicPath, _cache: cache };
