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

Regras: 1 loja por conta; só proprietário/administrador vincula. Escopo pedido: somente `read_orders`.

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
- **Permissões:** Orders → *Read orders* (somente leitura).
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
