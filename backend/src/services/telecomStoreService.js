// backend/src/services/telecomStoreService.js
// Loja de telefonia dentro do aplicativo: o cliente compra PACOTES DE MINUTOS e NÚMEROS sozinho.
//   - Pagamento com o saldo da carteira (instantâneo) ou cobrança no Asaas (Pix, boleto, cartão).
//   - Pagou -> minutos creditados / número atribuído e ativado no Asterisk, sem ninguém do suporte.
// Os minutos pagos são consumidos ANTES do saldo em reais (veja walletService.chargeCall).
const prisma = require('../config/db');
const asaas = require('./billing/asaasClient');
const wallet = require('./walletService');

const REF = 'telepack:';
const RESERVE_MIN = 30;
const KINDS = ['minutes', 'did', 'ia'];   // ia = pacote de respostas da IA incluída (campo `minutes` guarda a quantidade de respostas)
const DIRECTIONS = ['saida', 'entrada', 'ambos'];
const fail = (status, message) => Object.assign(new Error(message), { status });
const digits = (v) => String(v || '').replace(/\D/g, '');
const todayBR = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const addMonth = (d) => { const x = new Date(d); x.setMonth(x.getMonth() + 1); return x; };
const addDays = (d, n) => new Date(new Date(d).getTime() + n * 864e5);
const dirOk = (packDir, callDir) => packDir === 'ambos' || packDir === callDir;

// ------------------------------------------------------------------ catálogo
function serializePack(p) {
  return {
    id: p.id, kind: p.kind, name: p.name, description: p.description || '', minutes: p.minutes ?? null,
    direction: p.direction, validDays: p.validDays, priceCents: p.priceCents, monthlyCents: p.monthlyCents || 0,
    didPrefix: p.didPrefix || '', isActive: p.isActive, sortOrder: p.sortOrder
  };
}

function cleanPack(input = {}, current = null) {
  const kind = input.kind !== undefined ? input.kind : current?.kind;
  if (!KINDS.includes(kind)) throw fail(400, 'Tipo inválido: use minutes, did ou ia.');
  const name = String(input.name !== undefined ? input.name : current?.name || '').trim().slice(0, 80);
  if (!name) throw fail(400, 'Dê um nome ao pacote.');
  const price = Number(input.priceBrl !== undefined ? String(input.priceBrl).replace(',', '.') : (current ? current.priceCents / 100 : NaN));
  if (!Number.isFinite(price) || price < 5 || price > 100000) throw fail(400, 'Preço inválido: informe entre R$ 5,00 e R$ 100.000,00.');
  const data = {
    kind, name, priceCents: Math.round(price * 100),
    description: String(input.description !== undefined ? input.description : current?.description || '').slice(0, 300) || null,
    isActive: input.isActive !== undefined ? Boolean(input.isActive) : current ? current.isActive : true,
    sortOrder: Math.round(Number(input.sortOrder !== undefined ? input.sortOrder : current?.sortOrder || 0)) || 0
  };
  if (kind === 'minutes' || kind === 'ia') {
    const minutes = Math.round(Number(input.minutes !== undefined ? input.minutes : current?.minutes));
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1000000) throw fail(400, kind === 'ia' ? 'Informe a quantidade de respostas (1 a 1.000.000).' : 'Informe a quantidade de minutos (1 a 1.000.000).');
    const direction = kind === 'ia' ? 'ambos' : input.direction !== undefined ? input.direction : current?.direction || 'saida';
    if (!DIRECTIONS.includes(direction)) throw fail(400, 'Direção inválida: saida, entrada ou ambos.');
    const validDays = Math.round(Number(input.validDays !== undefined ? input.validDays : current?.validDays || 30));
    if (!Number.isFinite(validDays) || validDays < 1 || validDays > 3650) throw fail(400, 'Validade inválida (1 a 3650 dias).');
    Object.assign(data, { minutes, direction, validDays, monthlyCents: 0, didPrefix: null });
  } else {
    const monthly = Number(input.monthlyBrl !== undefined ? String(input.monthlyBrl).replace(',', '.') : (current ? current.monthlyCents / 100 : 0));
    if (!Number.isFinite(monthly) || monthly < 0 || monthly > 100000) throw fail(400, 'Mensalidade inválida.');
    const prefix = digits(input.didPrefix !== undefined ? input.didPrefix : current?.didPrefix).slice(0, 8);
    Object.assign(data, { minutes: null, direction: 'ambos', validDays: 30, monthlyCents: Math.round(monthly * 100), didPrefix: prefix || null });
  }
  return data;
}

async function listPublic() {
  const rows = await prisma.telecomPack.findMany({ where: { isActive: true }, orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { priceCents: 'asc' }] });
  return rows.map(serializePack);
}
async function listAdmin() {
  const rows = await prisma.telecomPack.findMany({ orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { priceCents: 'asc' }] });
  return rows.map(serializePack);
}
async function createPack(input) { return serializePack(await prisma.telecomPack.create({ data: cleanPack(input) })); }
async function updatePack(id, input) {
  const cur = await prisma.telecomPack.findUnique({ where: { id } });
  if (!cur) throw fail(404, 'Pacote não encontrado.');
  return serializePack(await prisma.telecomPack.update({ where: { id }, data: cleanPack(input, cur) }));
}
async function deletePack(id) {
  const cur = await prisma.telecomPack.findUnique({ where: { id } });
  if (!cur) throw fail(404, 'Pacote não encontrado.');
  // compras antigas guardam nome e preço próprios; mesmo assim só desativamos (mantém histórico e relatórios)
  await prisma.telecomPack.update({ where: { id }, data: { isActive: false } });
  return { ok: true, deactivated: true };
}

// ------------------------------------------------------------------ números em estoque
const freeWhere = (accountId, prefix) => {
  const now = new Date();
  const w = {
    accountId: null,
    OR: [{ reservedUntil: null }, { reservedUntil: { lt: now } }, ...(accountId ? [{ reservedAccountId: accountId }] : [])]
  };
  if (prefix) w.number = { startsWith: prefix };
  return w;
};

async function availableNumbers(packId, accountId, limit = 40) {
  const pack = await prisma.telecomPack.findUnique({ where: { id: packId } });
  if (!pack || !pack.isActive || pack.kind !== 'did') throw fail(404, 'Pacote de número não encontrado.');
  const rows = await prisma.pbxDid.findMany({ where: freeWhere(accountId, pack.didPrefix), orderBy: { number: 'asc' }, take: limit });
  return rows.map((r) => ({ number: r.number, label: r.label || '' }));
}

async function reserve(number, accountId) {
  const now = new Date();
  const r = await prisma.pbxDid.updateMany({
    where: { number, ...freeWhere(accountId, null) },
    data: { reservedAccountId: accountId, reservedUntil: new Date(now.getTime() + RESERVE_MIN * 60000) }
  });
  if (!r.count) throw fail(409, 'Esse número acabou de ser reservado ou vendido. Escolha outro.');
}
const release = (number, accountId) => prisma.pbxDid.updateMany({ where: { number, reservedAccountId: accountId }, data: { reservedAccountId: null, reservedUntil: null } }).catch(() => null);

// ------------------------------------------------------------------ minutos pagos (saldo de minutos)
async function bundles(accountId, direction = null, now = new Date()) {
  const rows = await prisma.telecomPurchase.findMany({
    where: { accountId, kind: 'minutes', status: 'paid', remainingSeconds: { gt: 0 }, expiresAt: { gt: now } },
    orderBy: { expiresAt: 'asc' }
  });
  return direction ? rows.filter((b) => dirOk(b.direction, direction)) : rows;
}

async function bundleSeconds(accountId, direction) {
  const rows = await bundles(accountId, direction);
  return rows.reduce((a, b) => a + b.remainingSeconds, 0);
}

/** Desconta `seconds` dos pacotes que vencem primeiro. Devolve quantos segundos os pacotes cobriram. */
async function consumeMinutes(accountId, direction, seconds) {
  let need = Math.max(0, Math.floor(Number(seconds) || 0));
  let used = 0;
  for (let guard = 0; need > 0 && guard < 20; guard++) {
    const list = await bundles(accountId, direction);
    if (!list.length) break;
    let progressed = false;
    for (const b of list) {
      if (need <= 0) break;
      const take = Math.min(b.remainingSeconds, need);
      const r = await prisma.telecomPurchase.updateMany({ where: { id: b.id, remainingSeconds: { gte: take } }, data: { remainingSeconds: { decrement: take } } });
      if (r.count) { need -= take; used += take; progressed = true; }
    }
    if (!progressed) break;
  }
  return used;
}

// ------------------------------------------------------------------ pacotes de respostas da IA
async function iaBundles(accountId, now = new Date()) {
  return prisma.telecomPurchase.findMany({
    where: { accountId, kind: 'ia', status: 'paid', remainingSeconds: { gt: 0 }, expiresAt: { gt: now } },
    orderBy: { expiresAt: 'asc' }
  });
}
const iaRepliesLeft = async (accountId) => (await iaBundles(accountId)).reduce((a, b) => a + b.remainingSeconds, 0);

/** Gasta 1 resposta do pacote que vence primeiro. Devolve o id do pacote usado, ou null se não há saldo. */
async function consumeIaReply(accountId) {
  for (let guard = 0; guard < 5; guard++) {
    const list = await iaBundles(accountId);
    if (!list.length) return null;
    const r = await prisma.telecomPurchase.updateMany({ where: { id: list[0].id, remainingSeconds: { gte: 1 } }, data: { remainingSeconds: { decrement: 1 } } });
    if (r.count) return list[0].id;
  }
  return null;
}
const refundIaReply = (id) => prisma.telecomPurchase.updateMany({ where: { id }, data: { remainingSeconds: { increment: 1 } } }).catch(() => null);

// ------------------------------------------------------------------ compra
async function ensureCustomer(accountId, cpfCnpj) {
  const account = await prisma.account.findUnique({ where: { id: accountId } });
  if (!account) throw fail(404, 'Conta não encontrada.');
  if (account.billingCustomerId) return account.billingCustomerId;
  const d = digits(cpfCnpj);
  if (![11, 14].includes(d.length)) throw fail(400, 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido.');
  const owner = await prisma.member.findFirst({ where: { accountId, role: 'owner' }, select: { email: true } });
  const customer = await asaas.createCustomer({ name: account.name, email: owner?.email, cpfCnpj: d, externalReference: account.id });
  await prisma.account.update({ where: { id: account.id }, data: { billingProvider: account.billingProvider || 'asaas', billingCustomerId: customer.id } });
  return customer.id;
}

async function purchase({ accountId, packId, method = 'asaas', cpfCnpj, didNumber }) {
  const pack = await prisma.telecomPack.findUnique({ where: { id: packId } });
  if (!pack || !pack.isActive) throw fail(404, 'Pacote não encontrado ou fora de venda.');
  if (!['wallet', 'asaas'].includes(method)) throw fail(400, 'Forma de pagamento inválida.');
  if (method === 'asaas' && !asaas.isEnabled()) throw fail(503, 'O pagamento online ainda não está ativado neste sistema. Use o saldo ou fale com o suporte.');
  let number = null;
  if (pack.kind === 'did') {
    number = digits(didNumber);
    if (!number) throw fail(400, 'Escolha o número que você quer.');
    const did = await prisma.pbxDid.findUnique({ where: { number } });
    if (!did || did.accountId || (pack.didPrefix && !number.startsWith(pack.didPrefix))) throw fail(409, 'Esse número não está mais disponível. Escolha outro.');
    await reserve(number, accountId);
  }
  const row = await prisma.telecomPurchase.create({
    data: {
      accountId, packId: pack.id, kind: pack.kind, name: pack.name, quantity: pack.kind === 'minutes' || pack.kind === 'ia' ? pack.minutes : 1,
      direction: pack.direction, priceCents: pack.priceCents, monthlyCents: pack.monthlyCents || 0, method, didNumber: number
    }
  });
  try {
    if (method === 'wallet') {
      const w = await wallet.isActive(accountId);
      if (!w) throw fail(400, 'O seu saldo ainda não está ativo. Faça uma recarga (aba Saldo) ou pague por Pix/cartão.');
      try {
        await wallet.charge(accountId, row.priceCents / 100, { type: 'pacote', description: `Compra: ${pack.name}`, refId: row.id });
      } catch (e) {
        if (e.status === 402) throw fail(402, 'Saldo insuficiente para este pacote. Faça uma recarga ou escolha pagar por Pix/cartão.');
        throw e;
      }
      const claimed = await prisma.telecomPurchase.updateMany({ where: { id: row.id, status: 'pending' }, data: { status: 'paid', paidAt: new Date() } });
      if (claimed.count) await applyPurchase(row.id);
      return { id: row.id, status: 'paid', paid: true };
    }
    const customer = await ensureCustomer(accountId, cpfCnpj);
    const pay = await asaas.createPayment({
      customer, billingType: 'UNDEFINED', value: row.priceCents / 100, dueDate: todayBR(),
      description: `${pack.name}`, externalReference: `${REF}${row.id}`
    });
    await prisma.telecomPurchase.update({ where: { id: row.id }, data: { asaasPaymentId: pay.id, invoiceUrl: pay.invoiceUrl || null } });
    return { id: row.id, status: 'pending', paid: false, payUrl: pay.invoiceUrl || null };
  } catch (e) {
    await prisma.telecomPurchase.updateMany({ where: { id: row.id, status: 'pending' }, data: { status: 'cancelled' } }).catch(() => null);
    if (number) await release(number, accountId);
    throw e;
  }
}

const isPackPayment = (payment) => String(payment?.externalReference || '').startsWith(REF);

/** Webhook do Asaas: pagamento confirmado -> aplica uma única vez. */
async function applyPaid(payment) {
  const id = String(payment.externalReference).slice(REF.length);
  const row = await prisma.telecomPurchase.findUnique({ where: { id } });
  if (!row) return { status: 'ignored', reason: 'compra não encontrada' };
  if (row.status === 'paid' || row.status === 'refunded') return { status: 'duplicate' };
  const paidCents = Math.round(Number(payment.value || 0) * 100);
  if (paidCents < row.priceCents) return { status: 'ignored', reason: 'valor pago menor que o pedido' };
  const claimed = await prisma.telecomPurchase.updateMany({ where: { id, status: { in: ['pending', 'cancelled'] } }, data: { status: 'paid', paidAt: new Date(), asaasPaymentId: payment.id } });
  if (!claimed.count) return { status: 'duplicate' };
  return applyPurchase(id);
}

/** Pagou pelo Asaas e tem carteira ligada: registra entrada e saída no extrato (saldo não muda) para o painel de lucro enxergar a venda. */
async function recordAsaasSale(row) {
  if (row.method !== 'asaas') return;
  const w = await wallet.isActive(row.accountId).catch(() => null);
  if (!w) return;
  const v = row.priceCents / 100;
  await wallet.credit(row.accountId, v, { type: 'recarga', description: `Pagamento do pacote (Asaas): ${row.name}`, refId: row.id });
  await wallet.charge(row.accountId, v, { type: 'pacote', description: `Compra: ${row.name}`, refId: row.id, force: true });
}

async function applyPurchase(id) {
  const row = await prisma.telecomPurchase.findUnique({ where: { id } });
  if (!row) return { status: 'ignored' };
  const now = new Date();
  if (row.kind === 'ia') {
    // respostas de IA: remainingSeconds guarda as respostas restantes (reaproveita a coluna)
    const pack = row.packId ? await prisma.telecomPack.findUnique({ where: { id: row.packId } }).catch(() => null) : null;
    await prisma.telecomPurchase.update({ where: { id }, data: { remainingSeconds: row.quantity, expiresAt: addDays(now, pack?.validDays || 90) } });
    await recordAsaasSale(row).catch((e) => console.warn('Extrato do pacote:', e.message));
    return { status: 'applied', replies: row.quantity };
  }
  if (row.kind === 'minutes') {
    const pack = row.packId ? await prisma.telecomPack.findUnique({ where: { id: row.packId } }).catch(() => null) : null;
    const days = pack?.validDays || 30;
    await prisma.telecomPurchase.update({ where: { id }, data: { remainingSeconds: row.quantity * 60, expiresAt: addDays(now, days) } });
    await recordAsaasSale(row).catch((e) => console.warn('Extrato do pacote:', e.message));
    return { status: 'applied', minutes: row.quantity };
  }
  // número: o pagamento já foi feito, então o número é entregue mesmo se o plano tiver limite menor
  const dids = require('./pbx/didService');
  let did = row.didNumber ? await prisma.pbxDid.findUnique({ where: { number: row.didNumber } }) : null;
  const mine = (d) => d && (!d.accountId || d.accountId === row.accountId);
  if (!mine(did) || (did.accountId === null && did.reservedAccountId && did.reservedAccountId !== row.accountId && did.reservedUntil > now)) {
    const pack = row.packId ? await prisma.telecomPack.findUnique({ where: { id: row.packId } }).catch(() => null) : null;
    did = await prisma.pbxDid.findFirst({ where: freeWhere(row.accountId, pack?.didPrefix || null), orderBy: { number: 'asc' } });
  }
  if (!did) {
    // sem número parecido no estoque: devolve o dinheiro como saldo
    await prisma.wallet.upsert({ where: { userId: row.accountId }, update: {}, create: { userId: row.accountId } }).catch(() => null);
    await wallet.credit(row.accountId, row.priceCents / 100, { type: 'estorno', description: `Estorno: ${row.name} (sem número disponível)`, refId: row.id });
    await prisma.telecomPurchase.update({ where: { id }, data: { status: 'refunded' } });
    return { status: 'refunded', reason: 'sem número no estoque' };
  }
  await dids.assign(did.id, row.accountId, { skipLimit: true });
  const monthly = (row.monthlyCents || 0) / 100;
  await prisma.pbxDid.update({
    where: { id: did.id },
    data: { monthlyFeeBrl: monthly, nextBillAt: monthly > 0 ? addMonth(now) : null, lastBilledAt: now, overdueSince: null, suspendedAt: null, reservedAccountId: null, reservedUntil: null }
  });
  // mensalidade é cobrada do saldo: a carteira precisa estar ligada, senão o número ficaria grátis para sempre
  if (monthly > 0) await prisma.wallet.upsert({ where: { userId: row.accountId }, update: { enabled: true }, create: { userId: row.accountId, enabled: true } });
  await prisma.telecomPurchase.update({ where: { id }, data: { didNumber: did.number } });
  await recordAsaasSale(row).catch((e) => console.warn('Extrato do pacote:', e.message));
  require('./pbx/pbxService').applyConfig(row.accountId).catch((e) => console.warn('Aplicar Asterisk após compra de número:', e.message));
  return { status: 'applied', number: did.number };
}

async function listMine(accountId) {
  const [rows, left] = await Promise.all([
    prisma.telecomPurchase.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' }, take: 40 }),
    bundles(accountId)
  ]);
  return {
    minutesLeft: {
      saida: Math.floor(left.filter((b) => dirOk(b.direction, 'saida')).reduce((a, b) => a + b.remainingSeconds, 0) / 60),
      entrada: Math.floor(left.filter((b) => dirOk(b.direction, 'entrada')).reduce((a, b) => a + b.remainingSeconds, 0) / 60)
    },
    purchases: rows.map((r) => ({
      id: r.id, kind: r.kind, name: r.name, quantity: r.quantity, priceCents: r.priceCents, status: r.status, method: r.method,
      didNumber: r.didNumber, minutesLeft: r.kind === 'minutes' && r.status === 'paid' ? Math.floor(r.remainingSeconds / 60) : null,
      repliesLeft: r.kind === 'ia' && r.status === 'paid' ? r.remainingSeconds : null,
      expiresAt: r.expiresAt, createdAt: r.createdAt, paidAt: r.paidAt, payUrl: r.status === 'pending' ? r.invoiceUrl : null
    }))
  };
}

async function listAllPurchases(limit = 100) {
  const rows = await prisma.telecomPurchase.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
  const accounts = await prisma.account.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.accountId))] } }, select: { id: true, name: true } });
  const nameOf = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
  return rows.map((r) => ({ id: r.id, account: nameOf[r.accountId] || r.accountId, kind: r.kind, name: r.name, priceCents: r.priceCents, status: r.status, method: r.method, didNumber: r.didNumber, createdAt: r.createdAt, paidAt: r.paidAt }));
}

module.exports = {
  REF, serializePack, cleanPack, listPublic, listAdmin, createPack, updatePack, deletePack,
  availableNumbers, purchase, isPackPayment, applyPaid, applyPurchase, listMine, listAllPurchases,
  bundleSeconds, consumeMinutes, bundles, iaRepliesLeft, consumeIaReply, refundIaReply, iaBundles
};
