// frontend/src/components/gateway/LojaTelecom.jsx
// Loja de telefonia: o cliente compra pacotes de minutos e números sozinho; o administrador cadastra os pacotes.
import { useState, useEffect, useCallback } from 'react';
import api from '../../services/api';

const brl = (n) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const cents = (c) => brl((c || 0) / 100);
const errText = (e) => e.response?.data?.error || e.message || 'Erro';
const DIR = { saida: 'ligações feitas', entrada: 'ligações recebidas', ambos: 'feitas e recebidas' };
const STATUS = { paid: '✅ Pago', pending: '⏳ Aguardando pagamento', cancelled: '— Cancelado', refunded: '↩️ Devolvido em saldo' };
const fmtNum = (n) => {
  const d = String(n || '');
  if (d.startsWith('55') && d.length >= 12) { const ddd = d.slice(2, 4); const r = d.slice(4); return `+55 (${ddd}) ${r.slice(0, -4)}-${r.slice(-4)}`; }
  return `+${d}`;
};

function BuyBox({ pack, store, flash, reload, onClose }) {
  const [method, setMethod] = useState(store.wallet.enabled && store.wallet.balanceBrl >= pack.priceCents / 100 ? 'wallet' : 'asaas');
  const [cpf, setCpf] = useState('');
  const [numbers, setNumbers] = useState(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (pack.kind !== 'did') return;
    api.get('/gateway/store/numbers', { params: { packId: pack.id } }).then((r) => setNumbers(r.data.numbers)).catch((e) => { flash(`❌ ${errText(e)}`); setNumbers([]); });
  }, [pack, flash]);
  const go = async () => {
    setBusy(true);
    try {
      const r = (await api.post('/gateway/store/purchase', { packId: pack.id, method, cpfCnpj: cpf, didNumber: pick })).data;
      if (r.paid) flash('✅ Compra concluída! Já está na sua conta.');
      else { if (r.payUrl) window.open(r.payUrl, '_blank', 'noopener'); flash('✅ Cobrança criada. Pague na página que abriu (Pix, cartão ou boleto): quando confirmar, o pacote entra sozinho em instantes.'); }
      reload(); onClose();
    } catch (e) { flash(`❌ ${errText(e)}`); }
    setBusy(false);
  };
  const canWallet = store.wallet.enabled;
  return (
    <div className="card" style={{ marginTop: 10, borderColor: 'var(--primary-600, #2563eb)' }}>
      <h4>Comprar: {pack.name} — {cents(pack.priceCents)}</h4>
      {pack.kind === 'did' && (
        <div className="gw-form">
          <label>Escolha o seu número{pack.didPrefix ? ` (começa com ${pack.didPrefix})` : ''}</label>
          {numbers === null ? <small>Carregando números…</small> : !numbers.length ? <small className="gw-err">Não há números disponíveis neste pacote agora. Tente mais tarde ou fale com o suporte.</small> : (
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Selecione…</option>
              {numbers.map((n) => <option key={n.number} value={n.number}>{fmtNum(n.number)}{n.label ? ` — ${n.label}` : ''}</option>)}
            </select>
          )}
          <small>Ao escolher, o número fica reservado para você por 30 minutos enquanto você paga.</small>
        </div>
      )}
      <div className="gw-form">
        <label>Forma de pagamento</label>
        <label><input type="radio" checked={method === 'wallet'} disabled={!canWallet} onChange={() => setMethod('wallet')} /> Usar meu saldo ({brl(store.wallet.balanceBrl)}){!canWallet && ' — ative o saldo fazendo uma recarga na aba Saldo'}</label>
        <label><input type="radio" checked={method === 'asaas'} disabled={!store.asaas} onChange={() => setMethod('asaas')} /> Pix, cartão ou boleto{!store.asaas && ' — indisponível agora'}</label>
        {method === 'asaas' && <div><label>CPF ou CNPJ (só na 1ª compra)</label><input placeholder="somente números" value={cpf} onChange={(e) => setCpf(e.target.value)} /></div>}
      </div>
      {pack.kind === 'did' && pack.monthlyCents > 0 && <p className="hint-text">A mensalidade de {cents(pack.monthlyCents)} será descontada do seu <strong>saldo</strong> todo mês. Mantenha saldo (ou ligue a recarga automática) para o número não ser suspenso.</p>}
      <div className="gw-actions">
        <button type="button" className="btn-primary" disabled={busy || (pack.kind === 'did' && !pick)} onClick={go}>{method === 'wallet' ? 'Comprar com o saldo' : 'Ir para o pagamento'}</button>
        <button type="button" className="btn-secondary-small" onClick={onClose}>Cancelar</button>
      </div>
    </div>
  );
}

function PackCard({ pack, onBuy }) {
  return (
    <div className="card" style={{ minWidth: 220, flex: '1 1 220px' }}>
      <strong>{pack.name}</strong>
      <div className="gw-balance" style={{ fontSize: 26 }}>{cents(pack.priceCents)}</div>
      {pack.kind === 'minutes'
        ? <small>{pack.minutes} minutos de {DIR[pack.direction]} · vale {pack.validDays} dias</small>
        : <small>Número de telefone para receber e fazer ligações{pack.monthlyCents > 0 ? ` · depois ${cents(pack.monthlyCents)}/mês` : ''}</small>}
      {pack.description && <p className="hint-text">{pack.description}</p>}
      <div><button type="button" className="btn-primary" onClick={() => onBuy(pack)}>Comprar</button></div>
    </div>
  );
}

const emptyPack = { id: '', kind: 'minutes', name: '', description: '', minutes: 500, direction: 'saida', validDays: 30, priceBrl: '', monthlyBrl: '', didPrefix: '', isActive: true, sortOrder: 0 };

function AdminPacks({ flash }) {
  const [data, setData] = useState({ packs: [], purchases: [] });
  const [form, setForm] = useState(null);
  const load = useCallback(async () => { try { setData((await api.get('/gateway/admin/packs')).data); } catch (e) { flash(`❌ ${errText(e)}`); } }, [flash]);
  useEffect(() => { load(); }, [load]);
  const save = async () => {
    try {
      const body = { ...form };
      if (form.id) await api.put(`/gateway/admin/packs/${form.id}`, body); else await api.post('/gateway/admin/packs', body);
      flash('✅ Pacote salvo.'); setForm(null); load();
    } catch (e) { flash(`❌ ${errText(e)}`); }
  };
  const toggle = async (p) => { try { await api.put(`/gateway/admin/packs/${p.id}`, { isActive: !p.isActive }); load(); } catch (e) { flash(`❌ ${errText(e)}`); } };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const edit = (p) => setForm({ ...p, priceBrl: (p.priceCents / 100).toFixed(2), monthlyBrl: ((p.monthlyCents || 0) / 100).toFixed(2) });
  return (
    <div className="card" style={{ marginTop: 20 }}>
      <h3>🛠️ Pacotes à venda (só administrador)</h3>
      <p className="hint-text">Crie aqui os pacotes de minutos e de números. Os clientes veem e compram sozinhos. Os números vêm do estoque (Telefonia PBX &gt; Números); se o estoque de um tipo acabar, o cliente vê “sem números disponíveis”.</p>
      <button type="button" className="btn-primary" onClick={() => setForm({ ...emptyPack })}>+ Novo pacote</button>
      {form && (
        <div className="gw-form">
          <div className="gw-row">
            <div><label>Tipo</label><select value={form.kind} onChange={set('kind')} disabled={!!form.id}><option value="minutes">Pacote de minutos</option><option value="did">Número de telefone</option><option value="ia">Pacote de respostas da IA</option></select></div>
            <div><label>Nome (o cliente vê)</label><input value={form.name} onChange={set('name')} placeholder={form.kind === 'minutes' ? 'Ex.: 500 minutos' : form.kind === 'ia' ? 'Ex.: +1.000 respostas da IA' : 'Ex.: Número de São Paulo (11)'} /></div>
            <div><label>Preço (R$)</label><input value={form.priceBrl} onChange={set('priceBrl')} placeholder="mínimo 5,00" /></div>
          </div>
          {form.kind === 'ia' ? (
            <div className="gw-row">
              <div><label>Respostas da IA</label><input value={form.minutes ?? ''} onChange={set('minutes')} /></div>
              <div><label>Validade (dias)</label><input value={form.validDays} onChange={set('validDays')} /></div>
            </div>
          ) : form.kind === 'minutes' ? (
            <div className="gw-row">
              <div><label>Minutos</label><input value={form.minutes ?? ''} onChange={set('minutes')} /></div>
              <div><label>Vale para</label><select value={form.direction} onChange={set('direction')}><option value="saida">Ligações feitas</option><option value="entrada">Ligações recebidas</option><option value="ambos">Feitas e recebidas</option></select></div>
              <div><label>Validade (dias)</label><input value={form.validDays} onChange={set('validDays')} /></div>
            </div>
          ) : (
            <div className="gw-row">
              <div><label>Mensalidade depois do 1º mês (R$)</label><input value={form.monthlyBrl} onChange={set('monthlyBrl')} /></div>
              <div><label>Só números que começam com (opcional)</label><input value={form.didPrefix} onChange={set('didPrefix')} placeholder="5511 = São Paulo" /></div>
            </div>
          )}
          <div className="gw-row">
            <div><label>Descrição curta (opcional)</label><input value={form.description} onChange={set('description')} /></div>
            <div><label>Ordem</label><input value={form.sortOrder} onChange={set('sortOrder')} /></div>
          </div>
          {form.kind === 'did' && <small>O preço do pacote de número = ativação + 1º mês. A mensalidade é cobrada do saldo do cliente a cada mês.</small>}
          <div className="gw-actions"><button type="button" className="btn-primary" onClick={save}>Salvar</button><button type="button" className="btn-secondary-small" onClick={() => setForm(null)}>Cancelar</button></div>
        </div>
      )}
      <table className="gw-table">
        <thead><tr><th>Pacote</th><th>Detalhes</th><th>Preço</th><th>Situação</th><th /></tr></thead>
        <tbody>
          {data.packs.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.kind === 'ia' ? `${p.minutes} respostas da IA · ${p.validDays} dias` : p.kind === 'minutes' ? `${p.minutes} min · ${DIR[p.direction]} · ${p.validDays} dias` : `Número${p.didPrefix ? ` (${p.didPrefix}…)` : ''} · mensalidade ${cents(p.monthlyCents)}`}</td>
              <td>{cents(p.priceCents)}</td><td>{p.isActive ? '🟢 À venda' : '⚪ Fora de venda'}</td>
              <td className="gw-actions"><button type="button" className="btn-secondary-small" onClick={() => edit(p)}>Editar</button><button type="button" className="btn-secondary-small" onClick={() => toggle(p)}>{p.isActive ? 'Tirar de venda' : 'Pôr à venda'}</button></td>
            </tr>
          ))}
          {!data.packs.length && <tr><td colSpan={5}>Nenhum pacote cadastrado ainda.</td></tr>}
        </tbody>
      </table>
      <h4>Últimas compras</h4>
      <table className="gw-table">
        <thead><tr><th>Quando</th><th>Cliente</th><th>Pacote</th><th>Valor</th><th>Situação</th></tr></thead>
        <tbody>
          {data.purchases.map((p) => (
            <tr key={p.id}><td>{new Date(p.createdAt).toLocaleString('pt-BR')}</td><td>{p.account}</td><td>{p.name}{p.didNumber ? ` (${fmtNum(p.didNumber)})` : ''}</td><td>{cents(p.priceCents)}</td><td>{STATUS[p.status] || p.status}</td></tr>
          ))}
          {!data.purchases.length && <tr><td colSpan={5}>Sem compras ainda.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export default function LojaTab({ flash, isPlatform }) {
  const [store, setStore] = useState(null);
  const [buying, setBuying] = useState(null);
  const load = useCallback(async () => { try { setStore((await api.get('/gateway/store')).data); } catch (e) { flash(`❌ ${errText(e)}`); } }, [flash]);
  useEffect(() => { load(); }, [load]);
  if (!store) return <div className="card"><small>Carregando…</small></div>;
  const minutes = store.packs.filter((p) => p.kind === 'minutes');
  const dids = store.packs.filter((p) => p.kind === 'did');
  return (
    <div>
      <div className="card">
        <h3>🛒 Pacotes de minutos e números</h3>
        <p className="hint-text">Seu saldo de minutos: <strong>{store.minutesLeft.saida} min</strong> para ligações feitas · <strong>{store.minutesLeft.entrada} min</strong> para recebidas. Os minutos do pacote são usados antes do seu saldo em reais.</p>
        {buying && <BuyBox pack={buying} store={store} flash={flash} reload={load} onClose={() => setBuying(null)} />}
        <h4>Minutos</h4>
        <div className="gw-row">{minutes.map((p) => <PackCard key={p.id} pack={p} onBuy={setBuying} />)}{!minutes.length && <small>Nenhum pacote de minutos à venda no momento.</small>}</div>
        <h4>Números de telefone</h4>
        <div className="gw-row">{dids.map((p) => <PackCard key={p.id} pack={p} onBuy={setBuying} />)}{!dids.length && <small>Nenhum número à venda no momento.</small>}</div>
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h4>Minhas compras</h4>
        <table className="gw-table">
          <thead><tr><th>Quando</th><th>Pacote</th><th>Valor</th><th>Situação</th><th>Detalhe</th></tr></thead>
          <tbody>
            {store.purchases.map((p) => (
              <tr key={p.id}>
                <td>{new Date(p.createdAt).toLocaleString('pt-BR')}</td><td>{p.name}</td><td>{cents(p.priceCents)}</td><td>{STATUS[p.status] || p.status}</td>
                <td>{p.kind === 'did' && p.didNumber ? fmtNum(p.didNumber) : p.minutesLeft !== null ? `${p.minutesLeft} min restantes${p.expiresAt ? ` · até ${new Date(p.expiresAt).toLocaleDateString('pt-BR')}` : ''}` : ''}{p.payUrl && <a href={p.payUrl} target="_blank" rel="noopener noreferrer"> Pagar</a>}</td>
              </tr>
            ))}
            {!store.purchases.length && <tr><td colSpan={5}>Você ainda não comprou nenhum pacote.</td></tr>}
          </tbody>
        </table>
      </div>
      {isPlatform && <AdminPacks flash={flash} />}
    </div>
  );
}
