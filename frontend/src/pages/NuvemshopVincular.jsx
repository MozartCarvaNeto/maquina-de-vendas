// frontend/src/pages/NuvemshopVincular.jsx
// Chega aqui o lojista que acabou de instalar o app TurboNotas na Nuvemshop.
// Ele entra (ou cria conta) no Turbo Prospect e confirma o vínculo da loja com a conta.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import Brand from '../components/brand/Brand';
import './Auth.css';

export default function NuvemshopVincular() {
  const [params] = useSearchParams();
  const location = useLocation();
  const t = params.get('t') || '';
  const logged = Boolean(localStorage.getItem('mdv_token'));
  const [store, setStore] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [terms, setTerms] = useState(false);
  const [pendingMsg, setPendingMsg] = useState('');
  const navigate = useNavigate();
  const next = encodeURIComponent(`${location.pathname}${location.search}`);

  useEffect(() => {
    if (!t) { setError('Link inválido. Abra o app TurboNotas pelo painel da sua loja Nuvemshop.'); return; }
    api.get('/nuvemshop/pending', { params: { t } })
      .then((r) => setStore(r.data))
      .catch((e) => setError(e.response?.data?.error || 'Não foi possível validar o link.'));
  }, [t]);

  // Instalação sem senha: cria a conta com o e-mail da loja e já entra.
  async function quickStart() {
    setBusy(true); setError('');
    try {
      const { data } = await api.post('/nuvemshop/quick-start', { t, acceptTerms: terms });
      if (data.pending) { setPendingMsg(data.message); return; }
      localStorage.setItem('mdv_token', data.token);
      localStorage.setItem('mdv_user', JSON.stringify(data.user));
      if (data.restricted) {
        localStorage.setItem('mdv_restricted', '1');
        navigate('/assinatura');
      } else {
        localStorage.removeItem('mdv_restricted');
        if (data.entryUrl && !data.needsPlan) window.location.href = data.entryUrl; // abre o TurboNotas
        else navigate('/notas-fiscais');
      }
    } catch (e) {
      setError(e.response?.data?.error || 'Não foi possível criar a conta.');
    } finally { setBusy(false); }
  }

  async function confirmar() {
    setBusy(true); setError('');
    try {
      const { data } = await api.post('/nuvemshop/link', { t });
      setDone(data);
    } catch (e) {
      setError(e.response?.data?.error || 'Não foi possível vincular a loja.');
    } finally { setBusy(false); }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        <h1>Conectar sua loja ao TurboNotas</h1>
        {error && <div className="auth-error" role="alert">{error}</div>}
        {!error && !store && <p>Validando…</p>}
        {pendingMsg && <p role="status">{pendingMsg}</p>}
        {store && !done && !pendingMsg && (
          <>
            <p>Loja Nuvemshop: <strong>{store.storeName}</strong></p>
            {store.canQuickStart && !logged && (
              <>
                <p>Vamos criar sua conta com o e-mail da loja: <strong>{store.storeEmail}</strong>. Sem senha agora: você já entra, e enviamos um e-mail para criar a senha quando quiser.</p>
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, margin: '10px 0' }}>
                  <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} style={{ width: 'auto', marginTop: 3 }} />
                  <span>Li e aceito os <Link to="/termos" target="_blank">Termos de Uso</Link> e a <Link to="/privacidade" target="_blank">Política de Privacidade</Link>.</span>
                </label>
                <button className="btn-primary" style={{ width: '100%' }} onClick={quickStart} disabled={busy || !terms}>{busy ? 'Criando…' : 'Continuar com este e-mail'}</button>
                <p style={{ fontSize: 13, marginTop: 14 }}>Já tem conta no Turbo Prospect? <Link to={`/login?next=${next}`}>Entrar</Link></p>
              </>
            )}
            {store.emailTaken && !logged && <p>Já existe uma conta com o e-mail da loja ({store.storeEmail ? store.storeEmail : 'cadastrado'}). Entre nela para vincular a loja.</p>}
            {!(store.canQuickStart && !logged) && (!logged ? (
              <>
                <p>Entre na sua conta do Turbo Prospect para vincular esta loja. Ainda não tem conta? Crie em poucos segundos.</p>
                <Link className="btn-primary" style={{ display: 'block', textAlign: 'center', marginBottom: 8 }} to={`/login?next=${next}`}>Entrar</Link>
                <Link style={{ display: 'block', textAlign: 'center' }} to={`/registrar?next=${next}`}>Criar conta</Link>
              </>
            ) : (
              <>
                <p>Os pedidos pagos desta loja serão importados como rascunhos de nota fiscal na sua conta.</p>
                <button className="btn-primary" style={{ width: '100%' }} onClick={confirmar} disabled={busy}>
                  {busy ? 'Vinculando…' : 'Vincular esta loja à minha conta'}
                </button>
              </>
            ))}
          </>
        )}
        {done && (
          <>
            <p>Loja <strong>{done.storeName}</strong> vinculada.</p>
            {done.needsPlan ? (
              <>
                <p>Falta contratar um plano de NF-e para emitir as notas.</p>
                <Link className="btn-primary" style={{ display: 'block', textAlign: 'center' }} to="/notas-fiscais">Escolher plano de NF-e</Link>
              </>
            ) : (
              <a className="btn-primary" style={{ display: 'block', textAlign: 'center' }} href={done.entryUrl}>Abrir o TurboNotas</a>
            )}
          </>
        )}
      </div>
    </div>
  );
}
