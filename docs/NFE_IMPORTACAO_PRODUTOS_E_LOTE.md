# NF-e: importação sem duplicar produtos, NCM padrão, edição em lote e correção na nota

## O que mudou
1. **Importação não duplica mais produtos.** Ao importar pedidos das lojas (Nuvemshop, Shopify, WooCommerce, Mercado Livre) ou uma planilha, cada item é procurado, nesta ordem, por: código/SKU → código de loja já visto (apelido) → EAN → descrição (sem acento/maiúsculas/pontuação). Achou: **mantém o código já cadastrado**, guarda o código recebido como apelido e não cria nada. Só cria produto quando realmente não existe.
2. **NCM padrão antes de importar.** Campo na tela de Integrações (ao lado de "Últimos N dias"), na Importar planilha de produtos e em Produtos > "Editar em lote / NCM padrão". Vale para produtos novos e para existentes **sem NCM** (não mexe em quem já tem). Fica guardado para a próxima importação.
3. **Edição em lote** (Produtos > "Editar em lote"): preencha NCM, CEST, CFOP, unidade, origem, CST/CSOSN e alíquotas em um campo só e aplique nos marcados, em todos sem NCM, em todos os incompletos ou em tudo da busca atual. Opção de não sobrescrever o que já está preenchido.
4. **Corrigir o produto dentro da nota**: em cada item da nota (editar nota), "dados fiscais / corrigir produto". Escolha "no produto" (o cadastro é corrigido e vale para as próximas notas e importações) ou "só nesta nota". Itens sem NCM abrem o painel automaticamente.
5. **Unificar produtos repetidos já existentes** (Produtos > "Unificar N grupos"): junta os duplicados criados pelas importações antigas no cadastro mais completo; as notas são religadas e os códigos antigos viram apelidos.

## Atualizar
Sem mudanças no banco a fazer: as tabelas novas (`produto_aliases`, `ajustes`) são criadas sozinhas na primeira abertura de cada conta. Basta atualizar o servidor (`bash deploy/atualizar-servidor.sh`).

## Observações
- Produtos de variações diferentes com a **mesma descrição** e sem SKU próprio serão tratados como o mesmo. Se isso não serve para você, desmarque "reconhecer produto repetido pela descrição" em Produtos > ajustes (continua reconhecendo por código e EAN).
- Em nota já existente, o painel vem com "só nesta nota" para itens que já têm NCM, para não sobrescrever o cadastro sem querer.
