// Administração > Suporte: chamados abertos em /suporte. Responder daqui envia e-mail ao cliente.
import { useState, useEffect, useCallback } from 'react';
import api from '../../services/api';
import '../account/Account.css';
import './AdminExtras.css';

const STATUS = { open: 'Novo', in_progress: 'Em andamento', answered: 'Respondido', closed: 'Fechado' };
const when = (v) => new Date(v).toLocaleString('pt-BR');

function Ticket({ t, onChanged }) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState(t.adminNote || '');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get(`/admin/support/tickets/${t.id}`).then((r) => setFull(r.data)), [t.id]);
  useEffect(() => { if (open) load().catch(() => null); }, [open, load]);

  async function run(fn, ok) {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ text: ok }); await load(); onChanged(); }
    catch (e) { setMsg({ error: true, text: e.response?.data?.error || 'Erro.' }); await load().catch(() => null); onChanged(); }
    setBusy(false);
  }
  const setStatus = (status) => run(() => api.patch(`/admin/support/tickets/${t.id}`, { status }), 'Status atualizado.');

  return (
    <div className="ax-item">
      <header onClick={() => setOpen(!open)}>
        <span><strong>{t.protocol}</strong> · {t.subject}<br /><small>{t.name} &lt;{t.email}&gt; · {t.categoryLabel} · {when(t.createdAt)}</small></span>
        <span><span className={`ax-badge ${t.status}`}>{STATUS[t.status]}</span>{!t.emailSent && <span className="ax-badge off" title={t.emailError || ''} style={{ marginLeft: 6 }}>e-mail não saiu</span>}</span>
      </header>
      {open && (
        <div>
          {t.storeRef && <p className="acc-muted">Loja/pedido/conta: {t.storeRef}</p>}
          <div className="ax-msg">{t.message}</div>
          {(full?.replies || []).map((r) => <div key={r.id} className="ax-reply"><small>{when(r.createdAt)} {r.sentOk ? '' : '· NÃO ENVIADA'}</small><br />{r.body}</div>)}
          <label className="acc-muted" style={{ display: 'block', marginTop: 10 }}>Responder ao cliente (vai por e-mail)</label>
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} style={{ width: '100%', boxSizing: 'border-box' }} />
          <div className="acc-row">
            <button className="btn-primary" disabled={busy || text.trim().length < 2} onClick={() => run(async () => { await api.post(`/admin/support/tickets/${t.id}/reply`, { message: text }); setText(''); }, 'Resposta enviada.')}>Enviar resposta</button>
            {['in_progress', 'closed', 'open'].filter((s) => s !== t.status).map((s) => <button key={s} disabled={busy} onClick={() => setStatus(s)}>Marcar como {STATUS[s].toLowerCase()}</button>)}
          </div>
          <label className="acc-muted" style={{ display: 'block', marginTop: 10 }}>Anotação interna (o cliente não vê)</label>
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: '100%', boxSizing: 'border-box' }} />
          <div className="acc-row"><button disabled={busy} onClick={() => run(() => api.patch(`/admin/support/tickets/${t.id}`, { adminNote: note }), 'Anotação salva.')}>Salvar anotação</button>{msg && <span className={msg.error ? 'acc-msg is-error' : 'acc-muted'}>{msg.text}</span>}</div>
        </div>
      )}
    </div>
  );
}

export default function SupportPanel() {
  const [list, setList] = useState([]);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(() => api.get('/admin/support/tickets', { params: { status, q } }).then((r) => { setList(r.data); setError(''); }).catch((e) => setError(e.response?.data?.error || 'Erro ao carregar.')), [status, q]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  return (
    <div className="acc-card">
      <h2>💬 Chamados de suporte</h2>
      <p className="acc-muted">Chegam por e-mail e ficam aqui. Página pública para os clientes: <span className="ax-code">/suporte</span></p>
      <div className="ax-bar">
        <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todos</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <input placeholder="Buscar por nome, e-mail, assunto ou protocolo" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 260 }} />
        <button onClick={load}>Atualizar</button>
      </div>
      {error && <div className="acc-msg is-error">{error}</div>}
      {list.length === 0 && !error && <p className="acc-muted">Nenhum chamado por aqui.</p>}
      {list.map((t) => <Ticket key={t.id} t={t} onChanged={load} />)}
    </div>
  );
}
