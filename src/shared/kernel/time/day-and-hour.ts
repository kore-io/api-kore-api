/** "28 de set. às 14h" (ou "às 14h30"), no fuso pedido: o formato das datas com hora dos e-mails. */
export function formatDayAndHour({ at, timezone }: { at: Date; timezone: string }): string {
  const day = new Intl.DateTimeFormat('pt-BR', {
    day: 'numeric',
    month: 'short',
    timeZone: timezone,
  }).format(at);
  const [hour, minute] = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  })
    .format(at)
    .split(':');
  return `${day} às ${Number(hour)}h${minute === '00' ? '' : minute}`;
}
