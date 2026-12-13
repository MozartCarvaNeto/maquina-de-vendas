// Administração > Integrações e arquivos: tokens, arquivos de verificação e meta tags pedidos por marketplaces.
import { useState, useEffect, useCallback } from 'react';
import api from '../../services/api';
import '../account/Account.css';
import './AdminExtras.css';

const TEMPLATES = [
  { kind: 'token', key: 'NUVEMSHOP_APP_ID', label: 'Nuvemshop · App ID', hint: 'Portal de parceiros > TurboNotas > Chaves de acesso (App ID).' },
  { kind: 'token', key: 'NUVEMSHOP_CLIENT_SECRET', label: 'Nuvemshop · Client Secret', hint: 'Portal de parceiros > TurboNotas > Chaves de acesso (Client Secret).' },
  { kind: 'token', key: 'NUVEMSHOP_USER_AGENT', label: 'Nuvemshop · User-Agent', hint: 'Ex.: TurboNotas (seu-email@dominio.com). A Nuvemshop exige nome do app e e-mail de contato.' },
  { kind: 'meta', key: 'facebook-domain-verification', label: 'Meta · verificação de domínio', hint: 'Cole só o código do content="..." que a Meta mostrar.' },
  { kind: 'meta', key: 'google-site-verification', label: 'Google · verificação (meta tag)', hint: 'Cole só o código do content="..." do Google Search Console.' },
  { kind: 'file', publicPath: '/.well-known/exemplo.txt', label: 'Arquivo de verificação', hint: 'O marketplace diz o nome e o conteúdo do arquivo. Use o mesmo caminho.' }
];
const EMPTY = { kind: 'token', key: '', label: '', value: '', publicPath: '', notes: '', contentBase64: '', fileName: '' };

export default function IntegrationsVaultPanel() {
  const [items, setItems] = useState([]);
  const [form, setForm] = useState(null); // null = fechado; {id?} = abrindo
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState({});

  const load = useCallback(() => api.get('/admin/credentials').then((r) => setItems(r.data)).catch((e) => setMsg({ error: true, text: e.response?.data?.error || 'Erro ao carregar.' })), []);
  useEffect(() => { load(); }, [load]);

  const say = (text, error = false) => setMsg({ text, error });
  const origin = window.location.origin;

  function pickFile(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 1_300_000) { say('Arquivo grande demais (máximo 1,3 MB).', true); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const b64 = String(reader.result).split(',')[1] || '';
      setForm((cur) => ({ ...cur, contentBase64: b64, fileName: f.name, publicPath: cur.publicPath || `/${f.name}`, label: cur.label || f.name }));
    };
    reader.readAsDataURL(f);
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const body = { kind: form.kind, key: form.key, label: form.label, notes: form.notes, publicPath: form.publicPath, value: form.value, contentBase64: form.contentBase64, enabled: form.enabled === undefined ? true : form.enabled };
      if (form.id) await api.put(`/admin/credentials/${form.id}`, body); else await api.post('/admin/credentials', body);
      setForm(null); say('Salvo. Já está valendo.'); await load();
    } catch (err) { say(err.response?.data?.error || 'Erro ao salvar.', true); }
    setBusy(false);
  }
  const toggle = async (it) => { try { await api.patch(`/admin/credentials/${it.id}/enabled`, { enabled: !it.enabled }); await load(); } catch (err) { say(err.response?.data?.error || 'Erro.', true); } };
  const del = async (it) => { if (!window.confirm(`Apagar "${it.label}"? Isso não tem volta.`)) return; try { await api.delete(`/admin/credentials/${it.id}`); await load(); say('Apagado.'); } catch (err) { say(err.response?.data?.error || 'Erro.', true); } };
  const reveal = async (it) => { if (shown[it.id] !== undefined) { setShown({ ...shown, [it.id]: undefined }); return; } try { const { data } = await api.get(`/admin/credentials/${it.id}/reveal`); setShown({ ...shown, [it.id]: data.value }); } catch (err) { say(err.response?.data?.error || 'Erro.', true); } };

  const startFrom = (t) => setForm({ ...EMPTY, ...t, fileName: '' });

  return (
    <div className="acc-card">
      <h2>🔑 Integrações e arquivos</h2>
      <p className="acc-muted">Cadastre aqui o que marketplaces e plataformas pedem para conectar o app (tokens, arquivos de verificação, meta tags) e ligue ou desligue quando quiser. Tokens ficam criptografados. Variáveis do <span className="ax-code">.env</span> têm prioridade sobre as daqui.</p>
      {msg && <div className={msg.error ? 'acc-msg is-error' : 'acc-msg'}>{msg.text}</div>}

      {!form && (
        <div className="acc-row">
          <button className="btn-primary" onClick={() => setForm({ ...EMPTY })}>➕ Adicionar</button>
          <select defaultValue="" onChange={(e) => { if (e.target.value !== '') startFrom(TEMPLATES[Number(e.target.value)]); e.target.value = ''; }}>
            <option value="">Modelos prontos…</option>
            {TEMPLATES.map((t, i) => <option key={t.label} value={i}>{t.label}</option>)}
          </select>
        </div>
      )}

      {form && (
        <form onSubmit={save} className="ax-item">
          <strong>{form.id ? 'Editar item' : 'Novo item'}</strong>
          <div className="ax-grid">
            <label>Tipo
              <select value={form.kind} disabled={Boolean(form.id)} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="token">Token / chave (segredo)</option><option value="file">Arquivo público de verificação</option><option value="meta">Meta tag no site (verificação)</option>
              </select>
            </label>
            <label>Nome para você<input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} required maxLength={100} /></label>
            {form.kind === 'token' && <label>Nome da chave<input value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} placeholder="NUVEMSHOP_CLIENT_SECRET" required disabled={Boolean(form.id)} /></label>}
            {form.kind === 'meta' && <label>Nome da meta tag (name)<input value={(form.key || '').replace(/^meta:/, '')} onChange={(e) => setForm({ ...form, key: e.target.value })} placeholder="facebook-domain-verification" required disabled={Boolean(form.id)} /></label>}
            {form.kind === 'file' && <label>Endereço público<input value={form.publicPath || ''} onChange={(e) => setForm({ ...form, publicPath: e.target.value })} placeholder="/google123abc.html" required /></label>}
            {form.kind !== 'file' && <label className="full">{form.kind === 'meta' ? 'Conteúdo (content)' : 'Valor'} {form.id && <small>(deixe vazio para manter o atual)</small>}<input type="password" autoComplete="off" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} required={!form.id} /></label>}
            {form.kind === 'file' && (<>
              <label className="full">Enviar arquivo<input type="file" onChange={pickFile} /></label>
              <label className="full">…ou colar o conteúdo<textarea rows={3} value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /></label>
              {form.fileName && <span className="acc-muted full">Arquivo carregado: {form.fileName}</span>}
            </>)}
            <label className="full">Anotação (opcional)<input value={form.notes || ''} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={1000} /></label>
          </div>
          <div className="acc-row"><button className="btn-primary" disabled={busy}>{busy ? 'Salvando…' : 'Salvar'}</button><button type="button" onClick={() => setForm(null)}>Cancelar</button></div>
        </form>
      )}

      {items.length === 0 && <p className="acc-muted">Nada cadastrado ainda.</p>}
      {items.map((it) => (
        <div className="ax-item" key={it.id}>
          <header style={{ cursor: 'default' }}>
            <span><strong>{it.label}</strong> <small>({it.kindLabel})</small><br />
              {it.kind === 'file' ? <><span className="ax-code">{origin}{it.publicPath}</span> · <a href={`${origin}${it.publicPath}`} target="_blank" rel="noreferrer">abrir</a></> : <span className="ax-code">{it.key}</span>}
            </span>
            <span><span className={`ax-badge ${it.enabled ? 'on' : 'off'}`}>{it.enabled ? 'Habilitado' : 'Desabilitado'}</span></span>
          </header>
          {it.kind !== 'file' && <p className="acc-muted">Valor: <span className="ax-code">{shown[it.id] !== undefined ? shown[it.id] : it.preview}</span>{it.inEnv && ' · o .env já define esta chave e tem prioridade'}</p>}
          {it.notes && <p className="acc-muted">{it.notes}</p>}
          <div className="acc-row">
            <button onClick={() => toggle(it)}>{it.enabled ? 'Desabilitar' : 'Habilitar'}</button>
            <button onClick={() => setForm({ ...EMPTY, ...it, key: it.key, value: '', fileName: '' })}>Editar</button>
            {it.kind !== 'file' && <button onClick={() => reveal(it)}>{shown[it.id] !== undefined ? 'Ocultar valor' : 'Mostrar valor'}</button>}
            <button onClick={() => del(it)}>Apagar</button>
          </div>
        </div>
      ))}
    </div>
  );
}
