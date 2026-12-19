// backend/src/middlewares/securityHeaders.js
// Cabeçalhos básicos de proteção (o equivalente leve do "helmet", sem dependência nova).
// Sem Content-Security-Policy de propósito: o app carrega fontes/imagens/embeds de vários lugares e uma CSP
// errada quebraria telas; ela fica como melhoria futura, testada em staging.
module.exports = function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');                 // ninguém embute o app em outro site (clickjacking)
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=()');  // microfone liberado: telefone no navegador
  res.removeHeader('X-Powered-By');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000'); // 180 dias; só quando a conexão é https
  next();
};
