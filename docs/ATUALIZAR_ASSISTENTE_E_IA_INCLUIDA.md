# Atualização: assistente de início, IA incluída e cabeçalhos de segurança

## O que muda para o cliente
1. **IA incluída.** O cliente não precisa mais criar chave no Google/OpenAI: o robô responde usando a **sua** chave de IA, com limite mensal por conta. Quem cadastrar a própria chave em Configurações passa a usar a dele, sem limite.
2. **Assistente de início** (menu **🚀 Começar**, e link no cartão "Comece por aqui" do painel). Quatro passos: contar sobre o negócio (e o site), conectar o WhatsApp lendo o QR, testar a IA conversando como se fosse um cliente, ligar o robô.
3. **Cabeçalhos de segurança** em todas as respostas do servidor (anti-clickjacking, nosniff, referrer, HSTS em https).

## O que VOCÊ precisa fazer (uma vez)
1. Entre com o seu usuário **administrador da plataforma** > **Configurações > Inteligência Artificial** e cadastre a sua chave (ex.: Gemini). **Sem isso a IA incluída não funciona**: ela empresta exatamente a chave da conta do administrador (o e-mail que está em `SUPERADMIN_EMAILS`).
2. Defina quanto cada cliente pode usar por mês em `backend/.env`:
   ```
   PLATFORM_AI_LIMIT_MONTH=300
   ```
   `0` desliga a IA incluída. Cada resposta do robô (ou do teste) conta 1; se a IA falhar, a resposta não é contada. **O custo é seu**: faça a conta (`respostas × custo da IA`) antes de prometer números nos planos. Valor inválido (letras) também desliga.
3. Quando o limite de um cliente acaba, o robô para de responder sozinho naquela conta e a tela de Configurações pede a chave própria. (Aviso por e-mail e pacotes extras: veja `ATUALIZAR_MODELOS_E_PACOTES_IA.md`.)

## Como aplicar
Windows (extraia o zip por cima do projeto):
```
cd /d "E:\Aplicativos criados\maquina-de-vendas-novo"
git add -A
git commit -m "Assistente de inicio, IA incluida e cabecalhos de seguranca"
git push origin main
```
Servidor:
```
ssh root@177.153.38.127
cd ~/maquina-de-vendas
nano backend/.env          # acrescente PLATFORM_AI_LIMIT_MONTH=300 e salve (Ctrl+O, Enter, Ctrl+X)
bash deploy/atualizar-servidor.sh
pm2 logs maquina --lines 40 --nostream
```
Não há tabela nova (a contagem usa a tabela de uso mensal que já existe), então `--banco` não é necessário.

## Como testar (10 minutos)
1. Como administrador, confirme a chave de IA em Configurações.
2. Crie uma conta de cliente de teste (ou use "agir em nome do cliente") **sem** chave de IA.
3. Nessa conta: menu **🚀 Começar** > preencha o negócio > conecte o WhatsApp (ou pule) > no passo 3 escreva "Oi, quanto custa?". Deve responder e mostrar "X de 300 respostas restantes".
4. Em Configurações > Inteligência Artificial dessa conta deve aparecer o aviso "A IA já está incluída no seu plano".
5. Coloque `PLATFORM_AI_LIMIT_MONTH=2`, reinicie (`pm2 restart maquina --update-env`) e converse 3 vezes: a 3ª deve mostrar o aviso de limite.
6. Confira os cabeçalhos: `curl -sI https://SEU-DOMINIO/api/health | grep -i -E "x-frame|nosniff|strict"`.

## Limites (honestidade)
- Testado só com simuladores (6 testes novos da IA incluída). Não abri as telas num navegador nem usei sua chave real.
- O teste do passo 3 usa o mesmo limite do robô.
- A IA incluída vale para texto (chat) e para as ligações de IA que usam o mesmo provedor; ligação consome muito mais respostas por conversa.
