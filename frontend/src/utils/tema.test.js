import { CHAVE_TEMA, obterTema, aplicarTema, alternarTema } from './tema';

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-tema');
});

test('o padrão é o tema claro', () => {
  expect(obterTema()).toBe('claro');
});

test('valor inválido guardado vira claro', () => {
  localStorage.setItem(CHAVE_TEMA, 'roxo');
  expect(obterTema()).toBe('claro');
});

test('aplicarTema grava no navegador e marca o <html>', () => {
  aplicarTema('escuro');
  expect(localStorage.getItem(CHAVE_TEMA)).toBe('escuro');
  expect(document.documentElement.getAttribute('data-tema')).toBe('escuro');
  expect(obterTema()).toBe('escuro');
});

test('aplicarTema com valor inválido cai no claro', () => {
  expect(aplicarTema('xyz')).toBe('claro');
  expect(document.documentElement.getAttribute('data-tema')).toBe('claro');
});

test('alternarTema vai e volta e devolve o novo tema', () => {
  expect(alternarTema()).toBe('escuro');
  expect(document.documentElement.getAttribute('data-tema')).toBe('escuro');
  expect(alternarTema()).toBe('claro');
  expect(localStorage.getItem(CHAVE_TEMA)).toBe('claro');
});

test('sem localStorage não quebra e continua claro', () => {
  const original = Storage.prototype.getItem;
  Storage.prototype.getItem = () => { throw new Error('bloqueado'); };
  try {
    expect(obterTema()).toBe('claro');
  } finally {
    Storage.prototype.getItem = original;
  }
});
