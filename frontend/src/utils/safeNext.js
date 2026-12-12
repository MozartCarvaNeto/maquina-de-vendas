// Só aceita caminhos internos ("/algo"), nunca endereços externos ("//site" ou "https://...").
export function safeNext(value) {
  const v = String(value || '');
  return v.startsWith('/') && !v.startsWith('//') && !v.includes('\\') ? v : null;
}
