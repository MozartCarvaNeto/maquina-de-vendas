// backend/src/services/supportService.js
// Chamados de suporte (página pública /suporte): salva no banco, avisa o administrador por e-mail,
// confirma ao cliente com o protocolo e permite responder pelo painel Administração.
const prisma = require('../config/db');
const env = require('../config/env');
const mailer = require('./email/systemMailer');

const CATEGORIES = {
  duvida: 'Dúvida de uso',
  problema: 'Problema técnico',
  cobranca: 'Cobrança e planos',
  reclamacao: 'Reclamação',
  sugestao: 'Sugestão',
  privacidade: 'Privacidade e dados (LGPD)',
  parceria: 'Parceria / integração'
};
const STATUSES = ['open', 'in_progress', 'answered', 'closed'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });
const esc = mailer.escapeHtml;
const protocolOf = (n) => `TP-${String(n).padStart(6, '0')}`;
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('o servidor de e-mail demorou demais')), ms).unref?.())]);
}

function layout(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;">
    <h2 style="margin:0 0 14px;color:#0f172a;">${esc(title)}</h2>${bodyHtml}
    <p style="color:#94a3b8;font-size:12px;margin-top:24px;">${esc(env.appName)}</p>
  </div></body></html>`;
}

function validate(input) {
  const name = clip(input.name, 100);
  const email = clip(input.email, 160).toLowerCase();
  const category = String(input.category || '');
  const subject = clip(input.subject, 150);
  const message = clip(input.message, 5000);
  if (name.length < 2) throw fail(400, 'Informe seu nome.');
  if (!EMAIL_RE.test(email)) throw fail(400, 'Informe um e-mail válido para receber a resposta.');
  if (!CATEGORIES[category]) throw fail(400, 'Escolha o assunto do chamado.');
  if (subject.length < 3) throw fail(400, 'Escreva um título curto para o chamado.');
  if (message.length < 10) throw fail(400, 'Descreva o que aconteceu com um pouco mais de detalhes (mínimo 10 caracteres).');
  const pageUrl = clip(input.pageUrl, 300) || null;
  const storeRef = clip(input.storeRef, 120) || null;
  return { name, email, category, subject, message, pageUrl, storeRef };
}

async function createTicket(input, { ip } = {}) {
  const data = validate(input || {});
  const ticket = await prisma.supportTicket.create({ data: { ...data, ip: ip || null } });
  const protocol = protocolOf(ticket.number);

  // 1) aviso ao administrador (responder neste e-mail já responde ao cliente)
  let emailSent = false;
  let emailError = null;
  try {
    await withTimeout(mailer.sendSystemEmailDetailed({
      to: env.supportEmail,
      replyTo: data.email,
      subject: `[Suporte ${protocol}] ${CATEGORIES[data.category]} — ${data.subject}`,
      html: layout(`Novo chamado ${protocol}`, `
        <p style="color:#334155;font-size:14px;"><b>${esc(data.name)}</b> &lt;${esc(data.email)}&gt;<br>
        Assunto: ${esc(CATEGORIES[data.category])}${data.storeRef ? `<br>Loja/pedido/conta: ${esc(data.storeRef)}` : ''}${data.pageUrl ? `<br>Página: ${esc(data.pageUrl)}` : ''}</p>
        <p style="color:#0f172a;font-size:15px;"><b>${esc(data.subject)}</b></p>
        <p style="color:#334155;font-size:14px;white-space:pre-wrap;">${esc(data.message)}</p>
        <p style="color:#64748b;font-size:12px;">Responda este e-mail para falar direto com o cliente, ou responda pelo painel Administração &gt; Suporte.</p>`)
    }), 10000);
    emailSent = true;
  } catch (e) {
    emailError = String(e.message).slice(0, 500);
    console.warn(`Suporte ${protocol}: e-mail ao administrador falhou: ${emailError}`);
  }
  await prisma.supportTicket.update({ where: { id: ticket.id }, data: { emailSent, emailError } }).catch(() => null);

  // 2) confirmação ao cliente (melhor esforço)
  mailer.sendSystemEmailDetailed({
    to: data.email,
    subject: `Recebemos seu chamado ${protocol}`,
    html: layout(`Recebemos seu chamado ${protocol}`, `
      <p style="color:#334155;font-size:14px;">Olá, ${esc(data.name)}. Seu pedido chegou até nós e vamos responder neste e-mail.</p>
      <p style="color:#334155;font-size:14px;"><b>Protocolo:</b> ${protocol}<br><b>Assunto:</b> ${esc(data.subject)}</p>
      <p style="color:#64748b;font-size:12px;">Guarde o protocolo. Se precisar acrescentar algo, responda este e-mail.</p>`)
  }).catch(() => null);

  return { protocol, id: ticket.id, emailSent };
}

async function listTickets({ status, q } = {}) {
  const rows = await prisma.supportTicket.findMany({ where: status && STATUSES.includes(status) ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 300 });
  const needle = String(q || '').trim().toLowerCase();
  return rows
    .filter((t) => !needle || `${t.name} ${t.email} ${t.subject} ${protocolOf(t.number)}`.toLowerCase().includes(needle))
    .map((t) => ({ ...t, protocol: protocolOf(t.number), categoryLabel: CATEGORIES[t.category] || t.category }));
}

async function getTicket(id) {
  const t = await prisma.supportTicket.findUnique({ where: { id }, include: { replies: { orderBy: { createdAt: 'asc' } } } });
  if (!t) throw fail(404, 'Chamado não encontrado.');
  return { ...t, protocol: protocolOf(t.number), categoryLabel: CATEGORIES[t.category] || t.category };
}

async function updateTicket(id, { status, adminNote }) {
  await getTicket(id);
  const data = {};
  if (status !== undefined) { if (!STATUSES.includes(status)) throw fail(400, 'Status inválido.'); data.status = status; }
  if (adminNote !== undefined) data.adminNote = clip(adminNote, 5000) || null;
  return prisma.supportTicket.update({ where: { id }, data });
}

async function reply(id, body) {
  const t = await getTicket(id);
  const text = clip(body, 5000);
  if (text.length < 2) throw fail(400, 'Escreva a resposta.');
  let sentOk = false;
  let error = null;
  try {
    await withTimeout(mailer.sendSystemEmailDetailed({
      to: t.email,
      replyTo: env.supportEmail,
      subject: `Re: [${t.protocol}] ${t.subject}`,
      html: layout(`Resposta ao chamado ${t.protocol}`, `
        <p style="color:#334155;font-size:14px;">Olá, ${esc(t.name)}.</p>
        <p style="color:#0f172a;font-size:14px;white-space:pre-wrap;">${esc(text)}</p>
        <p style="color:#64748b;font-size:12px;">Para continuar a conversa, responda este e-mail mantendo o protocolo ${t.protocol} no assunto.</p>`)
    }), 10000);
    sentOk = true;
  } catch (e) { error = String(e.message).slice(0, 500); }
  const saved = await prisma.supportReply.create({ data: { ticketId: t.id, body: text, sentOk, error } });
  if (sentOk) await prisma.supportTicket.update({ where: { id: t.id }, data: { status: 'answered' } });
  if (!sentOk) throw fail(502, `A resposta ficou salva, mas o e-mail não saiu: ${error}. Confira Administração > E-mail do sistema.`);
  return saved;
}

module.exports = { CATEGORIES, createTicket, listTickets, getTicket, updateTicket, reply, protocolOf };
