// frontend/src/pages/Suporte.jsx
// Central de ajuda pública (/suporte): perguntas frequentes + formulário de chamado com protocolo.
// Os chamados chegam por e-mail ao administrador e ficam em Administração > Suporte.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';
import usePublicConfig from '../hooks/usePublicConfig';
import './Suporte.css';

const CATEGORIES = [
  ['duvida', 'Dúvida de uso', 'Como fazer algo no sistema'],
  ['problema', 'Problema técnico', 'Algo não funciona como deveria'],
  ['cobranca', 'Cobrança e planos', 'Pagamento, plano, cancelamento'],
  ['reclamacao', 'Reclamação', 'Quero registrar uma reclamação'],
  ['sugestao', 'Sugestão', 'Ideia para melhorar'],
  ['privacidade', 'Privacidade e dados (LGPD)', 'Acesso, correção ou exclusão de dados'],
  ['parceria', 'Parceria / integração', 'Lojas, marketplaces, revenda']
];

const FAQ = [
  ['Esqueci minha senha. Como recupero?', <>Na tela de entrada, clique em <Link to="/esqueci-senha">Esqueci minha senha</Link> e informe seu e-mail. Você recebe um link para criar uma senha nova. Se o e-mail não chegar em alguns minutos, confira a caixa de spam ou abra um chamado abaixo.</>],
  ['Como conecto meu WhatsApp?', <>No menu <b>Conexões</b>, gere o QR code e leia com o WhatsApp do celular (Aparelhos conectados). Para quem não quer correr o risco de bloqueio do número, também é possível conectar pela API oficial da Meta.</>],
  ['Instalei o TurboNotas na Nuvemshop. E agora?', <>Depois da instalação você é levado a uma tela para entrar (ou criar sua conta) e vincular a loja. Feito isso, os pedidos pagos da loja passam a chegar como rascunhos de nota fiscal no TurboNotas. Para emitir, é preciso ter um plano de NF-e ativo e o certificado digital cadastrado.</>],
  ['Um pedido pago não virou nota. Por quê?', <>Os motivos mais comuns são: cliente do pedido sem CPF/CNPJ válido, plano de NF-e vencido ou sem plano, ou o pedido ter sido pago há mais de 2 dias (nesse caso, use <b>Importar pedidos</b> em Integrações dentro do emissor). Se continuar, abra um chamado com o número do pedido.</>],
  ['Como mudo ou cancelo meu plano?', <>Em <b>Minha assinatura</b> você vê o plano, as cobranças e pode trocar de plano. Para cancelar ou pedir estorno, abra um chamado em &quot;Cobrança e planos&quot; para que possamos conferir o seu caso.</>],
  ['A IA passou um preço ou estoque errado de um produto', <>Abra <b>Loja online</b> e clique em <b>Sincronizar agora</b>: a IA usa o catálogo atualizado da sua loja. Os preços e o estoque são os que estão na plataforma da loja, então confira também lá.</>],
  ['Desinstalei o app da Nuvemshop. O que acontece com meus dados?', <>O acesso à sua loja é removido na hora. Notas fiscais já emitidas continuam disponíveis, porque a lei exige guardá-las. Se quiser corrigir ou excluir dados pessoais, abra um chamado em &quot;Privacidade e dados&quot;.</>],
  ['Posso pedir a exclusão dos meus dados (LGPD)?', <>Sim. Abra um chamado em &quot;Privacidade e dados (LGPD)&quot; com o e-mail da sua conta. Alguns registros fiscais precisam ser mantidos pelo prazo legal, e informamos quais.</>]
];

const readUser = () => { try { return JSON.parse(localStorage.getItem('mdv_user') || '{}'); } catch { return {}; } };

export default function Suporte() {
  const config = usePublicConfig();
  const user = readUser();
  const logged = Boolean(localStorage.getItem('mdv_token'));
  const [q, setQ] = useState('');
  const [form, setForm] = useState({ name: user.name || '', email: user.email || '', category: '', subject: '', message: '', storeRef: '', website: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const faq = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? FAQ.filter(([t]) => t.toLowerCase().includes(n)) : FAQ;
  }, [q]);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!form.category) { setError('Escolha o assunto do chamado.'); return; }
    setBusy(true);
    try {
      const { data } = await api.post('/support/tickets', { ...form, pageUrl: document.referrer || window.location.href });
      setDone(data);
    } catch (err) {
      setError(err.response?.data?.error || 'Não foi possível enviar agora. Tente de novo em instantes.');
    } finally { setBusy(false); }
  }

  return (
    <div className="sp">
      <div className="sp-top">
        <strong>{config.appName || 'Turbo Prospect'} · Ajuda</strong>
        <Link to={logged ? '/' : '/login'}>{logged ? 'Voltar ao sistema' : 'Entrar'}</Link>
      </div>
      <header className="sp-hero">
        <h1>Como podemos ajudar?</h1>
        <p>Procure sua dúvida nas perguntas frequentes. Se não encontrar, abra um chamado e respondemos por e-mail.</p>
        <div className="sp-search"><input type="search" placeholder="Buscar nas perguntas frequentes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar nas perguntas frequentes" /></div>
      </header>

      <main className="sp-wrap">
        <section className="sp-card sp-faq" aria-labelledby="faq-h">
          <h2 id="faq-h">Perguntas frequentes</h2>
          {faq.length === 0 && <p className="sp-empty">Nada encontrado para &quot;{q}&quot;. Abra um chamado logo abaixo.</p>}
          {faq.map(([title, body]) => (<details key={title}><summary>{title}</summary><p>{body}</p></details>))}
        </section>

        <section className="sp-card" aria-labelledby="chamado-h">
          <h2 id="chamado-h">Abrir um chamado</h2>
          {done ? (
            <div className="sp-ok" role="status">
              <h3>Chamado enviado</h3>
              <div className="prot">{done.protocol}</div>
              <p>Guarde este protocolo. Vamos responder para <b>{form.email}</b>. {done.emailSent ? 'Também enviamos uma confirmação para o seu e-mail.' : ''}</p>
              <button className="sp-btn" onClick={() => { setDone(null); setForm({ ...form, category: '', subject: '', message: '', storeRef: '' }); }}>Abrir outro chamado</button>
            </div>
          ) : (
            <form onSubmit={submit} noValidate>
              <div className="sp-cats" role="radiogroup" aria-label="Assunto">
                {CATEGORIES.map(([k, t, d]) => (
                  <button type="button" key={k} role="radio" aria-checked={form.category === k} className={`sp-cat ${form.category === k ? 'on' : ''}`} onClick={() => setForm({ ...form, category: k })}>
                    {t}<small>{d}</small>
                  </button>
                ))}
              </div>
              <div className="sp-form">
                <label>Seu nome<input value={form.name} onChange={set('name')} autoComplete="name" required maxLength={100} /></label>
                <label>Seu e-mail<input type="email" value={form.email} onChange={set('email')} autoComplete="email" required maxLength={160} /><span className="sp-hint">A resposta chega neste e-mail.</span></label>
                <label className="full">Título<input value={form.subject} onChange={set('subject')} required maxLength={150} placeholder="Resuma em uma frase" /></label>
                <label className="full">Descreva o que aconteceu<textarea rows={6} value={form.message} onChange={set('message')} required maxLength={5000} placeholder="Conte o que você tentou fazer, o que apareceu na tela e quando foi. Quanto mais detalhes, mais rápido resolvemos." /></label>
                <label className="full">Loja, pedido ou conta relacionada (opcional)<input value={form.storeRef} onChange={set('storeRef')} maxLength={120} placeholder="Ex.: nome da loja na Nuvemshop, número do pedido" /></label>
                <div className="sp-hp" aria-hidden="true"><label>Não preencha<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} /></label></div>
                {error && <div className="sp-err full" role="alert">{error}</div>}
                <div className="full"><button className="sp-btn" disabled={busy}>{busy ? 'Enviando…' : 'Enviar chamado'}</button></div>
              </div>
            </form>
          )}
        </section>

        <section className="sp-card sp-channels">
          <strong>Outros canais</strong>
          <span>Resposta por e-mail, em dias úteis. Cada chamado recebe um protocolo para acompanhamento.</span>
          {config.supportContact && <span>Contato direto: {config.supportContact}</span>}
        </section>
      </main>
      <footer className="sp-foot"><Link to="/termos">Termos de uso</Link> · <Link to="/privacidade">Política de privacidade</Link></footer>
    </div>
  );
}
