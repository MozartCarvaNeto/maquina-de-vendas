# Turbo Prospect: diagnóstico, plano de produto e roadmap

Data: 18/12/2026. Escopo da auditoria: código (backend, frontend, emissor de NF-e), testes automatizados, jornada de configuração do cliente, telefonia e posicionamento. **Não foi possível** testar com WhatsApp, operadora, Asaas, Meta ou SEFAZ reais, nem abrir as telas num navegador: tudo abaixo que depende disso está marcado como "validar".

## 1. Diagnóstico (o que a análise encontrou)

### Saúde técnica
- 13 conjuntos de testes do backend e 107 do emissor passando; nenhum erro de sintaxe em ~33 mil linhas de backend e ~15 mil de frontend; rotas apontam para funções que existem; campos de banco usados no código existem no schema.
- **Lacuna corrigida:** o servidor não enviava cabeçalhos de segurança (anti-clickjacking, nosniff, HSTS). Corrigido.
- **Lacuna aberta:** sem Content-Security-Policy, sem testes automáticos de ponta a ponta (login, pagamento, webhook), sem monitoramento de erros (Sentry ou similar) e sem alerta de queda. Backup do banco existe (`deploy/backup-banco.sh`): confirme que está no cron.
- **Risco de escala:** o processo é único (necessário para SMPP/WhatsApp) e cada número WhatsApp por QR consome memória. Você relatou lentidão e dificuldade de adicionar números nos Disparos: **ainda sem diagnóstico**; precisa de `pm2 monit`, `free -m` e o log do momento do erro (veja `docs/MEMORIA_WHATSAPP_E_CAPACIDADE.md`).
- **Risco de negócio:** números de WhatsApp por QR (não oficiais) podem ser banidos pela Meta, sobretudo em disparo em massa. É o maior risco para cliente que vive disso. A API Oficial já existe no app; o plano comercial precisa ensinar a usá-la.

### Por que a configuração parecia complexa (causa raiz)
| Barreira | Antes | Agora |
|---|---|---|
| Chave de IA (Google/OpenAI) para o robô responder | Cliente criava conta e chave | **IA incluída** com a sua chave e limite mensal (feito) |
| Montar campanha, prompt, regras | Várias telas e campos | **Assistente de 4 passos** (feito) |
| Conectar WhatsApp | Tela separada | Dentro do assistente (feito) |
| Telefonia, SMS, Twilio, RCS | Telas de chaves técnicas | Já só para administrador; cliente usa saldo/pacotes da plataforma (feito antes) |
| Chave do Google Maps para buscar empresas | Cliente cadastra | Hoje usa OpenStreetMap sem chave; **melhorar**: chave da plataforma com limite, igual à IA (próximo passo) |
| E-mail em massa: SPF/DKIM/DMARC | Cliente cria registros de DNS | Oferecer "e-mail pronto" da plataforma com remetente compartilhado (próximo passo) |

## 2. O que foi entregue nesta rodada
1. **IA incluída** (`platformAiService`): empresta a chave do administrador, limite mensal por conta (`PLATFORM_AI_LIMIT_MONTH`), devolve a reserva se a IA falhar, avisa na tela. 6 testes.
2. **Assistente de início** (`/comecar`): negócio + site → WhatsApp por QR → teste de conversa → liga o robô → próximos passos (importar contatos, buscar empresas, disparo).
3. **Cabeçalhos de segurança.**
4. Contingência da NF-e (SVC-AN/SVC-RS) e instalação com 1 clique na Nuvemshop, entregues antes.

## 3. Posicionamento e marketing
**Promessa (uma frase):** "Em 3 minutos seu WhatsApp passa a atender, qualificar e vender sozinho, e a nota fiscal sai do mesmo lugar."
O diferencial real que quase ninguém tem junto: **WhatsApp + IA + CRM + ligações + disparos + emissor de NF-e + loja online** na mesma conta, em português, com preço em reais e suporte local.

**Quem compra primeiro (comece estreito):**
1. Lojistas Nuvemshop/Shopify/Woo que precisam de nota fiscal e de recuperar carrinho/atender no WhatsApp (porta de entrada: app TurboNotas).
2. Estúdios, clínicas e serviços locais que vivem de agenda e WhatsApp.
3. Times comerciais B2B pequenos (prospecção com Buscar Empresas + discador + IA).

**Pacotes sugeridos (valores são suposição; calcule com seu custo real):**
- *Nota* (só TurboNotas): porta de entrada barata, notas/mês por faixa.
- *Atendimento*: IA no WhatsApp + CRM + 1 a 2 números, IA incluída até X respostas.
- *Vendas*: Atendimento + disparos + buscar empresas + discador.
- *Completo*: tudo + telefonia (saldo/pacotes) + NF-e.
Regra de ouro: **plano pequeno, upgrade por uso** (respostas de IA extras, minutos, SMS, números) cobrado por saldo/pacote. Evite plano "ilimitado": a IA e a telefonia têm custo variável.

**Funil:** anúncio ou conteúdo → página única → cadastro → **assistente** → primeiro atendimento da IA em até 10 min → teste grátis curto (`TRIAL_DAYS`) → cobrança Asaas. Métrica-mãe: **% de contas que ligam o robô em 24 h** (ativação). Acompanhe também: tempo até a 1ª resposta da IA, contas ativas na semana 4, cancelamento no 1º mês.

**Canais com melhor custo:** Loja de apps da Nuvemshop (TurboNotas), indicação (já existe "Indique e ganhe"), revenda/marca própria (já existe), conteúdo de WhatsApp para pequenos negócios, comunidades de lojistas.

## 4. Roadmap priorizado (impacto × esforço)
**Próximas 2 semanas (alto impacto, baixo esforço)**
- Validar em produção: assistente, IA incluída, contingência, instalação 1 clique (use os guias de teste).
- Aviso por e-mail e no painel quando o cliente chega a 80% e 100% do limite de IA, com botão "comprar pacote de respostas" (reaproveita a loja de pacotes).
- Modelos por segmento no assistente (estúdio, loja, clínica, imobiliária, B2B): prompt, perguntas de qualificação e mensagem de boas-vindas prontos.
- Chave do Google Maps da plataforma com limite (igual à IA).
- Sentry/monitoramento + alerta de queda (UptimeRobot) + backup verificado.

**Próximos 30–60 dias**
- E-mail pronto: remetente compartilhado da plataforma para quem não tem domínio (com limites de reputação).
- Painel "Dinheiro na mesa": leads sem resposta há X horas, conversas quentes paradas, retorno agendado atrasado, com 1 clique para a IA retomar.
- Relatório semanal automático por WhatsApp/e-mail ao dono (conversas, qualificados, vendas, notas emitidas).
- NFC-e (cupom de varejo) com contingência offline, se houver público de balcão.
- Testes automáticos de ponta a ponta (login, assinatura, webhook Asaas, disparo) rodando a cada alteração.

**60–120 dias (diferenciais "classe mundial")**
- **Piloto automático semanal:** a IA propõe 3 ações da semana (reativar clientes antigos, promoção de produto parado do catálogo, follow-up de orçamentos) e executa com 1 clique de aprovação. A base (catálogo, promoções com confirmação, follow-up) já existe.
- **Atendimento por voz com IA** em ligações recebidas e ativas, já na base nativa (Asterisk); falta teste com operadora real.
- **Aprender com as vendas:** a IA lê as conversas que fecharam e sugere melhorias no roteiro.
- **Marketplace de modelos:** clientes e revendedores publicam modelos de atendente por nicho.
- App mobile (PWA já existe) com notificação de lead quente.

## 5. Tronco, Twilio e revenda de serviços
Resumo da resposta; o detalhe operacional está em `docs/GUIA_COMERCIALIZAR_TELEFONIA_E_COBRANCA.md`.
- **Sim, você pode oferecer algo parecido com a Twilio, mas ela é duas coisas:** (a) contratos com operadoras e (b) software. O Turbo Prospect é o (b). O (a) você contrata **no atacado**.
- **Ligação:** contrate tronco SIP + números (DID) de uma operadora/integradora que aceite **revenda** (pergunte por escrito). Cadastre no Gateway de telecom, gere os arquivos do Asterisk e o cliente usa o telefone no navegador, URA, filas e IA. Você cobra por saldo/pacote de minutos com margem.
- **SMS:** contrato SMPP com um fornecedor (cadastro de remetente e conteúdo costuma ser exigido pelas operadoras). Há API própria (`POST /api/v1/sms/messages`).
- **E-mail:** envio nativo com SPF/DKIM/DMARC, ou Resend/SendGrid (recomendado ao começar, porque muitos VPS bloqueiam a porta 25).
- **O que o código já faz:** cadastro de fornecedores, roteamento, saldo, tarifa, números por cliente, gravação, filas, URA, IA em chamadas. **O que ainda não foi provado:** nada disso rodou com operadora real, só com simuladores. Faça a contratação e o roteiro de testes antes de vender.
- **Legal (não sou advogado):** o desenho mais comum é atuar como integrador/CPaaS (serviço de valor adicionado) por cima de operadora autorizada; confirme o enquadramento com advogado de telecom e contador antes de anunciar "venda de números". Telemarketing exige respeito ao Não Me Perturbe, e gravação exige aviso (LGPD).

## 6. Checklist "vendável" (ordem)
1. Servidor: `.env` completo, HTTPS, backup no cron, `pm2 startup`, monitoramento.
2. E-mail do sistema funcionando (recuperação de senha).
3. Asaas em produção com webhook testado por um pagamento real pequeno.
4. Sua chave de IA cadastrada + `PLATFORM_AI_LIMIT_MONTH` definido.
5. Planos e módulos criados; conta de teste por plano.
6. Termos de uso e privacidade publicados; página `/suporte` no ar.
7. Teste completo como cliente novo, num celular: cadastro > pagamento > assistente > primeira resposta da IA.
8. Só depois: telefonia/SMS reais.
