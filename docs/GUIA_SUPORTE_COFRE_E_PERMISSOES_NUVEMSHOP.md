# Guia: suporte, cofre de integrações e ajustes do app na Nuvemshop

Substitua `SEU-DOMINIO` pelo seu endereço (ex.: `app.turboprospect.com.br`), sempre com `https://` nos links.

## PARTE 1 — Urgente (leva 5 minutos, no portal da Nuvemshop)

### 1.1 Permissões do app estão erradas
Na resposta do token que apareceu no seu terminal, as permissões vieram assim:
`read_products, read_coupons, read_customers, read_discounts`.
O TurboNotas precisa de outras:

| Precisa | Para quê |
|---|---|
| **Pedidos: leitura** (`read_orders`) | Importar pedidos pagos e virar rascunho de nota. Sem isso o TurboNotas **não funciona**. |
| **Produtos: leitura** (`read_products`) | IA responder com o catálogo. |
| **Produtos: escrita** (`write_products`) | Criar promoções e produtos (sempre com sua confirmação). |

Remova **Cupons, Clientes e Descontos**: o sistema não usa, e a Nuvemshop pode reprovar a homologação por pedir permissão a mais.

Onde: portal de parceiros → TurboNotas → aba **Configuração** → permissões (escopos). Salve. Depois, na loja demo, abra de novo `https://www.tiendanube.com/apps/58134/authorize` e autorize, para gerar um token com as permissões novas.

### 1.2 O Client Secret apareceu na nossa conversa
O Client Secret (`b346d0…`) e um token de acesso foram colados no chat. Isso permite que alguém forje avisos (webhooks) da Nuvemshop para o seu servidor. Não dá acesso às lojas por si só, mas trate como vazado:
1. No portal, em **Chaves de acesso**, veja se existe opção de **gerar/redefinir o Client Secret**. Se existir, gere um novo.
2. Atualize o valor novo no servidor (`.env` ou painel **Administração → Integrações e arquivos**, ver Parte 4).
3. Se o portal não oferecer a troca, peça ao suporte para parceiros da Nuvemshop.
4. Daqui para frente, não cole chaves em conversas.

### 1.3 Você não precisa mais rodar o `curl` do token
Aquele comando do site é só um teste manual. O sistema faz a troca sozinho quando o lojista instala o app. Ele só precisa que a **Redirect URL** esteja assim no portal: `https://SEU-DOMINIO/api/nuvemshop/callback`.

### 1.4 Página de suporte para a homologação
No cadastro do app, use como página de suporte: `https://SEU-DOMINIO/suporte` e o e-mail `mozartcarvaneto@gmail.com`.

---

## PARTE 2 — Colocar o código no ar

### 2.1 No seu computador (Windows)
1. Baixe o zip `turbonotas-suporte-cofre.zip` e extraia **por cima** da pasta do projeto (substituir tudo), ou use no prompt (ajuste o caminho do zip):
```
powershell -command "Expand-Archive -Path \"$env:USERPROFILE\Downloads\turbonotas-suporte-cofre.zip\" -DestinationPath \"E:\Aplicativos criados\maquina-de-vendas-novo\" -Force"
```
2. Confira, commite e envie:
```
E:
cd "E:\Aplicativos criados\maquina-de-vendas-novo"
git status
git add -A
git commit -m "Suporte, cofre de integracoes e ajustes Nuvemshop"
git push origin main
```
O `git status` deve mostrar só arquivos de suporte/cofre (veja a lista no fim). Se aparecer algo estranho, pare e me avise.

### 2.2 No servidor
```
ssh root@177.153.38.127
cd ~/maquina-de-vendas
bash deploy/atualizar-servidor.sh --banco
```
O `--banco` cria as 3 tabelas novas (`support_tickets`, `support_replies`, `platform_credentials`). Confira no fim: `Your database is now in sync with your Prisma schema` e `5/5 Pronto!`.

Depois veja se subiu sem erros:
```
pm2 logs maquina --lines 40 --nostream
```

---

## PARTE 3 — Para os chamados chegarem no seu e-mail

O sistema envia e-mail pelo SMTP do sistema. Sem ele, o chamado **fica salvo** em Administração → Suporte, marcado "e-mail não saiu", mas **não chega na sua caixa**.

### 3.1 Conferir se o SMTP já existe
```
cd ~/maquina-de-vendas/backend
grep -E '^SYSTEM_SMTP_(HOST|USER|PASS)=' .env | cut -d= -f1
```
Se aparecerem os 3 nomes, já está configurado. Pule para 3.3.

### 3.2 Configurar com Gmail (se não existir)
1. Na conta `mozartcarvaneto@gmail.com`: ative a **Verificação em duas etapas** e crie uma **Senha de app** (conta Google → Segurança → Senhas de app). Guarde as 16 letras.
2. No servidor:
```
nano .env
```
Adicione no final:
```
SYSTEM_SMTP_HOST=smtp.gmail.com
SYSTEM_SMTP_PORT=587
SYSTEM_SMTP_USER=mozartcarvaneto@gmail.com
SYSTEM_SMTP_PASS=<senha de app, sem espaços>
SYSTEM_MAIL_FROM=mozartcarvaneto@gmail.com
SUPPORT_EMAIL=mozartcarvaneto@gmail.com
```
Salve: `Ctrl+O`, `Enter`, `Ctrl+X`. Depois reinicie:
```
pm2 restart maquina --update-env
```
Também dá para testar o envio em Administração → **E-mail do sistema**.

### 3.3 Testar o suporte
No navegador: `https://SEU-DOMINIO/suporte` → preencha e envie. Deve aparecer o protocolo `TP-000001`. Em seguida confira:
- Chegou e-mail em `mozartcarvaneto@gmail.com` (veja o spam). Ao clicar em "Responder", a resposta vai direto para o cliente.
- O cliente recebeu a confirmação com o protocolo.
- Em **Administração → 💬 Suporte** o chamado aparece, e você pode responder e mudar o status.

Teste por comando (opcional):
```
curl -s -X POST https://SEU-DOMINIO/api/support/tickets -H "Content-Type: application/json" -d '{"name":"Teste","email":"seu@email.com","category":"duvida","subject":"Teste de suporte","message":"Chamado de teste para conferir o e-mail."}'
```
Resposta esperada: `{"protocol":"TP-00000X","id":"...","emailSent":true}`. Se vier `"emailSent":false`, o SMTP não está configurado (volte à 3.2).

Proteções: no máximo 8 chamados por hora por endereço, 4 por e-mail, e um campo invisível para barrar robôs.

---

## PARTE 4 — Cofre: Administração → 🔑 Integrações e arquivos

Só o administrador da plataforma vê. Serve para três coisas:

### 4.1 Tokens e chaves
Botão **Modelos prontos** → escolha, por exemplo, "Nuvemshop · Client Secret" → cole o valor → Salvar. O valor fica criptografado e passa a valer na hora, sem reiniciar. Modelos para o app: `NUVEMSHOP_APP_ID`, `NUVEMSHOP_CLIENT_SECRET`, `NUVEMSHOP_USER_AGENT`.
- **Regra:** o `.env` do servidor tem prioridade. Se a mesma chave já está no `.env`, o painel avisa. Para o painel valer, remova a linha do `.env` (`nano .env`) e reinicie, ou mantenha só o `.env`.
- Cada item tem **Habilitar/Desabilitar**, **Editar**, **Mostrar valor** e **Apagar**.

### 4.2 Arquivo público de verificação
Marketplaces (Google, Meta, Mercado Livre, etc.) pedem "coloque este arquivo no seu site". Em **Adicionar → Arquivo público**: envie o arquivo (ou cole o conteúdo) e informe o endereço que eles pediram, por exemplo `/google123abc.html` ou `/.well-known/arquivo.txt`. Ele passa a ser servido em `https://SEU-DOMINIO/google123abc.html` enquanto estiver habilitado. Teste:
```
curl -i https://SEU-DOMINIO/google123abc.html
```
(Em navegador, use janela anônima; o app instalado pode mostrar uma versão antiga.) Caminhos usados pelo sistema (`/api`, `/uploads`, `/nfe-app`, `/assets`, `/login`, `/suporte`...) são bloqueados.

### 4.3 Meta tag de verificação
Quando pedirem `<meta name="facebook-domain-verification" content="abc...">`: **Adicionar → Meta tag**, nome `facebook-domain-verification`, conteúdo `abc...`. Ela entra no `<head>` da página inicial enquanto estiver habilitada.

---

## Arquivos novos e alterados nesta entrega
Backend: `supportService`, `supportController`, `support.routes`, `platformCredentialsService`, `platformCredentialsController`, `platformCredentials.routes`, `nuvemshopConfig`, ajustes em `server.js`, `nuvemshopService`, adaptador Nuvemshop, `systemMailer` (responder-para), `env.js`, `schema.prisma`, testes `supportVault.test.js`.
Frontend: `Suporte.jsx/.css`, `SupportPanel`, `IntegrationsVaultPanel`, `AdminExtras.css`, ajustes em `Admin.jsx`, `App.jsx`, `Sidebar.jsx`, `Login.jsx`.
Banco: `docs/atualizar_banco_nuvemshop.sql` (alternativa ao `--banco`).
