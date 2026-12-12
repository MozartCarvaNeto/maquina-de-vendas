// frontend/src/pages/Register.jsx
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { safeNext } from '../utils/safeNext';
import api from '../services/api';
import PasswordInput from '../components/auth/PasswordInput';
import usePublicConfig from '../hooks/usePublicConfig';
import Brand from '../components/brand/Brand';
import './Auth.css';

export default function Register() {
  const [name, setName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [error, setError] = useState('');
  const [pendingMessage, setPendingMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const config = usePublicConfig();

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { data } = await api.post('/auth/register', { name, companyName, email, password, acceptTerms, ref: (() => { try { return new URLSearchParams(window.location.search).get('ref') || localStorage.getItem('mdv_ref') || undefined; } catch { return undefined; } })() });
      // Cadastro aguardando aprovação do administrador: não há login ainda.
      if (data.pending) {
        setPendingMessage(data.message);
        return;
      }
      localStorage.setItem('mdv_token', data.token);
      localStorage.setItem('mdv_user', JSON.stringify(data.user));
      navigate(next || '/');
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao criar conta');
    } finally {
      setLoading(false);
    }
  }

  if (pendingMessage) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <Link className="auth-back" to="/login">← Voltar ao login</Link>
          <Brand variant="auth" />
          <p>Cadastro recebido</p>
          <div className="auth-success">{pendingMessage}</div>
          <p className="auth-footer">
            <Link to="/login">Ir para o login</Link>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Link className="auth-back" to="/login">← Voltar ao login</Link>
        <Brand variant="auth" />
        <p>Crie a conta da sua empresa</p>

        {error && <div className="auth-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <label>Seu nome</label>
          <input value={name} onChange={(e) => setName(e.target.value)} required />

          <label>Nome da empresa (opcional)</label>
          <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Se vazio, usa seu nome" />

          <label>E-mail</label>
          <input
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />

          <label>Senha</label>
          <PasswordInput
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={6}
            required
          />

          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, margin: '8px 0' }}>
            <input type="checkbox" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} required style={{ width: 'auto', marginTop: 3 }} />
            <span>Li e concordo com os <Link to="/termos" target="_blank">Termos de Uso</Link> e a <Link to="/privacidade" target="_blank">Política de Privacidade</Link>.</span>
          </label>

          <button className="btn-primary" type="submit" disabled={loading || !acceptTerms}>
            {loading ? 'Criando...' : 'Criar conta'}
          </button>
        </form>

        <p className="auth-footer">
          Você será cadastrado como <strong>owner</strong> (administrador principal) e depois pode convidar sua equipe pela tela Equipe.
        </p>
        <p className="auth-footer">
          Já tem conta? <Link to={next ? `/login?next=${encodeURIComponent(next)}` : '/login'}>Entrar</Link>
        </p>
      </div>
    </div>
  );
}