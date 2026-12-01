# Disparos: ordem de envio e prioridade para quem ainda não recebeu

No formulário de novo disparo (Público-alvo):
- **Por Lista de Leads**: agora dá para marcar **várias listas**. A ordem em que você marca vale para o envio.
- **Ordem de envio**
  - *Em sequência*: lista por lista, na ordem marcada (comportamento antigo).
  - *Intercalar listas*: alterna entre as listas (campo "contatos de cada lista por vez": 1 = um de cada; 10 = blocos de dez).
  - *Intercalar listas e sortear dentro de cada lista*: alterna listas e embaralha os contatos de cada lista.
  - *Aleatório*: mistura todos os contatos das listas escolhidas (ou de todo o público).
- **Deixar por último quem já recebeu disparo**: olha os envios **do mesmo canal** nos últimos 7/15/30/60/90 dias (ou todo o histórico). Quem nunca recebeu vai primeiro, na ordem escolhida; quem já recebeu vai depois, começando por quem recebeu há mais tempo.
- **Ver tamanho do público e histórico** mostra quantos nunca receberam, quantos já receberam e, nos últimos 5 disparos, quantos contatos deste público estavam neles.

Detalhes
- A ordem é decidida **uma vez**, quando o disparo começa (público fixado). Pausar/retomar ou reiniciar o servidor mantém a mesma ordem (o sorteio não muda).
- Contato com telefone (ou e-mail) repetido entre listas entra uma vez só, na primeira lista em que aparece.
- Disparos já em andamento não mudam de ordem.
- Disparo recorrente refaz a ordem (inclusive o sorteio) a cada rodada.
- Precisa de `bash deploy/atualizar-servidor.sh --banco` (nova coluna `position` em `broadcast_recipients`).
