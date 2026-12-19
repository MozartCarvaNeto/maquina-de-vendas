# Atualização: modelos por segmento, aviso de limite e pacotes extras de respostas da IA

## O que muda
1. **Modelos por tipo de negócio** no assistente 🚀 Começar: 8 opções (tatuagem/piercing, loja online, clínica, imobiliária, restaurante, B2B, serviços, cursos, outro). Ao escolher, o assistente preenche o texto de oferta, objetivo, jeito de falar e as regras, proibições, perguntas frequentes, quando chamar uma pessoa e como fechar. O cliente edita tudo.
2. **Aviso por e-mail** ao dono da conta, uma vez por mês, quando usa 80% e quando chega a 100% da IA incluída. **Precisa de SMTP configurado** (`SYSTEM_SMTP_*` no `backend/.env`); sem isso, o aviso não sai (a tela de Configurações continua avisando).
3. **Pacotes extras de respostas.** Quando a franquia do mês acaba, o robô usa os pacotes comprados (o que vence primeiro é gasto primeiro). Se a IA falhar, a resposta volta para o pacote. Compra por saldo da carteira ou Pix/boleto (Asaas), em Configurações > Inteligência Artificial.

## O que VOCÊ precisa fazer
1. Entre como administrador > loja de telefonia/pacotes (onde você cria pacotes de minutos) > **Novo pacote** > tipo **Pacote de respostas da IA**. Preencha nome, **Respostas da IA** (ex.: 500), **Validade** em dias (ex.: 90) e preço. Sem pacote cadastrado, o cliente não vê o botão de compra.
2. Faça a conta: preço do pacote deve ser maior que respostas × custo da IA.
3. Confirme `SYSTEM_SMTP_*` e `FRONTEND_URL` no `.env`.

## Como aplicar
Windows (extraia o zip por cima do projeto):
```
cd /d "E:\Aplicativos criados\maquina-de-vendas-novo"
git add -A
git commit -m "Modelos por segmento, aviso de limite e pacotes de respostas da IA"
git push origin main
```
Servidor:
```
ssh root@177.153.38.127
cd ~/maquina-de-vendas
bash deploy/atualizar-servidor.sh
pm2 logs maquina --lines 40 --nostream
```
Não há tabela nova: **não use `--banco`**.

## Como testar
1. 🚀 Começar: escolha "Estúdio de tatuagem e piercing"; os campos devem se preencher. Crie o atendente e teste no passo 3.
2. Crie um pacote de 5 respostas. Com `PLATFORM_AI_LIMIT_MONTH=2` (e `pm2 restart maquina --update-env`), numa conta de cliente sem chave: converse 3 vezes; deve chegar o e-mail de 80% e a tela mostrar o aviso laranja.
3. Compre o pacote (saldo ou Pix de teste do Asaas) e converse de novo: deve voltar a responder, e "em pacotes comprados" diminui.

## Limites do que foi testado
Testes automáticos com simulações (franquia, pacote, devolução em falha, e-mail uma vez só). Não testei com Asaas, SMTP nem navegador reais; o front só teve a sintaxe verificada.
