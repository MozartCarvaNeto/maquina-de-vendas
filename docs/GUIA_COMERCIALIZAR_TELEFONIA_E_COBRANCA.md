# Guia: colocar o Turbo Prospect para vender (cobrança, telefonia, minutos e números)

Este guia responde, em ordem: (1) o aviso do Asaas; (2) o que é tronco, número e minuto e onde comprar; (3) como ligar tudo no sistema; (4) como o sistema vende pacotes de minutos e números sozinho; (5) preços e margem; (6) cuidados legais; (7) teste final.
Marque cada item só depois de **testar**. O código da loja de pacotes foi testado com simuladores; a operadora real você testa no passo 7.

---------------------------------------------------------------------------------------------------

## 1. Cobrança automática (Asaas): resolver o aviso "falta ASAAS_API_KEY"

O aviso azul em Administração > Planos e preços some quando o sistema encontra a chave do Asaas no arquivo `.env` do servidor.

1. **Crie a conta no Asaas** (asaas.com) e conclua o cadastro/aprovação da conta de produção (1 a 3 dias). Para testar sem dinheiro de verdade, crie também uma conta **sandbox** (ambiente de testes do Asaas, chave separada).
2. **Gere a chave de API**: no Asaas, menu do usuário > **Integrações > Chaves de API** > gerar nova chave. Copie na hora (ela só aparece uma vez). Sandbox e produção têm chaves diferentes.
3. **Invente um token de webhook** com 32 a 255 caracteres, sem espaços, que NÃO seja a chave de API (o botão "Gerar token" do próprio Asaas serve; guarde o valor).
4. **No servidor**: `ssh root@SEU_IP`, depois:
   ```
   cd ~/maquina-de-vendas
   nano backend/.env
   ```
   Preencha (sem aspas, sem espaço depois do `=`):
   ```
   ASAAS_API_KEY=cole_a_chave_aqui
   ASAAS_ENV=sandbox
   ASAAS_WEBHOOK_TOKEN=o_token_de_32_ou_mais_caracteres
   BACKEND_PUBLIC_URL=https://app.turboprospect.com.br
   ```
   Salve (Ctrl+O, Enter, Ctrl+X) e reinicie: `pm2 restart maquina --update-env`.
5. **Cadastre o webhook no Asaas**: menu do usuário > **Integrações > Webhooks > Criar Webhook**:
   - Nome: Turbo Prospect
   - URL: `https://app.turboprospect.com.br/api/webhooks/asaas`
   - E-mail: o seu (recebe alerta se o envio falhar)
   - Auth Token: **o mesmo** `ASAAS_WEBHOOK_TOKEN`
   - Enabled: ligado. Eventos: marque os de **Cobranças** (pelo menos PAYMENT_CONFIRMED, PAYMENT_RECEIVED, PAYMENT_OVERDUE, PAYMENT_REFUNDED, PAYMENT_CHARGEBACK_REQUESTED).
   - O sistema confere o token no cabeçalho `asaas-access-token`. Com o token errado ele responde 401 e nada é liberado.
6. **Teste no sandbox**: recarregue a página de Administração (o aviso azul deve sumir). Crie uma conta de teste, assine um plano e pague no sandbox (o Asaas sandbox tem botão para simular o pagamento). A conta deve liberar sozinha. Se não liberar: Asaas > Integrações > Webhooks > **Logs** mostram o que foi enviado e a resposta.
7. **Produção**: troque a chave pela de produção, `ASAAS_ENV=production`, **cadastre o webhook de novo no painel de produção** (webhook do sandbox não vale em produção), reinicie o pm2 e faça uma cobrança real de valor pequeno.

Observações:
- O Asaas pode enviar o mesmo evento mais de uma vez; o sistema já trata isso (não credita duas vezes).
- Uma cobrança de pacote (minutos/número) e uma recarga de saldo **nunca** renovam o plano; cada uma tem identificação própria.
- Com `GRACE_DAYS=0` a conta vencida bloqueia no dia; aumente para dar tolerância.
- Recarga automática no cartão: só funciona com Asaas ligado e depois da primeira recarga paga com cartão.

---------------------------------------------------------------------------------------------------

## 2. Entender a telefonia antes de comprar

Você quer vender algo parecido com a Twilio. A Twilio faz duas coisas: **(a)** tem contratos com operadoras e **(b)** tem software (painel, API, cobrança). O item (b) é o seu Turbo Prospect. O item (a) você contrata no **atacado**.

| Peça | O que é | Quem fornece | Como o sistema usa |
|---|---|---|---|
| **Tronco SIP** | A "linha" que leva a voz do seu servidor Asterisk até a rede telefônica. Tem login/senha ou IP liberado. | Operadora ou integradora de telefonia | Cadastro em Gateway de telecom > Voz (SIP) |
| **Número (DID)** | O número de telefone que o cliente do seu cliente disca (ex.: 11 3000-0000, 0800). Vem junto ao tronco. | A mesma operadora/integradora | Vira estoque em Telefonia PBX > Números; você atribui ou vende |
| **Minutos** | Tarifa por minuto para ligar (saída) e, em alguns planos, para receber (entrada). Pode ser por minuto, por pacote ou "ilimitado fixo". | A mesma operadora/integradora | Você revende com margem (saldo em R$ e pacotes de minutos) |
| **SMS (SMPP)** | Acesso para enviar SMS. | Fornecedor de SMS | Aba Fornecedores de SMS |

### Onde adquirir (nacionais)
Estas empresas aparecem nas listas oficiais de provedores de tronco SIP do Brasil das fabricantes de PABX Yeastar e 3CX (a lista não é recomendação; **peça cotação a pelo menos 3**):
- **DirectCall**: números locais em todos os DDDs, 0800 e 30xx, portabilidade; autorizada pela Anatel para telefonia fixa e IP.
- **Vonex Telecom**: operadora licenciada pela Anatel.
- **Datora**, **Vivo Empresas**, **Città Telecom**, **OnPeople**, **GOSAT**, **MaisVoip**, **NVOIP** (plataforma CPaaS com voz, SMS e WhatsApp).
- Operadoras grandes (Claro/Embratel, Vivo, TIM, Oi, Algar) vendem tronco SIP para empresas; costumam exigir contrato e volume maior.
- Fora do Brasil: Telxi, Twilio (BYOC) e Telnyx entregam tronco, mas número brasileiro costuma exigir documentação local e a qualidade/preço variam.
Dica: comece com **uma** operadora (a que for mais fácil de contratar) e, quando crescer, cadastre uma segunda como reserva no sistema.

### O que perguntar na cotação (copie e envie)
1. Vocês vendem tronco SIP para **revenda a terceiros** (integrador/CPaaS)? Aceitam eu cadastrar clientes finais meus?
2. Preço por minuto: fixo, móvel, local, DDD, 0800 (entrada). Cobrança por segundo ou por minuto (incremento 1/1, 6/6, 30/6, 60/60)?
3. Quantos **canais simultâneos** vêm no plano? Custo de canal extra?
4. **Números (DID)**: quais DDDs, custo de ativação e **mensalidade por número**; prazo de ativação; portabilidade; 0800.
5. Autenticação: registro com usuário/senha ou liberação por IP? Qual IP/porta/codecs (alaw/ulaw)? Aceitam `CLIP` (identificador de chamadas) personalizado só com números da conta?
6. Contrato mínimo, multa, franquia, pré-pago ou pós-pago, **faturamento e NF**.
7. Compliance: como tratam **identificação de chamadas (spoofing)**, ligações de telemarketing (prefixo 0303 para ativo) e bloqueio por reclamação.
8. Suporte técnico e SLA, relatório de chamadas (CDR) e como é a **portabilidade** se eu quiser sair.
9. Existe **conta/ambiente de teste** antes de contratar?

### Preço e margem (exemplo para você calcular; NÃO são preços reais)
Preencha com os valores da sua cotação:
```
Custo por minuto (operadora)          R$ 0,05   (exemplo)
Preço que você cobra do cliente       R$ 0,15   (exemplo)  -> margem R$ 0,10 por minuto
Custo mensal do número (operadora)    R$ 8,00   (exemplo)
Preço do número ao cliente            R$ 29,90/mês (exemplo)  -> margem R$ 21,90
Pacote 500 min: custo 500 x 0,05 = R$ 25,00; venda R$ 59,90 -> margem R$ 34,90 (58%)
```
Regras práticas: considere perdas (chamada que toca e não completa ainda custa em alguns planos), taxas do Asaas (Pix/boleto/cartão), imposto sobre o faturamento e o custo do servidor. Pacote de minutos tem **validade** e, por isso, parte dos minutos nunca é usada (isso melhora a margem, mas seja transparente na descrição do pacote).

---------------------------------------------------------------------------------------------------

## 3. Ligar a telefonia no sistema (uma vez só)

Detalhes técnicos: `docs/ATUALIZAR_TELEFONE_SIP.md`, `docs/ATUALIZAR_PBX_NATIVO.md`, `docs/ATUALIZAR_GATEWAY_TELECOM.md`. Resumo da ordem:

1. **Contrate** o tronco SIP + pelo menos 1 número (passo 2). Anote: servidor/porta, usuário, senha (ou IP liberado), números, preço.
2. **Atualize o servidor com a loja de pacotes** (passo 8 deste guia) para o banco e o código ficarem na versão nova.
3. **Asterisk no servidor**: `sudo apt install asterisk` (versão 18.12+ ou 20) e depois `sudo bash deploy/instalar-pbx-asterisk.sh` (uma vez) e `pm2 restart maquina`.
4. Menu **Gateway de telecom > ☎️ Voz (SIP)** (visível só para o administrador): cadastre o tronco com os dados da operadora e clique **Gerar arquivos**. Instale-os em `/etc/asterisk/` como o doc de Telefone SIP descreve (includes em `pjsip.conf` e `extensions.conf`, `chmod 640`, `http.conf` com `bindaddr=127.0.0.1`, nginx `/asterisk-ws`).
5. **Firewall do servidor**: liberar UDP 10000–20000 (áudio) e as portas SIP da operadora (normalmente UDP 5060). Se a operadora libera por **IP**, peça a ela para liberar o IP do seu VPS. Sem áudio = firewall/NAT quase sempre.
6. `sudo systemctl restart asterisk` e `sudo asterisk -rx "pjsip show registrations"` deve mostrar **Registered** (se a operadora exige registro).
7. Menu **Telefonia PBX > Rotas de entrada / URA / Filas**: crie o que for atender ligações recebidas e clique em **Instalação e IA > Aplicar no Asterisk**.
8. **Teste básico**: ligue de um celular para o seu número; ligue de um telefone do sistema para o seu celular; ouça o áudio nos dois sentidos.

### Estoque de números e regras de mensalidade
1. **Telefonia PBX > Números (admin)**: cole os números comprados (um por linha, com DDI 55). Eles viram **estoque** (sem cliente).
2. Seção **3. Regras**: ligue **"Cobrar mensalidade dos números"**, defina a **mensalidade padrão** e os dias de **carência**. Deixe **"Atribuição automática"** desligada se você vai **vender** números (ligada, o sistema entrega um número de graça a todo cliente com telefonia no plano).
3. Em **Gateway de telecom > Saldo > Custos e recarga** informe seus **custos** (R$/min de saída e entrada, custo mensal do número). Eles alimentam o painel de lucro.

### Tarifa por minuto de cada cliente (saldo em reais)
- **Gateway de telecom > Saldo > "Administração dos saldos"** (só administrador): escolha a conta, ligue o pré-pago e defina **R$/min de ligação feita e recebida** e o incremento (1, 6, 30 ou 60 s). Se o cliente liga sem pacote, paga essa tarifa do saldo.
- Ao ligar **"Ligar o pré-pago na 1ª recarga paga"** (Custos e recarga), toda conta que comprar saldo é ligada automaticamente (você precisa definir a tarifa dela ou deixar padrão).

---------------------------------------------------------------------------------------------------

## 4. O que o sistema faz sozinho agora: vender pacotes de minutos e números

Novidade desta versão. Menu **Gateway de telecom > 🛒 Pacotes e números** (todos os clientes veem; só você vê o cadastro).

### Como você cadastra o que vende (uma vez)
Na mesma aba, no fim da página (visível só para o administrador): **+ Novo pacote**.
- **Pacote de minutos**: nome (ex.: "500 minutos"), preço, minutos, **vale para** (feitas / recebidas / ambas), **validade em dias**.
- **Número de telefone**: nome (ex.: "Número de São Paulo (11)"), **preço = ativação + 1º mês**, **mensalidade** dos meses seguintes e, se quiser, "só números que começam com" (ex.: `5511` = São Paulo; vazio = qualquer número do estoque). Faça um pacote por DDD/tipo.
- Preço mínimo R$ 5,00 (limite prático do Asaas). Pacotes não são apagados, só **tirados de venda** (o histórico fica).
Sugestão inicial de catálogo (valores são EXEMPLO, ajuste à sua cotação): 100 min / 500 min / 2.000 min; Número SP (11); Número RJ (21); Número 0800 (se o seu fornecedor vender).

### Como o cliente compra (sem você)
1. O cliente abre **Pacotes e números**, escolhe o pacote e clica **Comprar**.
2. Para **número**, escolhe na lista os números livres daquele pacote (o escolhido fica **reservado 30 min** para ele enquanto paga; ninguém mais vê).
3. Paga **com o saldo** (instantâneo) ou por **Pix/cartão/boleto** na página do Asaas (primeira vez pede CPF/CNPJ).
4. Pagamento confirmado (webhook do Asaas):
   - **Minutos**: são creditados na hora (`remaining` por pacote, com validade).
   - **Número**: é atribuído à conta, a mensalidade é definida, o **número é ativado no Asterisk** e a **carteira (saldo) do cliente é ligada**, porque a mensalidade será descontada do saldo.
   - Se o número escolhido deixou de estar livre (por ex. você atribuiu manualmente enquanto ele pagava), entrega outro igual do estoque; se não existir, **devolve o valor como saldo** automaticamente.

### Como os minutos são gastos
- Minutos de pacote são usados **antes** do saldo em reais, do pacote que vence primeiro.
- Se o plano tem **limite mensal de minutos**, o pacote cobre o **que passa do limite**.
- Cliente sem saldo em reais, mas com minutos de pacote, **consegue ligar** até acabarem os minutos.
- O consumo dos minutos de pacote aparece no extrato como ligação "(pacote de minutos)" com valor R$ 0,00, e o **custo da operadora entra no painel de lucro**.

### Mensalidade dos números
- Cobrada todo mês do **saldo** do cliente (rotina de hora em hora). Sem saldo: entra em atraso, passa a carência, e o número é **suspenso** (some do Asterisk). Quando o cliente recarrega, o sistema cobra e **reativa**.
- Dica: oriente o cliente a ligar a **recarga automática** (cartão) na aba Saldo.
- Sem a opção **"Cobrar mensalidade dos números"** ligada (passo 3), o número ficaria de graça: confira antes de vender.

### Limitações desta versão (para você não ser pego de surpresa)
- Não há **portabilidade** (trazer número que o cliente já tem) pelo aplicativo: isso é feito com a operadora e depois você cadastra o número no estoque.
- Pacote de **entrada** só cobre ligações recebidas se o número estiver em sua operadora com cobrança por minuto de entrada; muitos DIDs não cobram entrada.
- Nota fiscal de serviço da venda: o sistema registra a cobrança no Asaas, mas a **NFS-e** você emite pelo Asaas (ou seu contador), conforme sua configuração.
- **Estoque** de números é manual: quando acabar, o cliente vê "sem números disponíveis"; compre mais números e cole em Números (admin).
- Compras pagas pelo Asaas sem carteira ligada não aparecem no painel de lucro (o valor continua no Asaas e na lista "Últimas compras").

---------------------------------------------------------------------------------------------------

## 5. Como prestar o serviço de PBX (Telefonia PBX) a clientes

O PBX (URA, filas, rotas, gravação, horário comercial, IA) já roda no seu Asterisk. A configuração é **do administrador**; o cliente usa o que o plano libera.
Modelo comercial sugerido:
1. **Plano Empresarial** (ou um plano "Telefonia") libera os módulos de telefonia/PBX. Em Administração > Planos escolha os módulos e **limites** (minutos/mês, números, agentes de IA).
2. **Receita recorrente**: mensalidade do plano + mensalidade de cada número + pacotes de minutos + saldo em reais.
3. **Onboarding** de cada cliente com PBX: (a) o cliente compra um número na loja; (b) você usa **"agir em nome do cliente"** em Telefonia PBX para criar a saudação, a fila e a rota de entrada; (c) clique **Aplicar no Asterisk**; (d) teste ligando para o número do cliente.
4. **Gravação de chamadas** exige aviso (coloque uma frase "esta ligação pode ser gravada" no início da URA) e cuidado com a LGPD.
5. **Capacidade**: cada ligação simultânea usa um canal da operadora e CPU do servidor. Comece com poucos clientes; monitore `pm2 monit` e `asterisk -rx "core show channels"`. Se crescer, separe o Asterisk em um servidor próprio.

---------------------------------------------------------------------------------------------------

## 6. Cuidados legais (leia antes de vender)

Não sou advogado; confirme com um **contador e um advogado de telecom**.
- A Anatel informa que **somente empresas com concessão, permissão ou autorização emitida pela Anatel** podem explorar serviço de telecomunicações; quem subcontrata continua responsável perante o cliente. Como você contrata o tráfego de uma operadora autorizada e entrega software por cima, o desenho mais comum é atuar como **integrador/CPaaS (serviço de valor adicionado)**. Peça à operadora, **por escrito**, que ela aceita **revenda/white label** e qual é o seu enquadramento. Um advogado de telecom deve validar antes de você anunciar "venda de números".
- **Telemarketing**: ligações ativas de venda devem usar a identificação/prefixo exigidos para telemarketing e respeitar o cadastro **Não Me Perturbe**; use sempre a **Lista de bloqueio** do sistema.
- **LGPD**: termos de uso e política de privacidade publicados (Administração > Termos e privacidade), base legal para contatos, descadastro em SMS/WhatsApp ("SAIR").
- **Identificador de chamadas**: só use números que são da conta (o sistema já usa o número do cliente).
- **Nota fiscal/impostos**: serviço de telefonia/SVA tem enquadramento próprio (ICMS/ISS). Peça ao contador o tratamento correto antes de faturar.

---------------------------------------------------------------------------------------------------

## 7. Teste final antes de abrir as vendas (30 a 40 min)

Faça no **sandbox do Asaas** e com **um número real** da operadora, com um cliente de teste:
1. Cliente de teste compra **"100 minutos"** pagando por Pix no sandbox: aparece em "Minhas compras" como **Pago** e "100 min restantes".
2. Ele liga para o seu celular: no fim da ligação, os minutos caem e o extrato mostra "(pacote de minutos)".
3. Ele compra um **número** (escolhe da lista) pagando com saldo: o número aparece em Telefonia PBX, e uma ligação para ele toca/entra na URA que você aplicou.
4. Deixe o saldo do cliente zerado, no Números (admin) use o botão de **rodar a cobrança** (seção 3, "Regras") depois do vencimento do número e confira o aviso de mensalidade em atraso; após os dias de carência o número **suspende** e, ao recarregar o saldo, **reativa**. (Para não esperar um mês, edite a data de vencimento do número pela API ou peça ajuda; a rotina roda de hora em hora.)
5. Compra de número com o mesmo número simultâneo por 2 clientes: o segundo recebe "número reservado".
6. Pague a mesma cobrança duas vezes no sandbox (ou reenvie o webhook): os minutos **não** devem dobrar.
7. Confira o painel de lucro (aba Saldo, parte do administrador) e o Asaas.
8. Só então troque Asaas para produção (passo 1.7) e faça uma compra real pequena.

---------------------------------------------------------------------------------------------------

## 8. Atualizar o servidor com esta versão

1. No seu computador, copie os arquivos do zip por cima do projeto (`E:\maquina-de-vendas-novo`), depois:
   ```
   git add -A
   git commit -m "Loja de pacotes de minutos e numeros"
   git push origin main
   ```
2. No servidor: `ssh root@177.153.38.127`, `cd ~/maquina-de-vendas`, e:
   ```
   bash deploy/atualizar-servidor.sh --banco
   ```
   (o `--banco` cria as duas tabelas novas e as colunas de reserva do número). Se preferir manualmente, rode `docs/atualizar_banco_pacotes_telecom.sql` no Supabase > SQL Editor e depois `bash deploy/atualizar-servidor.sh`.
3. `pm2 status` (maquina online) e `pm2 logs maquina --lines 30` sem erros.
4. Abra Gateway de telecom > **🛒 Pacotes e números** e cadastre o primeiro pacote.

## 9. Lista de verificação rápida (ordem de trabalho)
- [ ] Asaas: chave + token + webhook + teste sandbox + produção
- [ ] Cotação e contrato de tronco SIP/números (3 orçamentos)
- [ ] Asterisk instalado, tronco **Registered**, áudio nos dois sentidos
- [ ] Números colados no estoque; regra de mensalidade ligada; atribuição automática desligada
- [ ] Custos e tarifas definidos; pré-pago ligado
- [ ] Pacotes de minutos e de números cadastrados na loja
- [ ] Termos de uso, privacidade, aviso de gravação publicados
- [ ] Teste final do passo 7
- [ ] Parecer rápido de advogado/contador sobre revenda de telefonia
