// Tema claro/escuro da interface. A escolha fica salva no navegador (localStorage)
// e vale como atributo data-tema na tag <html>; as cores vêm de styles/tema.css.
export const CHAVE_TEMA = 'aguia_tema';
const TEMAS = ['claro', 'escuro'];

// Lê o tema salvo. Padrão e qualquer valor inválido = 'claro'.
export function obterTema() {
  try {
    const salvo = localStorage.getItem(CHAVE_TEMA);
    return TEMAS.includes(salvo) ? salvo : 'claro';
  } catch {
    return 'claro';
  }
}

// Grava o tema no navegador e aplica na página.
export function aplicarTema(tema) {
  const valido = TEMAS.includes(tema) ? tema : 'claro';
  try {
    localStorage.setItem(CHAVE_TEMA, valido);
  } catch {
    // sem localStorage (modo privado, etc.): o tema vale só até recarregar
  }
  document.documentElement.setAttribute('data-tema', valido);
  return valido;
}

// Troca claro <-> escuro e devolve o novo tema.
export function alternarTema() {
  return aplicarTema(obterTema() === 'escuro' ? 'claro' : 'escuro');
}
