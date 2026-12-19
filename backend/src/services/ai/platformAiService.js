// backend/src/services/ai/platformAiService.js
// "IA incluída": quando o cliente ainda não cadastrou chave de IA, a plataforma empresta a SUA (a do
// administrador da plataforma, cadastrada em Configurações > Inteligência Artificial), com limite mensal
// por conta. O cliente não precisa de chave nenhuma para o robô responder. Quem cadastrar a própria chave
// passa a usar a dele, sem limite. Desligar: PLATFORM_AI_LIMIT_MONTH=0.
const prisma = require('../../config/db');
const env = require('../../config/env');
const IAiProvider = require('./IAiProvider');

const METRIC = 'ai_included_replies';
const CACHE_MS = 60 * 1000;
let cache = { at: 0, value: undefined };

function currentPeriod() {
  // AAAA-MM no horário de Brasília (mesma regra do planService)
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  return `${parts.find((p) => p.type === 'year').value}-${parts.find((p) => p.type === 'month').value}`;
}

function monthlyLimit() {
  const raw = process.env.PLATFORM_AI_LIMIT_MONTH;
  const v = raw === undefined || raw === '' ? 300 : parseInt(raw, 10);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Conta do administrador da plataforma (a dona da chave de IA emprestada). */
async function platformAccountId() {
  if (Date.now() - cache.at < CACHE_MS && cache.value !== undefined) return cache.value;
  let id = null;
  if (env.superAdminEmails.length) {
    const m = await prisma.member.findFirst({
      where: { email: { in: env.superAdminEmails }, status: 'ativo' },
      select: { accountId: true }
    });
    id = m?.accountId || null;
  }
  cache = { at: Date.now(), value: id };
  return id;
}

function resetCache() { cache = { at: 0, value: undefined }; }

async function used(accountId) {
  const row = await prisma.usageCounter.findUnique({
    where: { accountId_period_metric: { accountId, period: currentPeriod(), metric: METRIC } }
  });
  return row?.value || 0;
}

class LimitError extends Error {
  constructor(limit) {
    super(`O limite mensal de ${limit} respostas da IA incluída foi atingido. Compre um pacote de respostas ou cadastre a sua chave em Configurações › Inteligência Artificial para continuar sem limite.`);
    this.code = 'PLATFORM_AI_LIMIT';
  }
}

const store = () => require('../telecomStoreService');

/**
 * Reserva 1 resposta: primeiro a franquia mensal, depois os pacotes comprados.
 * Devolve de onde saiu ({source:'month'} ou {source:'pack', id}); lança LimitError se não há mais nada.
 */
async function consume(accountId, limit) {
  const period = currentPeriod();
  const where = { accountId_period_metric: { accountId, period, metric: METRIC } };
  const row = await prisma.usageCounter.upsert({ where, update: { value: { increment: 1 } }, create: { accountId, period, metric: METRIC, value: 1 } });
  if (row.value <= limit) {
    if (row.value === Math.ceil(limit * 0.8)) warn(accountId, 80, row.value, limit);
    return { source: 'month' };
  }
  await prisma.usageCounter.update({ where, data: { value: { decrement: 1 } } }).catch(() => {});
  const packId = await store().consumeIaReply(accountId);
  if (packId) return { source: 'pack', id: packId };
  warn(accountId, 100, limit, limit);
  throw new LimitError(limit);
}

async function refund(accountId, taken) {
  if (taken?.source === 'pack') return store().refundIaReply(taken.id);
  return prisma.usageCounter.update({
    where: { accountId_period_metric: { accountId, period: currentPeriod(), metric: METRIC } },
    data: { value: { decrement: 1 } }
  }).catch(() => {});
}

/** Avisa o dono da conta (e-mail) uma única vez por mês em 80% e em 100% do limite. Nunca atrapalha a resposta. */
function warn(accountId, pct, used, limit) {
  (async () => {
    const metric = `ai_included_warn${pct}`;
    const period = currentPeriod();
    const where = { accountId_period_metric: { accountId, period, metric } };
    if (await prisma.usageCounter.findUnique({ where })) return;
    await prisma.usageCounter.create({ data: { accountId, period, metric, value: 1 } });   // trava: só o primeiro avisa
    const owner = await prisma.member.findFirst({ where: { accountId, role: 'owner', status: 'ativo' }, select: { email: true, name: true } });
    if (!owner?.email) return;
    const mailer = require('../email/systemMailer');
    const appName = env.appName || 'Turbo Prospect';
    const base = (env.frontendUrl || '').replace(/\/$/, '');
    const fim = pct === 100;
    await mailer.sendSystemEmailDetailed({
      to: owner.email, accountId,
      subject: fim ? `A IA incluída do seu plano chegou ao limite do mês` : `Você já usou 80% da IA incluída do mês`,
      html: mailer.buildActionEmail({
        greeting: `Olá, ${owner.name || ''}.`,
        intro: fim
          ? `Você usou as ${limit} respostas de IA incluídas neste mês. Seu atendente automático parou de responder sozinho até o mês virar. Para continuar agora, compre um pacote de respostas ou cadastre a sua própria chave de IA (sem limite).`
          : `Você já usou ${used} das ${limit} respostas de IA incluídas neste mês. Quando acabar, o atendente automático para de responder sozinho. Dá para comprar um pacote extra ou cadastrar a sua própria chave de IA.`,
        buttonText: 'Ver minhas respostas de IA', url: `${base}/configuracoes`,
        footer: `${appName}: aviso automático, enviado uma vez por mês.`
      })
    });
  })().catch((e) => console.warn('Aviso de limite da IA não enviado:', e.message));
}

/** Provedor que conta cada resposta no limite do cliente e devolve a reserva se a IA falhar. */
class IncludedAiProvider extends IAiProvider {
  constructor(inner, accountId, limit) {
    super();
    this.inner = inner;
    this.accountId = accountId;
    this.limit = limit;
    this.included = true;
  }

  async generateReply(systemPrompt, history, userMessage) {
    const taken = await consume(this.accountId, this.limit);
    try {
      return await this.inner.generateReply(systemPrompt, history, userMessage);
    } catch (error) {
      await refund(this.accountId, taken);
      throw error;
    }
  }

  validateCredentials() { return this.inner.validateCredentials(); }
}

/** Provedor emprestado (ou null se a plataforma não tem IA / o recurso está desligado). */
async function providerFor(accountId) {
  const limit = monthlyLimit();
  if (!limit) return null;
  const platformId = await platformAccountId();
  if (!platformId || platformId === accountId) return null;
  const { buildProviderFromSettings } = require('./aiProviderFactory');
  const inner = await buildProviderFromSettings(platformId);
  return inner ? new IncludedAiProvider(inner, accountId, limit) : null;
}

/** Para a tela de Configurações: a IA incluída está disponível e quanto já foi usado. */
async function status(accountId) {
  const limit = monthlyLimit();
  const platformId = limit ? await platformAccountId() : null;
  if (!limit || !platformId || platformId === accountId) return { available: false };
  const { buildProviderFromSettings } = require('./aiProviderFactory');
  const inner = await buildProviderFromSettings(platformId);
  if (!inner) return { available: false };
  const u = await used(accountId);
  const packReplies = await store().iaRepliesLeft(accountId).catch(() => 0);
  return {
    available: true, limit, used: u, remaining: Math.max(0, limit - u) + packReplies,
    monthRemaining: Math.max(0, limit - u), packReplies, period: currentPeriod(), warn: u >= Math.ceil(limit * 0.8)
  };
}

module.exports = { METRIC, LimitError, IncludedAiProvider, providerFor, status, monthlyLimit, resetCache, currentPeriod };
