// backend/src/services/broadcastOrder.js
//
// Ordem em que um disparo percorre os contatos. Funções puras (sem banco) para ficar fácil de testar.
//
// Opções (ficam em audienceFilter.order):
//   mode:  'sequencial'           lista por lista, na ordem escolhida (padrão, igual ao comportamento antigo)
//          'intercalar'           alterna entre as listas (N contatos de cada, em rodízio), cada lista em sequência
//          'intercalar_aleatorio' alterna entre as listas e sorteia a ordem dos contatos dentro de cada lista
//          'aleatorio'            mistura TODOS os contatos das listas selecionadas
//   block: quantos contatos de cada lista por vez no modo intercalar (1 a 100)
//   deprioritizeReceived: quem já recebeu disparo recentemente vai para o FIM da fila
//   lookbackDays: janela do histórico (0 = todo o histórico)
const crypto = require('crypto');

const MODES = ['sequencial', 'intercalar', 'intercalar_aleatorio', 'aleatorio'];

function normalizeOrder(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const mode = MODES.includes(o.mode) ? o.mode : 'sequencial';
  const block = Math.min(100, Math.max(1, parseInt(o.block, 10) || 1));
  const lookback = parseInt(o.lookbackDays, 10);
  return {
    mode,
    block,
    deprioritizeReceived: Boolean(o.deprioritizeReceived),
    lookbackDays: Number.isFinite(lookback) && lookback > 0 ? Math.min(lookback, 3650) : 0
  };
}

function randomInt(max) {
  return crypto.randomInt(max);
}

// Fisher-Yates (não altera o array recebido).
function shuffle(items, rng = randomInt) {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = rng(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Rodízio: pega `block` contatos de cada grupo por vez até esvaziar todos.
function roundRobin(groups, block) {
  const out = [];
  const cursors = groups.map(() => 0);
  let remaining = groups.reduce((n, g) => n + g.length, 0);
  while (remaining > 0) {
    for (let g = 0; g < groups.length; g += 1) {
      const take = Math.min(block, groups[g].length - cursors[g]);
      for (let k = 0; k < take; k += 1) out.push(groups[g][cursors[g] + k]);
      cursors[g] += take;
      remaining -= take;
    }
  }
  return out;
}

/**
 * @param {Array<Array<string>>} groups  ids dos contatos por lista (já sem repetidos), na ordem de escolha das listas
 * @param {object} order                 opções normalizadas
 * @param {Map<string, number>} [lastReceived]  leadId → quando recebeu o último disparo (ms)
 * @returns {string[]} ids na ordem final de envio
 */
function orderLeadIds(groups, order, lastReceived = new Map(), rng = randomInt) {
  const opt = normalizeOrder(order);
  let ids;
  if (opt.mode === 'aleatorio') ids = shuffle(groups.flat(), rng);
  else if (opt.mode === 'intercalar') ids = roundRobin(groups, opt.block);
  else if (opt.mode === 'intercalar_aleatorio') ids = roundRobin(groups.map((g) => shuffle(g, rng)), opt.block);
  else ids = groups.flat();

  if (!opt.deprioritizeReceived || lastReceived.size === 0) return ids;

  // Quem nunca recebeu mantém a ordem escolhida e vai primeiro. Quem já recebeu vai depois,
  // começando por quem recebeu há mais tempo (a ordem escolhida desempata).
  const fresh = [];
  const received = [];
  ids.forEach((id, index) => {
    if (lastReceived.has(id)) received.push({ id, index, at: lastReceived.get(id) });
    else fresh.push(id);
  });
  received.sort((a, b) => a.at - b.at || a.index - b.index);
  return fresh.concat(received.map((r) => r.id));
}

module.exports = { MODES, normalizeOrder, shuffle, roundRobin, orderLeadIds };
