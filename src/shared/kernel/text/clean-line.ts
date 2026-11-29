/**
 * Um texto de uma linha como a pessoa o vê: quebras e tabulações viram espaço,
 * e saem os caracteres invisíveis (controle, formatação e direção do texto, como
 * o U+202E). Não escapa HTML: quem mostra escapa.
 */
export function cleanLine({ value }: { value: string }): string {
  return value.replace(/\s+/g, ' ').replace(/\p{C}/gu, '').replace(/ {2,}/g, ' ').trim();
}
