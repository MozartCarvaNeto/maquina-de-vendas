const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeOrder, orderLeadIds, shuffle, roundRobin } = require('../src/services/broadcastOrder');

const A = ['a1', 'a2', 'a3', 'a4'];
const B = ['b1', 'b2'];
const C = ['c1'];
const seeded = (seed = 1) => () => 0; // rng que sempre devolve 0 → previsível

test('opções inválidas viram o padrão sequencial', () => {
  assert.deepEqual(normalizeOrder(undefined), { mode: 'sequencial', block: 1, deprioritizeReceived: false, lookbackDays: 0 });
  assert.equal(normalizeOrder({ mode: 'xpto', block: 999, lookbackDays: -3 }).mode, 'sequencial');
  assert.equal(normalizeOrder({ block: 999 }).block, 100);
  assert.equal(normalizeOrder({ block: 0 }).block, 1);
});

test('sequencial: lista por lista, na ordem escolhida', () => {
  assert.deepEqual(orderLeadIds([A, B, C], { mode: 'sequencial' }), [...A, ...B, ...C]);
});

test('intercalar: rodízio de 1 em 1 e de 2 em 2', () => {
  assert.deepEqual(orderLeadIds([A, B, C], { mode: 'intercalar' }), ['a1', 'b1', 'c1', 'a2', 'b2', 'a3', 'a4']);
  assert.deepEqual(orderLeadIds([A, B], { mode: 'intercalar', block: 2 }), ['a1', 'a2', 'b1', 'b2', 'a3', 'a4']);
});

test('aleatório mistura todos sem perder nem repetir ninguém', () => {
  const out = orderLeadIds([A, B, C], { mode: 'aleatorio' });
  assert.equal(out.length, 7);
  assert.deepEqual([...out].sort(), [...A, ...B, ...C].sort());
});

test('intercalar_aleatorio: alterna listas e sorteia dentro de cada uma', () => {
  const out = orderLeadIds([A, B], { mode: 'intercalar_aleatorio' });
  assert.deepEqual([...out].sort(), [...A, ...B].sort());
  // posições 0,2,4,5 são da lista A e 1,3 da lista B (alternância preservada)
  assert.deepEqual([0, 2, 4, 5].map((i) => out[i][0]), ['a', 'a', 'a', 'a']);
  assert.deepEqual([1, 3].map((i) => out[i][0]), ['b', 'b']);
});

test('shuffle não altera o original e é uniforme o bastante', () => {
  const orig = [1, 2, 3, 4, 5];
  const copy = orig.slice();
  shuffle(orig);
  assert.deepEqual(orig, copy);
  const firsts = new Set();
  for (let i = 0; i < 200; i += 1) firsts.add(shuffle(orig)[0]);
  assert.equal(firsts.size, 5);
  assert.deepEqual(shuffle([1, 2, 3], seeded()), [2, 3, 1]);
});

test('quem já recebeu vai para o fim, o mais antigo primeiro; quem nunca recebeu mantém a ordem', () => {
  const last = new Map([['a1', 300], ['a3', 100], ['b1', 200]]);
  const out = orderLeadIds([A, B], { mode: 'sequencial', deprioritizeReceived: true }, last);
  assert.deepEqual(out, ['a2', 'a4', 'b2', 'a3', 'b1', 'a1']);
});

test('priorizar sem histórico não muda a ordem', () => {
  assert.deepEqual(orderLeadIds([A], { mode: 'sequencial', deprioritizeReceived: true }, new Map()), A);
});

test('roundRobin com grupos vazios', () => {
  assert.deepEqual(roundRobin([[], ['x'], []], 1), ['x']);
  assert.deepEqual(roundRobin([], 1), []);
});
