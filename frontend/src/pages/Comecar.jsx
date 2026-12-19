// frontend/src/pages/Comecar.jsx — assistente de início: do cadastro ao robô respondendo, em 4 passos.
import { SEGMENTOS, segmentoPorId } from '../utils/segmentos';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../services/api';
import { useSocket } from '../hooks/useSocket';
import './Comecar.css';

const OBJETIVOS = [
  { id: 'vender', label: 'Vender', desc: 'Tira dúvidas e conduz até o fechamento' },
  { id: 'agendar', label: 'Agendar', desc: 'Leva o cliente a marcar visita ou conversa' },
  { id: 'qualificar', label: 'Filtrar interessados', desc: 'Descobre quem tem perfil antes de chamar um vendedor' },
  { id: 'suporte', label: 'Atender clientes', desc: 'Responde dúvidas e pedidos de quem já comprou' }
];
const TONS = [
  { id: 'cordial', label: 'Educado e acolhedor' },
  { id: 'descontraido', label: 'Descontraído' },
  { id: 'consultivo', label: 'Consultivo, sem pressão' },
  { id: 'formal', label: 'Formal' }
];
const PASSOS = ['Seu negócio', 'WhatsApp', 'Teste a IA', 'Ligar o robô'];

export default function Comecar() {
  const navigate = useNavigate();
  const user = JSON.parse(localStorage.getItem('mdv_user') || '{}');
  const { socket } = useSocket(user.accountId);

  const [passo, setPasso] = useState(0);
  const [campanha, setCampanha] = useState(null);
  const [erro, setErro] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ company: '', offer: '', site: '', objective: 'vender', tone: 'cordial' });
  const [segmento, setSegmento] = useState('');

  const [conexoes, setConexoes] = useState([]);
  const [qr, setQr] = useState(null);
  const [conexaoId, setConexaoId] = useState(null);
  const [qrMsg, setQrMsg] = useState('');

  const [ia, setIa] = useState(null);
  const [chat, setChat] = useState([]);
  const [texto, setTexto] = useState('');
  const [ligado, setLigado] = useState(false);
  const fimChat = useRef(null);

  const carregar = useCallback(async () => {
    try {
      const [c, w, i] = await Promise.all([
        api.get('/campaigns'),
        api.get('/whatsapp/connections'),
        api.get('/settings/ai/included').catch(() => ({ data: { available: false } }))
      ]);
      const lista = c.data.campaigns || [];
      const existente = lista.find((x) => x.isDefault) || lista[0] || null;
      if (existente) {
        setCampanha(existente);
        setForm((f) => ({
          ...f,
          company: existente.botConfig?.company || existente.enterpriseName || f.company,
          offer: existente.botConfig?.offer || f.offer
        }));
      }
      setConexoes(w.data.connections || []);
      setIa(i.data);
    } catch {
      setErro('Não foi possível carregar seus dados agora. Atualize a página.');
    }
  }, []);
  useEffect(() => { carregar(); }, [carregar]);

  const conectado = conexoes.some((c) => c.status === 'conectado');

  // QR Code: chega pelo socket; se o socket falhar, a consulta a cada 4 s também detecta a conexão.
  useEffect(() => {
    if (!socket) return undefined;
    const onQr = ({ connectionId, qr: img }) => { if (connectionId === conexaoId) { setQr(img); setQrMsg(''); } };
    const onStatus = ({ connectionId, status, message }) => {
      if (connectionId !== conexaoId) return;
      if (status === 'conectado') { setQr(null); carregar(); }
      if (status === 'erro') setQrMsg(message || 'Não foi possível gerar o QR Code. Tente de novo.');
    };
    socket.on('whatsapp:qr', onQr);
    socket.on('whatsapp:status', onStatus);
    return () => { socket.off('whatsapp:qr', onQr); socket.off('whatsapp:status', onStatus); };
  }, [socket, conexaoId, carregar]);
  useEffect(() => {
    if (passo !== 1 || conectado || !conexaoId) return undefined;
    const t = setInterval(carregar, 4000);
    return () => clearInterval(t);
  }, [passo, conectado, conexaoId, carregar]);
  useEffect(() => { fimChat.current?.scrollIntoView({ behavior: 'smooth' }); }, [chat]);

  function escolherSegmento(id) {
    const seg = segmentoPorId(id);
    setSegmento(id);
    if (!seg) return;
    setForm((f) => ({ ...f, offer: seg.offer || f.offer, objective: seg.objective, tone: seg.tone }));
  }

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function criarAtendente(e) {
    e.preventDefault();
    setErro('');
    if (!form.company.trim() || !form.offer.trim()) { setErro('Conte o nome do negócio e o que você vende.'); return; }
    setBusy(true);
    try {
      const corpo = {
        name: `Atendimento ${form.company.trim()}`.slice(0, 120),
        enterpriseName: form.company.trim(),
        sourceType: 'organico',
        active: true,
        isDefault: true,
        botEnabled: false,
        catalogUrl: form.site.trim() || null,
        botConfig: {
          ...(campanha?.botConfig || {}),
          ...(() => { const g = segmentoPorId(segmento); return g ? { audience: g.audience, rules: g.rules, forbidden: g.forbidden, faq: g.faq, handoff: g.handoff, closing: g.closing } : {}; })(),
          company: form.company.trim(), offer: form.offer.trim(), objective: form.objective, tone: form.tone, persona: 'Assistente'
        }
      };
      const { data } = campanha
        ? await api.put(`/campaigns/${campanha.id}`, corpo)
        : await api.post('/campaigns', corpo);
      setCampanha(data.campaign);
      if (data.catalogWarning) setErro(`Atendente criado, mas não consegui ler o site: ${data.catalogWarning} Você pode tentar de novo depois.`);
      setPasso(1);
    } catch (err) {
      setErro(err.response?.data?.error || 'Não foi possível salvar. Tente de novo.');
    } finally { setBusy(false); }
  }

  async function gerarQr() {
    setErro(''); setQrMsg('Gerando QR Code… pode levar até 15 segundos.'); setBusy(true);
    try {
      const { data } = await api.post('/whatsapp/connections', { instanceName: 'principal' });
      setConexaoId(data.connection.id);
    } catch (err) {
      setQrMsg('');
      setErro(err.response?.data?.error || 'Não foi possível iniciar a conexão.');
    } finally { setBusy(false); }
  }

  async function enviarTeste(e) {
    e.preventDefault();
    const msg = texto.trim();
    if (!msg || busy) return;
    setErro(''); setTexto(''); setBusy(true);
    const historico = chat.map((m) => ({ role: m.de === 'cliente' ? 'user' : 'model', text: m.texto }));
    setChat((c) => [...c, { de: 'cliente', texto: msg }]);
    try {
      const { data } = await api.post('/campaigns/test', {
        message: msg,
        history: historico,
        // o teste usa o rascunho enviado aqui: manda os dados salvos da campanha
        campaign: campanha && {
          id: campanha.id, name: campanha.name, enterpriseName: campanha.enterpriseName, botPrompt: campanha.botPrompt,
          firstMessage: campanha.firstMessage, catalogUrl: campanha.catalogUrl, botConfig: campanha.botConfig,
          qualificationRules: campanha.qualificationRules, sourceType: campanha.sourceType
        }
      });
      setChat((c) => [...c, { de: 'ia', texto: data.reply || '(sem resposta)' }]);
    } catch (err) {
      setErro(err.response?.data?.error || 'A IA não respondeu agora.');
    } finally { setBusy(false); }
  }

  async function ligarRobo() {
    setBusy(true); setErro('');
    try {
      const corpo = { botEnabled: true };
      const conexao = conexoes.find((c) => c.status === 'conectado');
      if (conexao) corpo.whatsappConnectionId = conexao.id;
      await api.put(`/campaigns/${campanha.id}`, corpo);
      setLigado(true);
    } catch (err) {
      setErro(err.response?.data?.error || 'Não foi possível ligar o robô.');
    } finally { setBusy(false); }
  }

  const progresso = Math.round(((passo + (ligado ? 1 : 0)) / PASSOS.length) * 100);

  return (
    <div className="cm-page">
      <header className="cm-head">
        <h1>Vamos colocar seu atendente para trabalhar</h1>
        <p>Quatro passos, uns 3 minutos. Não precisa de chave nenhuma nem de configuração técnica.</p>
        <ol className="cm-steps" aria-label="Passos">
          {PASSOS.map((p, i) => (
            <li key={p} className={i === passo ? 'is-now' : i < passo || (i === 3 && ligado) ? 'is-done' : ''}>
              <button type="button" onClick={() => (i <= passo || campanha) && setPasso(i)} disabled={i > passo && !campanha}>{p}</button>
            </li>
          ))}
        </ol>
        <div className="cm-bar" role="progressbar" aria-valuenow={progresso} aria-valuemin="0" aria-valuemax="100"><div style={{ width: `${progresso}%` }} /></div>
      </header>

      {erro && <div className="cm-alert" role="alert">{erro}</div>}

      {passo === 0 && (
        <form className="cm-card" onSubmit={criarAtendente}>
          <h2>Conte sobre seu negócio</h2>
          <p className="cm-help">É com isso que a IA aprende a falar com seus clientes. Dá para mudar tudo depois em Campanhas.</p>
          <fieldset>
            <legend>Qual é o seu tipo de negócio? <span className="cm-opt">(já preenche regras e respostas prontas)</span></legend>
            <div className="cm-options">
              {SEGMENTOS.map((g) => (
                <label key={g.id} className={`cm-option ${segmento === g.id ? 'is-on' : ''}`}>
                  <input type="radio" name="seg" checked={segmento === g.id} onChange={() => escolherSegmento(g.id)} />
                  <strong>{g.emoji} {g.label}</strong>
                </label>
              ))}
            </div>
          </fieldset>
          <label>Nome do negócio
            <input value={form.company} onChange={set('company')} maxLength={120} placeholder="Ex.: Mutantes Tattoo & Piercing" required />
          </label>
          <label>O que você vende e para quem?
            <textarea value={form.offer} onChange={set('offer')} rows={5} maxLength={3000} required
              placeholder="Ex.: Joias de piercing em titânio e aço cirúrgico, para estúdios e para o consumidor final. Frete grátis acima de R$ 200. Atendemos de segunda a sábado, das 10h às 19h." />
          </label>
          <label>Site ou loja online <span className="cm-opt">(opcional — a IA lê o site e responde com seus produtos)</span>
            <input value={form.site} onChange={set('site')} placeholder="www.seusite.com.br" />
          </label>
          <fieldset>
            <legend>O que o atendente deve fazer?</legend>
            <div className="cm-options">
              {OBJETIVOS.map((o) => (
                <label key={o.id} className={`cm-option ${form.objective === o.id ? 'is-on' : ''}`}>
                  <input type="radio" name="obj" checked={form.objective === o.id} onChange={() => setForm({ ...form, objective: o.id })} />
                  <strong>{o.label}</strong><span>{o.desc}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label>Jeito de falar
            <select value={form.tone} onChange={set('tone')}>{TONS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
          </label>
          <div className="cm-actions"><button className="btn-primary" disabled={busy}>{busy ? 'Salvando…' : campanha ? 'Salvar e continuar' : 'Criar meu atendente'}</button></div>
        </form>
      )}

      {passo === 1 && (
        <div className="cm-card">
          <h2>Conecte seu WhatsApp</h2>
          {conectado ? (
            <>
              <p className="cm-ok">✅ WhatsApp conectado{conexoes.find((c) => c.status === 'conectado')?.phone ? ` (${conexoes.find((c) => c.status === 'conectado').phone})` : ''}.</p>
              <div className="cm-actions"><button className="btn-primary" onClick={() => setPasso(2)}>Continuar</button></div>
            </>
          ) : (
            <>
              <ol className="cm-howto">
                <li>Clique em <strong>Gerar QR Code</strong>.</li>
                <li>No celular, abra o WhatsApp › <strong>Aparelhos conectados</strong> › <strong>Conectar um aparelho</strong>.</li>
                <li>Aponte a câmera para o código que aparecer aqui.</li>
              </ol>
              {qr ? <img src={qr} alt="QR Code do WhatsApp" className="cm-qr" /> : qrMsg && <p className="cm-help">{qrMsg}</p>}
              <div className="cm-actions">
                <button className="btn-primary" onClick={gerarQr} disabled={busy}>{conexaoId ? 'Gerar outro QR Code' : 'Gerar QR Code'}</button>
                <button className="btn-outline" onClick={() => setPasso(2)}>Pular por enquanto</button>
              </div>
              <p className="cm-help">Prefere a API oficial da Meta? Ela fica em <Link to="/conexoes">Conexões</Link>.</p>
            </>
          )}
        </div>
      )}

      {passo === 2 && (
        <div className="cm-card">
          <h2>Teste a IA como se fosse seu cliente</h2>
          <p className="cm-help">Escreva uma pergunta que seus clientes fazem. Nada é enviado a ninguém.</p>
          {ia?.available && <p className="cm-chip">IA já incluída no seu plano · {ia.remaining} de {ia.limit} respostas restantes neste mês</p>}
          <div className="cm-chat" aria-live="polite">
            {chat.length === 0 && <p className="cm-empty">Ex.: “Oi, vocês entregam em Curitiba? Quanto custa?”</p>}
            {chat.map((m, i) => <div key={i} className={`cm-msg ${m.de}`}>{m.texto}</div>)}
            {busy && <div className="cm-msg ia cm-typing">digitando…</div>}
            <div ref={fimChat} />
          </div>
          <form className="cm-send" onSubmit={enviarTeste}>
            <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Digite como o cliente digitaria" maxLength={600} />
            <button className="btn-primary" disabled={busy || !texto.trim()}>Enviar</button>
          </form>
          <div className="cm-actions">
            <button className="btn-outline" onClick={() => setPasso(0)}>Ajustar meu negócio</button>
            <button className="btn-primary" onClick={() => setPasso(3)} disabled={chat.length === 0}>Gostei, continuar</button>
          </div>
        </div>
      )}

      {passo === 3 && (
        <div className="cm-card">
          {!ligado ? (
            <>
              <h2>Ligar o robô</h2>
              <p>Quando alguém escrever para o seu WhatsApp{conectado ? '' : ' (conecte no passo 2 antes)'}, o atendente responde sozinho, faz as perguntas certas e chama você quando o cliente quer fechar.</p>
              <p className="cm-help">Dá para desligar a qualquer momento em Campanhas. Se um atendente humano assumir a conversa, o robô para.</p>
              <div className="cm-actions">
                <button className="btn-outline" onClick={() => setPasso(1)}>Voltar</button>
                <button className="btn-primary" onClick={ligarRobo} disabled={busy || !campanha}>{busy ? 'Ligando…' : 'Ligar agora'}</button>
              </div>
            </>
          ) : (
            <>
              <h2>🚀 Pronto! Seu atendente está no ar</h2>
              <p>Agora é trazer clientes. Escolha o próximo passo:</p>
              <div className="cm-next">
                <button className="btn-primary" onClick={() => navigate('/contatos')}>Importar meus contatos</button>
                <button className="btn-outline" onClick={() => navigate('/buscar-empresas')}>Buscar empresas para prospectar</button>
                <button className="btn-outline" onClick={() => navigate('/disparos')}>Fazer meu primeiro disparo</button>
                <button className="btn-outline" onClick={() => navigate('/')}>Ir para o painel</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
