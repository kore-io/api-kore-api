/**
 * "12/09 às 20h14", "13/09 às 7h05", "02/09 às 9h": no fuso do casamento, a
 * hora sem o zero à esquerda e, na hora cheia, sem os minutos, como as listas do
 * app e a regra da Voz (decisão 246).
 */
export function listDateTime({ at, timezone }: { at: Date; timezone: string }): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('pt-BR', {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const minutes = parts.minute === '00' ? '' : parts.minute;
  return `${parts.day}/${parts.month} às ${Number(parts.hour)}h${minutes}`;
}
