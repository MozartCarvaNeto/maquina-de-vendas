# Guia: app TurboNotas na loja de aplicativos da Nuvemshop

## 1. Novo projeto ou o mesmo?
**O mesmo.** O app que você cadastrou no portal de parceiros (App ID 58134) é só um *cadastro* que aponta para o seu servidor.
O código já está dentro do Turbo Prospect: mesmo servidor, mesmo Postgres (2 tabelas novas), mesmo emissor de NF-e.
O app é do tipo **externo** (abre fora do painel da Nuvemshop, na sua própria tela) — não precisa de Nexo nem Nimbus.

Observação honesta: dados da instalação/vínculo ficam no Postgres. As notas e o certificado continuam nos arquivos por conta do emissor, como já é hoje.

## 2. Como funciona
1. O lojista instala o TurboNotas na loja de apps da Nuvemshop.
2. A Nuvemshop o envia para `https://SEU-DOMINIO/api/nuvemshop/callback?code=…` (o servidor troca o code pelo token e guarda criptografado).
3. Loja nova → tela "Conectar sua loja ao TurboNotas": entra ou cria conta no Turbo Prospect e confirma o vínculo.
4. Loja já vinculada → abre direto no TurboNotas (ou na tela de planos de NF-e, se não houver plano).
5. Cada pedido pago chega por webhook e vira **rascunho de nota** (aguarda ~20 s e importa em lote; sem duplicar). Você confere e emite.
6. Desinstalar apaga o token e a configuração no emissor. Notas já emitidas permanecem (obrigação fiscal).

Regras: 1 loja por conta; só proprietário/administrador vincula. Se você já configurou a Nuvemshop manualmente em Integrações do emissor, o vínculo pelo app **não sobrescreve** as suas credenciais, e desvincular não as apaga.

## 3. Passo a passo no servidor
1. Suba os arquivos do zip por cima do projeto (mantém as pastas).
2. No `.env` do backend:
```
NUVEMSHOP_APP_ID=58134
NUVEMSHOP_CLIENT_SECRET=<Client Secret da aba "Chaves de acesso">
NUVEMSHOP_USER_AGENT=TurboNotas (seu-email-de-suporte@dominio.com)
BACKEND_PUBLIC_URL=https://app.turboprospect.com.br
```
3. Banco: `bash deploy/atualizar-servidor.sh --banco` (roda o `prisma db push` e `generate`) **ou** execute `docs/atualizar_banco_nuvemshop.sql` e depois `npx prisma generate` na pasta backend.
4. Reinicie: `pm2 restart maquina --update-env` (e o emissor Python, como você já faz) e refaça o build do frontend.
5. Confira que `NFE_INTERNAL_SECRET` já está configurado (o app depende dele).

## 4. Portal de parceiros (valores exatos)
- **URL de redirecionamento (Redirect URL):** `https://app.turboprospect.com.br/api/nuvemshop/callback`
- **Permissões:** Orders → *Read orders*; Products → *Read products* e *Write products* (estas duas são para a Loja online: IA com catálogo e promoções). Lojas que já instalaram o app precisam autorizar de novo para liberar produtos.
- **Webhooks LGPD** (obrigatórios para homologar):
  - store/redact → `https://app.turboprospect.com.br/api/nuvemshop/webhooks/store-redact`
  - customers/redact → `…/webhooks/customers-redact`
  - customers/data_request → `…/webhooks/customers-data_request`
- Os webhooks `order/paid` e `app/uninstalled` são cadastrados automaticamente em cada loja na instalação (apontam para `/api/nuvemshop/webhooks`).
- **IPs permitidos:** deixe vazio, ou informe o IP do servidor (177.153.38.127) se o campo exigir.
- Troque `app.turboprospect.com.br` pelo seu domínio real, se for outro. Precisa ser HTTPS.

## 5. Testar antes de enviar
1. Crie uma **loja de demonstração** no portal de parceiros e instale o app em modo desenvolvimento (link `https://www.tiendanube.com/apps/58134/authorize`).
2. Conclua o vínculo, faça um pedido de teste, marque como pago e veja o rascunho em Notas Fiscais (pode levar ~20 s). O cliente do pedido precisa ter CPF/CNPJ válido, senão o pedido é listado como "não importado".
3. Desinstale e confirme que o acesso foi removido.
Só depois use **Solicitar Homologação**.

## 6. Checklist de homologação
- Imagens do app e 3 a 5 ícones (JPEG/PNG) — use o logotipo do Turbo Prospect + "TurboNotas".
- Descrição longa no formato pedido pela Nuvemshop.
- **Documento de FAQ** (obrigatório).
- Contatos de suporte e conta de teste para a equipe da Nuvemshop.
- Política de Privacidade e Termos (já existem em `/privacidade` e `/termos`).
- O nome só pode ser alterado enquanto estiver "Em desenvolvimento".

## 7. Cobrança — decisão sua
- **Recomendado:** modelo *Gratuito* + "Possui vendas no aplicativo": o cliente contrata o plano de NF-e pelo seu Asaas, como hoje, sem comissão da Nuvemshop.
- Alternativa: cobrança pela Nuvemshop (mensal). Não consegui confirmar a comissão cobrada; veja no portal antes de decidir.

## 8. Segurança e limites
- Quem conclui a instalação numa loja já vinculada entra no TurboNotas da conta dona do vínculo; por isso só admins da loja Nuvemshop completam o OAuth. Desvincule com `POST /api/nuvemshop/unlink` se a loja mudar de dono.
- Pedidos `customers/redact` e `customers/data_request` ficam na tabela `nuvemshop_lgpd_requests` para você tratar manualmente (notas fiscais emitidas devem ser mantidas por lei).
- Importa só pedidos pagos dos últimos 2 dias por webhook; importação manual de períodos maiores continua em Integrações.
- Não pude testar contra a Nuvemshop real daqui: validei com testes simulados. Teste na loja demo.


---

# Parte 2 — Venda fora da Nuvemshop, convite e Loja online

## 9. Duas portas de entrada, o mesmo sistema
- **Fora da Nuvemshop:** nada mudou. Cadastro direto, planos de NF-e, pacotes e demais módulos (disparos, CRM, telefonia) continuam sendo comprados dentro do app, pelo Asaas. O emissor segue no mesmo endereço (`/nfe-app`).
- **Pela loja de apps:** o cliente cria conta no Turbo Prospect no momento do vínculo e passa a ver todos os módulos e pacotes. No painel do TurboNotas aparece, só para quem veio pelo app, o cartão "Sua loja vende mais com o Turbo Prospect" (com botão para conhecer o sistema e opção de dispensar).
- A marca "TurboNotas" (com o logotipo) aparece no emissor para todos os clientes, porque é o nome do produto nas suas páginas de venda.

## 10. Loja online (menu 🛍️ Loja online, só dono/administrador)
Conecta a loja do cliente e faz duas coisas:

**IA com o catálogo real.** O app sincroniza produtos, preços, promoções, estoque e links (na conexão e a cada 3 horas, mais o botão "Sincronizar agora"). A IA do WhatsApp (campanhas) e a IA de voz passam a consultar esses dados em cada conversa: oferecem só o que tem estoque, citam a promoção vigente e mandam o link. O texto de catálogo da campanha continua valendo; os dados da loja têm prioridade em preço e estoque. Dá para desligar por loja ("IA usa este catálogo").

**Promoções e produtos novos, sempre com confirmação.** Você escolhe produtos e define preço promocional ou % de desconto (em lote, até 200). Isso cria **propostas**; nada vai para a loja até clicar em **Aplicar na loja** (individual ou "Aplicar todas"). Dá para recusar, encerrar uma promoção e **reverter** para o preço anterior. Produto novo entra na loja como **rascunho** (você completa fotos/estoque e publica no painel da loja).

### Como conectar cada plataforma
- **Nuvemshop:** instalou o app TurboNotas e autorizou produtos → a loja aparece sozinha. Alternativa: ID da loja + token manual com permissões de produtos.
- **Shopify:** Configurações → Apps → Desenvolver apps → criar app → permissões Admin API `read_products` e `write_products` → instalar → copiar o token (`shpat_...`). Informe `minhaloja.myshopify.com`. Usa a API GraphQL (versão 2026-07, igual ao emissor). Promoção na Shopify = preço de venda menor + "preço comparativo" com o valor original.
- **WooCommerce:** WooCommerce → Configurações → Avançado → API REST → Adicionar chave com **Leitura/Gravação**. A loja precisa estar em **https**. Produtos *variáveis* são lidos pela IA, mas o preço deles deve ser alterado no painel do Woo.

## 11. Limites e transparência
- **Mercado Livre** não está nesta versão (exige outro tipo de autorização); a estrutura em `backend/src/services/storeCatalog/adapters/` permite acrescentar plataformas (Tray, VTEX, Mercado Livre) criando um arquivo.
- Cada conta conecta 1 loja por plataforma. Preço/promoção usam a primeira variação do produto.
- Até 4.000 produtos por loja (Nuvemshop) e 2.000 (Shopify) por sincronização.
- Validei tudo com testes que simulam as respostas das plataformas (Nuvemshop, Shopify, Woo), não com lojas reais. **Antes de oferecer aos clientes, teste com uma loja demo de cada plataforma**: sincronize, crie uma promoção, aplique e reverta.
- As chaves das lojas ficam criptografadas no banco (mesma chave das outras configurações).

## 12. Atualização do servidor (resumo)
1. Subir os arquivos (as pastas do zip entram por cima do projeto).
2. Rodar `docs/atualizar_banco_nuvemshop.sql` no Supabase (SQL Editor) **ou** `bash deploy/atualizar-servidor.sh --banco`; depois `npx prisma generate` na pasta backend se usar o SQL.
3. `.env`: `NUVEMSHOP_APP_ID`, `NUVEMSHOP_CLIENT_SECRET`, `NUVEMSHOP_USER_AGENT`.
4. Reiniciar `pm2 restart maquina --update-env`, o emissor Python e refazer o build do frontend.
5. Teste de segurança: abra o emissor, emita/importe uma nota de teste, depois conecte a Loja online de uma loja demo.

---

## Instalação com 1 clique (modelo B): conta criada com o e-mail da loja

**Como funciona agora, quando o lojista instala o TurboNotas na Nuvemshop**

1. Ele autoriza o app na Nuvemshop e cai na página `/nuvemshop/vincular`.
2. Se o e-mail da loja ainda não tem conta no Turbo Prospect, a página mostra **"Continuar com este e-mail"** e uma caixa para aceitar os Termos de Uso e a Política de Privacidade.
3. Ao clicar, a conta é criada, a loja é vinculada e ele já entra logado. Não precisa digitar senha.
4. Um e-mail é enviado com o botão **"Criar minha senha"** (vale 24 horas). Depois disso ele também pode entrar normalmente em `/login`.
5. Se o e-mail já tem conta, ou o cadastro está fechado, aparece o fluxo antigo: **Entrar** ou **Criar conta** e vincular.

**Comportamento conforme `REGISTRATION_MODE` no `backend/.env`**

- `approval` (padrão): a conta nasce pendente e o lojista cai em `/assinatura` para contratar, igual a um cadastro normal.
- `open`: a conta nasce ativa, com o período de teste configurado.
- `closed`: a instalação rápida é recusada e vale o fluxo antigo.

**Segurança**

- Se uma loja já vinculada for aberta de novo pela Nuvemshop, a pessoa entra **só no emissor**, não no restante da conta (CRM, WhatsApp, cobrança).
- Se o e-mail da loja já tem conta, nunca damos acesso automático: a pessoa precisa entrar com a senha para provar que é dona da conta.
- O e-mail para criar a senha depende do SMTP (`SYSTEM_SMTP_*`) estar configurado. Sem ele a conta é criada e o lojista entra, mas não recebe o e-mail.

**Não há tabela nova**, então não precisa de SQL.

**Como testar na loja de demonstração**

1. Use uma loja demo da Nuvemshop cujo e-mail **não** exista no seu Turbo Prospect.
2. Instale o app TurboNotas nela.
3. Confira se aparece "Continuar com este e-mail", aceite os termos e clique.
4. Confira: entrou logado, a loja aparece vinculada, chegou o e-mail "Criar minha senha".
5. Em `pm2 logs maquina --lines 60 --nostream` não deve haver erros.
