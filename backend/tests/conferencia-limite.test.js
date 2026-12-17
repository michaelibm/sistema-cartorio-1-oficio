// Testes unitários do limite de 24h ÚTEIS da Fila de Conferência (sem banco).
// Manaus = UTC-4 fixo. Dezembro/2026: 10 = quinta, 11 = sexta, 12 = sábado, 14 = segunda.
const test = require('node:test');
const assert = require('node:assert/strict');
const { calcularLimiteConferencia, formatarDataHoraManaus } = require('../services/prazo-service');

const lim = (enviado, feriados = []) => calcularLimiteConferencia(new Date(enviado), feriados).toISOString();

test('segunda -> terça, mesmo horário', () => {
  // seg 14/12 09:00 Manaus = 13:00Z
  assert.equal(lim('2026-12-14T13:00:00Z'), '2026-12-15T13:00:00.000Z');
});

test('sexta 15h -> segunda 15h', () => {
  assert.equal(lim('2026-12-11T19:00:00Z'), '2026-12-14T19:00:00.000Z');
});

test('sábado 10h -> segunda 10h', () => {
  assert.equal(lim('2026-12-12T14:00:00Z'), '2026-12-14T14:00:00.000Z');
});

test('quinta 16h com sexta feriado -> segunda 16h', () => {
  assert.equal(lim('2026-12-10T20:00:00Z', ['2026-12-11']), '2026-12-14T20:00:00.000Z');
});

test('caso noturno que cruza a meia-noite UTC: quinta 22h Manaus -> sexta 22h Manaus', () => {
  // 10/12 22:00 Manaus = 11/12 02:00Z -> 11/12 22:00 Manaus = 12/12 02:00Z
  assert.equal(lim('2026-12-11T02:00:00Z'), '2026-12-12T02:00:00.000Z');
});

test('aceita feriados como Date e string e não depende do fuso do servidor', () => {
  const feriado = new Date(2026, 11, 11); // meia-noite local, como o driver pg entrega DATE
  assert.equal(lim('2026-12-10T20:00:00Z', [feriado]), '2026-12-14T20:00:00.000Z');
});

test('formatarDataHoraManaus usa o relógio de Manaus', () => {
  assert.equal(formatarDataHoraManaus(new Date('2026-12-12T02:00:00Z')), '11/12/2026 22:00');
});
