// frontend/src/pages/LojaOnline.jsx
//
// Loja online: conecta Nuvemshop / Shopify / WooCommerce, mostra o catálogo que a IA usa nas conversas
// e cria promoções. Nada vai para a loja sem o clique em "Aplicar na loja".
import { useState, useEffect, useCallback } from 'react';
import api from '../services/api';
import './Assinatura.css';
import './LojaOnline.css';

const money = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const when = (v) => (v ? new Date(v).toLocaleString('pt-BR') : 'nunca');
const PLATFORMS = {
  nuvemshop: {
    name: 'Nuvemshop',
    fields: [['storeId', 'ID da loja (só números)'], ['accessToken', 'Token de acesso']],
    help: 'Se você instalou o app TurboNotas na Nuvemshop, a loja aparece aqui sozinha. Também dá para conectar com o token de um app seu (permissões de produtos: leitura e escrita).'
  },
  shopify: {
    name: 'Shopify',
    fields: [['shop', 'Endereço (minhaloja.myshopify.com)'], ['accessToken', 'Token de acesso (shpat_...)']],
    help: 'Crie um app personalizado no painel da Shopify com as permissões read_products e write_products e cole o token.'
  },
  woocommerce: {
    name: 'WooCommerce',
    fields: [['url', 'Endereço da loja (https://...)'], ['consumerKey', 'Consumer key (ck_...)'], ['consumerSecret', 'Consumer secret (cs_...)']],
    help: 'WooCommerce > Configurações > Avançado > API REST > Adicionar chave, com permissão de Leitura/Gravação. A loja precisa usar https.'
  }
};
const STATUS = { pending: 'Aguardando você', applied: 'Aplicada na loja', failed: 'Falhou', rejected: 'Recusada', reverted: 'Revertida' };

export default function LojaOnline() {
  const [conns, setConns] = useState([]);
  const [tab, setTab] = useState('produtos');
  const [products, setProducts] = useState({ total: 0, products: [] });
  const [changes, setChanges] = useState([]);
  const [q, setQ] = useState('');
  const [onlyPromo, setOnlyPromo] = useState(false);
  const [sel, setSel] = useState({});
  const [percent, setPercent] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [platform, setPlatform] = useState('shopify');
  const [form, setForm] = useState({});
  const [newProd, setNewProd] = useState({ connectionId: '', name: '', description: '', price: '' });

  const fail = (e) => setErr(e.response?.data?.error || 'Algo deu errado. Tente de novo.');
  const loadConns = useCallback(() => api.get('/store-catalog/connections').then((r) => setConns(r.data)).catch(fail), []);
  const loadProducts = useCallback(() => api.get('/store-catalog/products', { params: { q, onlyPromo: onlyPromo ? 1 : 0, pageSize: 100 } }).then((r) => setProducts(r.data)).catch(fail), [q, onlyPromo]);
  const loadChanges = useCallback(() => api.get('/store-catalog/changes').then((r) => setChanges(r.data)).catch(fail), []);

  useEffect(() => { loadConns(); loadChanges(); }, [loadConns, loadChanges]);
  useEffect(() => { const t = setTimeout(loadProducts, 250); return () => clearTimeout(t); }, [loadProducts]);

  async function run(key, fn, ok) {
    setBusy(key); setErr(''); setMsg('');
    try { await fn(); if (ok) setMsg(ok); } catch (e) { fail(e); } finally { setBusy(''); }
  }

  const connect = (e) => { e.preventDefault(); return run('connect', async () => { await api.post('/store-catalog/connections', { platform, ...form }); setForm({}); await loadConns(); await loadProducts(); }, 'Loja conectada e catálogo sincronizado. A IA já pode usar esses produtos.'); };
  const sync = (c) => run(`sync${c.id}`, async () => { await api.post(`/store-catalog/connections/${c.id}/sync`); await loadConns(); await loadProducts(); }, 'Catálogo atualizado.');
  const toggleAi = (c) => run(`ai${c.id}`, async () => { await api.patch(`/store-catalog/connections/${c.id}`, { useForAi: !c.useForAi }); await loadConns(); });
  const disconnect = (c) => { if (!window.confirm(`Desconectar ${c.label || PLATFORMS[c.platform].name}? O catálogo salvo aqui será apagado (a loja não é alterada).`)) return null; return run(`del${c.id}`, async () => { await api.delete(`/store-catalog/connections/${c.id}`); await loadConns(); await loadProducts(); }, 'Loja desconectada.'); };

  const chosen = Object.keys(sel).filter((k) => sel[k]);
  const proposePercent = () => run('prop', async () => {
    await api.post('/store-catalog/promotions', { items: chosen.map((productId) => ({ productId, percent })) });
    setSel({}); await loadChanges(); setTab('propostas');
  }, 'Promoções criadas como proposta. Revise e confirme na aba "Propostas".');
  const proposeOne = (p, clear) => {
    let promoPrice = null;
    if (!clear) { promoPrice = window.prompt(`Preço promocional de "${p.name}" (preço normal ${money(p.priceCents)}):`); if (!promoPrice) return null; }
    return run('prop', async () => { await api.post('/store-catalog/promotions', { items: [{ productId: p.id, promoPrice, clear }] }); await loadChanges(); setTab('propostas'); }, 'Proposta criada. Confirme na aba "Propostas".');
  };
  const applyOne = (c) => run(`ap${c.id}`, async () => { await api.post(`/store-catalog/changes/${c.id}/apply`); await Promise.all([loadChanges(), loadProducts()]); }, 'Aplicado na loja.');
  const applyAll = () => run('apall', async () => {
    const ids = changes.filter((c) => c.status === 'pending').map((c) => c.id);
    const { data } = await api.post('/store-catalog/changes/apply', { ids });
    const bad = data.filter((r) => !r.ok);
    await Promise.all([loadChanges(), loadProducts()]);
    if (bad.length) setErr(`${bad.length} alteração(ões) falharam: ${bad[0].error}`);
  }, 'Alterações enviadas para a loja.');
  const act = (c, what) => run(`${what}${c.id}`, async () => { await api.post(`/store-catalog/changes/${c.id}/${what}`); await Promise.all([loadChanges(), loadProducts()]); }, what === 'revert' ? 'Preço anterior restaurado na loja.' : '');
  const createProduct = (e) => { e.preventDefault(); return run('create', async () => { await api.post('/store-catalog/products', newProd); setNewProd({ ...newProd, name: '', description: '', price: '' }); await loadChanges(); setTab('propostas'); }, 'Produto proposto. Confirme na aba "Propostas" (ele entra na loja como rascunho).'); };

  const pending = changes.filter((c) => c.status === 'pending');
  const history = changes.filter((c) => c.status !== 'pending');

  return (
    <div className="sub-page"><div className="sub-container">
      <div className="sub-header"><div>
        <h1>🛍️ Loja online</h1>
        <p>Conecte sua loja para a IA responder com seus produtos, preços e estoque reais — e crie promoções direto daqui.</p>
      </div></div>
      {err && <div className="sub-alert" role="alert">{err}</div>}
      {msg && <div className="sub-ok">{msg}</div>}

      <div className="sub-card">
        <h2>Lojas conectadas</h2>
        {conns.length === 0 && <p>Nenhuma loja conectada ainda. Conecte abaixo.</p>}
        {conns.map((c) => (
          <div className="lo-conn" key={c.id}>
            <div>
              <strong>{PLATFORMS[c.platform]?.name || c.platform}</strong> {c.label && c.label !== PLATFORMS[c.platform]?.name ? `— ${c.label}` : ''}
              <small>{c.productCount} produtos · atualizado {when(c.lastSyncAt)} {c.source === 'app' ? '· via app TurboNotas' : ''}</small>
              {c.status === 'error' && <small className="lo-err">{c.lastError}</small>}
            </div>
            <div className="lo-row-actions">
              <label><input type="checkbox" checked={c.useForAi} onChange={() => toggleAi(c)} /> IA usa este catálogo</label>
              <button className="btn-secondary" onClick={() => sync(c)} disabled={busy === `sync${c.id}`}>{busy === `sync${c.id}` ? 'Sincronizando…' : 'Sincronizar agora'}</button>
              <button className="btn-secondary" onClick={() => disconnect(c)}>Desconectar</button>
            </div>
          </div>
        ))}
        <form className="lo-form" onSubmit={connect}>
          <label>Plataforma
            <select value={platform} onChange={(e) => { setPlatform(e.target.value); setForm({}); }}>
              {Object.entries(PLATFORMS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
            </select>
          </label>
          {PLATFORMS[platform].fields.map(([k, label]) => (
            <label key={k}>{label}<input value={form[k] || ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} autoComplete="off" required /></label>
          ))}
          <div style={{ alignSelf: 'end' }}><button className="btn-primary" disabled={busy === 'connect'}>{busy === 'connect' ? 'Conectando…' : 'Conectar loja'}</button></div>
        </form>
        <p className="lo-help">{PLATFORMS[platform].help} As chaves ficam guardadas criptografadas e o catálogo é atualizado sozinho a cada 3 horas.</p>
      </div>

      <div className="lo-tabs">
        {[['produtos', 'Produtos'], ['propostas', `Propostas${pending.length ? ` (${pending.length})` : ''}`], ['historico', 'Histórico'], ['novo', 'Novo produto']].map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === 'produtos' && (
        <div className="sub-card">
          <div className="lo-bar">
            <input placeholder="Buscar produto ou código" value={q} onChange={(e) => setQ(e.target.value)} />
            <label><input type="checkbox" checked={onlyPromo} onChange={(e) => setOnlyPromo(e.target.checked)} /> Só em promoção</label>
            <span>{products.total} produto(s)</span>
          </div>
          {chosen.length > 0 && (
            <div className="lo-bar">
              <strong>{chosen.length} selecionado(s)</strong>
              <input type="number" min="1" max="99" placeholder="% de desconto" value={percent} onChange={(e) => setPercent(e.target.value)} style={{ width: 130 }} />
              <button className="btn-primary" disabled={!percent || busy === 'prop'} onClick={proposePercent}>Criar promoção (proposta)</button>
            </div>
          )}
          <div className="lo-wrap"><table className="lo-table">
            <thead><tr><th /><th /><th>Produto</th><th>Preço</th><th>Estoque</th><th /></tr></thead>
            <tbody>
              {products.products.map((p) => (
                <tr key={p.id}>
                  <td><input type="checkbox" checked={Boolean(sel[p.id])} onChange={(e) => setSel({ ...sel, [p.id]: e.target.checked })} aria-label={`Selecionar ${p.name}`} /></td>
                  <td>{p.imageUrl ? <img src={p.imageUrl} alt="" /> : null}</td>
                  <td>{p.name}{p.sku ? <small style={{ display: 'block', color: '#64748b' }}>{p.sku}</small> : null}</td>
                  <td>{p.promoCents ? <><span className="lo-old">{money(p.priceCents)}</span><span className="lo-promo">{money(p.promoCents)}</span></> : money(p.priceCents)}</td>
                  <td>{p.stock === null || p.stock === undefined ? '—' : p.stock}</td>
                  <td className="lo-row-actions">
                    <button className="btn-secondary" onClick={() => proposeOne(p, false)}>Promoção</button>
                    {p.promoCents ? <button className="btn-secondary" onClick={() => proposeOne(p, true)}>Encerrar</button> : null}
                  </td>
                </tr>
              ))}
              {products.products.length === 0 && <tr><td colSpan="6">Nenhum produto. Conecte uma loja e sincronize.</td></tr>}
            </tbody>
          </table></div>
        </div>
      )}

      {tab === 'propostas' && (
        <div className="sub-card">
          <h2>Aguardando sua confirmação</h2>
          <p className="lo-help">Nada foi enviado para a loja ainda. Confira e clique em "Aplicar na loja".</p>
          {pending.length === 0 && <p>Nenhuma proposta pendente.</p>}
          {pending.length > 0 && <p><button className="btn-primary" disabled={busy === 'apall'} onClick={applyAll}>{busy === 'apall' ? 'Enviando…' : `Aplicar todas na loja (${pending.length})`}</button></p>}
          {pending.map((c) => <ChangeRow key={c.id} c={c} onApply={() => applyOne(c)} onReject={() => act(c, 'reject')} busy={busy} />)}
        </div>
      )}

      {tab === 'historico' && (
        <div className="sub-card">
          <h2>Histórico</h2>
          {history.length === 0 && <p>Nada por aqui ainda.</p>}
          {history.map((c) => <ChangeRow key={c.id} c={c} onRevert={c.status === 'applied' && c.kind === 'price' ? () => act(c, 'revert') : null} busy={busy} />)}
        </div>
      )}

      {tab === 'novo' && (
        <div className="sub-card">
          <h2>Adicionar produto à loja</h2>
          <form className="lo-form" onSubmit={createProduct}>
            <label>Loja
              <select required value={newProd.connectionId} onChange={(e) => setNewProd({ ...newProd, connectionId: e.target.value })}>
                <option value="">Escolha…</option>
                {conns.map((c) => <option key={c.id} value={c.id}>{PLATFORMS[c.platform]?.name} {c.label ? `— ${c.label}` : ''}</option>)}
              </select>
            </label>
            <label>Nome<input required value={newProd.name} onChange={(e) => setNewProd({ ...newProd, name: e.target.value })} /></label>
            <label>Preço (R$)<input required inputMode="decimal" value={newProd.price} onChange={(e) => setNewProd({ ...newProd, price: e.target.value })} /></label>
            <label style={{ gridColumn: '1 / -1' }}>Descrição<textarea rows="3" value={newProd.description} onChange={(e) => setNewProd({ ...newProd, description: e.target.value })} /></label>
            <div><button className="btn-primary" disabled={busy === 'create'}>Criar proposta</button></div>
          </form>
          <p className="lo-help">O produto entra na loja como rascunho (não publicado). Adicione fotos, estoque e publique pelo painel da loja.</p>
        </div>
      )}
    </div></div>
  );
}

function ChangeRow({ c, onApply, onReject, onRevert, busy }) {
  const a = c.after || {};
  const b = c.before || {};
  return (
    <div className="lo-conn">
      <div>
        <strong>{c.productName}</strong> <span className={`lo-badge ${c.status}`}>{STATUS[c.status] || c.status}</span>
        <small>
          {c.kind === 'create'
            ? `Novo produto por ${money(a.priceCents)}`
            : a.promoCents ? <>Promoção: <span className="lo-old">{money(a.priceCents)}</span><span className="lo-promo">{money(a.promoCents)}</span>{b.promoCents ? ` (antes em promoção a ${money(b.promoCents)})` : ''}</> : 'Encerrar promoção (volta ao preço normal)'}
        </small>
        {c.error && <small className="lo-err">{c.error}</small>}
      </div>
      <div className="lo-row-actions">
        {onApply && <button className="btn-primary" onClick={onApply} disabled={busy === `ap${c.id}`}>{busy === `ap${c.id}` ? 'Enviando…' : 'Aplicar na loja'}</button>}
        {onReject && <button className="btn-secondary" onClick={onReject}>Recusar</button>}
        {onRevert && <button className="btn-secondary" onClick={onRevert}>Reverter preço</button>}
      </div>
    </div>
  );
}
