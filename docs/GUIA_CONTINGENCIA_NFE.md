# Contingência da NF-e (SEFAZ fora do ar)

## O que foi feito
Quando a SEFAZ da sua UF cai, o emissor continua emitindo pela **SEFAZ Virtual de Contingência** (SVC):
- **SVC-AN** (Ambiente Nacional): SP, MG, RS, SC, RJ, ES e as demais UFs.
- **SVC-RS**: AM, BA, CE, GO, MA, MS, MT, PE, PR.

Isso vale para a **NF-e modelo 55**, que é o que o emissor gera hoje. O emissor ainda **não emite NFC-e** (cupom de varejo), então a contingência offline da NFC-e não se aplica.

## Como funciona
1. Ao clicar em "Emitir NF-e", o emissor pergunta à SEFAZ se ela está no ar (serviço de status, no máximo 10 s). O resultado vale por 60 segundos.
2. Se ela está fora, a nota é refeita e assinada como contingência (`tpEmis` 6 ou 7, com `dhCont` e `xJust`) e enviada à SVC. A chave de acesso muda, o número da nota é o mesmo.
3. Se a SEFAZ cair exatamente na hora do envio, sem nem conectar, ou responder "108/109 serviço paralisado", a nota é reenviada pela SVC na mesma hora.
4. Notas autorizadas na SVC têm protocolo e valor fiscal normais, **não precisam ser reenviadas** depois. O DANFE sai com o aviso "NF-e emitida em contingência".
5. Quando a SEFAZ volta, o modo automático volta sozinho ao normal.
6. Uma faixa laranja aparece no topo do emissor enquanto houver contingência, e a nota mostra "Emitida em contingência (SVC-AN)".

**Proteção contra nota duplicada:** se a conexão cair **depois** de enviar (sem resposta, timeout, conexão abortada), a nota fica **Pendente** e **não** vai para a SVC. Use "Consultar situação" primeiro. Só se a SEFAZ responder que não recebeu é que a nota pode ser emitida de novo, e então ela sai pelo caminho certo.

Consulta e cancelamento de uma nota emitida em contingência vão para a SVC que a autorizou.

## Configurações
Em **Configurações > Contingência**:
- **Automático** (padrão, recomendado).
- **Forçar contingência**: tudo pela SVC até você voltar ao automático. Útil se a SEFAZ responde, mas está instável.
- **Desligada**: se a SEFAZ cair, a nota fica como rascunho.
- Serviço de contingência: automático pela UF, ou escolha SVC-AN / SVC-RS.
- Botão **Verificar a SEFAZ agora**: testa a SEFAZ normal e a de contingência.

## Limites (leia)
- Se a **SEFAZ e a SVC** estiverem fora ao mesmo tempo, ou o servidor estiver sem internet, a nota fica como **rascunho** com o aviso; tente de novo depois. O emissor não imprime DANFE em papel de segurança (FS-DA) nem faz EPEC.
- Os endereços da **SVC-AN** foram conferidos na página da SEFAZ-SP. Os da **SVC-RS** (iguais aos do SVRS) e a lista de UFs de cada SVC **não foram conferidos**: confirme no Portal Nacional da NF-e. O botão "Verificar a SEFAZ agora" mostra se respondem, e os endereços podem ser corrigidos em Configurações > Endereços da SEFAZ.
- Os testes simulam a SEFAZ. Teste em **homologação**: com "Forçar contingência" ligado, emita uma nota de teste e veja se a SVC autoriza.

## Como aplicar (Windows)
1. Extraia `contingencia-nfe.zip` por cima de `E:\Aplicativos criados\maquina-de-vendas-novo`, aceitando substituir.
2. No prompt:
```
cd /d "E:\Aplicativos criados\maquina-de-vendas-novo"
git add -A
git commit -m "NF-e: modo contingencia (SVC-AN/SVC-RS)"
git push origin main
```

## No servidor
```
ssh root@177.153.38.127
cd ~/maquina-de-vendas
bash deploy/atualizar-servidor.sh --banco
pm2 logs maquina --lines 40 --nostream
```
Não há tabela nova no Turbo Prospect. No emissor, a coluna `contingencia` da tabela de notas é criada sozinha na primeira abertura de cada conta, sem apagar nada. O script já reinicia o serviço `nfe-emissor`.

## Teste em homologação
1. Abra o TurboNotas > Configurações > Contingência, escolha "Forçar contingência" e salve.
2. Emita uma nota de teste: deve aparecer "autorizada em CONTINGÊNCIA (SVC-AN)" e a faixa laranja no topo.
3. Baixe o DANFE: deve ter o aviso de contingência.
4. Volte para "Automático" e emita outra: deve sair normal.
5. Se a SVC rejeitar, a nota mostra o código e o motivo da SEFAZ: me mande o texto.
