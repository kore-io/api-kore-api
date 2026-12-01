/** "R$ 500" ou "R$ 1.500,50": os centavos só quando houver (Voz). O espaço não quebra. */
export function amountInReais({ amountCents }: { amountCents: number }): string {
  const digits = amountCents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amountCents / 100);
}
