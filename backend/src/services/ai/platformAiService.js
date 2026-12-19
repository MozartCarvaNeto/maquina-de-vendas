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
    super(`O limite mensal de ${limit} respostas da IA incluída foi atingido. Cadastre a sua chave em Configurações › Inteligência Artificial para continuar sem limite.`);
    this.code = 'PLATFORM_AI_LIMIT';
  }
}

/** Reserva 1 resposta. Lança LimitError se passou do limite. */
async function consume(accountId, limit) {
  const period = currentPeriod();
  const row = await prisma.usageCounter.upsert({
    where: { accountId_period_metric: { accountId, period, metric: METRIC } },
    update: { value: { increment: 1 } },
    create: { accountId, period, metric: METRIC, value: 1 }
  });
  if (row.value > limit) {
    await prisma.usageCounter.update({
      where: { accountId_period_metric: { accountId, period, metric: METRIC } },
      data: { value: { decrement: 1 } }
    }).catch(() => {});
    throw new LimitError(limit);
  }
}

async function refund(accountId) {
  await prisma.usageCounter.update({
    where: { accountId_period_metric: { accountId, period: currentPeriod(), metric: METRIC } },
    data: { value: { decrement: 1 } }
  }).catch(() => {});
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
    await consume(this.accountId, this.limit);
    try {
      return await this.inner.generateReply(systemPrompt, history, userMessage);
    } catch (error) {
      await refund(this.accountId);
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
  return { available: true, limit, used: u, remaining: Math.max(0, limit - u), period: currentPeriod() };
}

module.exports = { METRIC, LimitError, IncludedAiProvider, providerFor, status, monthlyLimit, resetCache, currentPeriod };
