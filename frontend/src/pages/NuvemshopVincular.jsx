// frontend/src/pages/NuvemshopVincular.jsx
// Chega aqui o lojista que acabou de instalar o app TurboNotas na Nuvemshop.
// Ele entra (ou cria conta) no Turbo Prospect e confirma o vínculo da loja com a conta.
import { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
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
  const next = encodeURIComponent(`${location.pathname}${location.search}`);

  useEffect(() => {
    if (!t) { setError('Link inválido. Abra o app TurboNotas pelo painel da sua loja Nuvemshop.'); return; }
    api.get('/nuvemshop/pending', { params: { t } })
      .then((r) => setStore(r.data))
      .catch((e) => setError(e.response?.data?.error || 'Não foi possível validar o link.'));
  }, [t]);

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
        {store && !done && (
          <>
            <p>Loja Nuvemshop: <strong>{store.storeName}</strong></p>
            {!logged ? (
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
            )}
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
