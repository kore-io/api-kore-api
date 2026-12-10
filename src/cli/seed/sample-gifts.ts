/**
 * Os presentes de Ana e Marcos ("Dados de exemplo do Kore", Presentes; seed da
 * F7, decisão 375): a chave Pix do casal, a lista, o item na lixeira e os 23
 * presentes informados. Os valores e os nomes são os da nota; o que a nota não
 * define (o preço do fondue, os dias na lixeira, quem assina e quando) segue a
 * proposta do plano da F7, aceita na decisão 382.
 */
export const SAMPLE_GIFTS_WEDDING = 'ana-e-marcos';

/** A chave Pix do casal: e-mail de exemplo, nunca um endereço de verdade (decisão 181(3)). */
export const SAMPLE_PIX_KEY = {
  type: 'email',
  value: 'pix.ana@exemplo.kore.local',
  holderName: 'Ana Beatriz Moreira',
  city: 'Campinas',
  /** A chave valeu desde há 30 dias. */
  activeDaysAgo: 30,
} as const;

export const SAMPLE_GIFTS = [
  { key: 'panelas', kind: 'item', title: 'Jogo de panelas', amountCents: 45_000, position: 1 },
  {
    key: 'lua-de-mel',
    kind: 'fund',
    title: 'Lua de mel em Lisboa',
    suggestedAmountsCents: [10_000, 20_000, 50_000],
    position: 2,
  },
  {
    key: 'cafeteira',
    kind: 'item',
    title: 'Cafeteira',
    amountCents: 38_000,
    position: 3,
    closed: true,
  },
] as const;

/** Na lixeira há 5 dias, como o resto da Lixeira (datas relativas ao dia do seed). */
export const SAMPLE_TRASHED_GIFT = {
  kind: 'item',
  title: 'Aparelho de fondue',
  amountCents: 22_000,
  position: 4,
  daysAgo: 5,
} as const;

/** O último informado, da Família Rocha. */
export const SAMPLE_LAST_DECLARATION = {
  party: 'Família Rocha',
  gift: 'lua-de-mel',
  amountCents: 50_000,
  message: 'Aproveitem muito!',
  /** Há 2 horas. */
  hoursAgo: 2,
} as const;

/** Os outros 22: valores em rodízio, nos grupos ativos, em dias diferentes, sem mensagem. */
export const SAMPLE_DECLARATIONS_BEFORE = 22;
export const SAMPLE_DECLARATION_CYCLE = [
  { gift: 'lua-de-mel', amountCents: 10_000 },
  { gift: 'lua-de-mel', amountCents: 20_000 },
  { gift: 'lua-de-mel', amountCents: 50_000 },
  { gift: 'panelas', amountCents: 45_000 },
] as const;

/**
 * Além dos 23 ativos (decisão 455(8)): um oculto, para o filtro Ocultos, e um
 * desfeito, que não aparece em lugar nenhum. Mais antigos que os ativos, sem
 * mudar o total do Dashboard.
 */
export const SAMPLE_HIDDEN_DECLARATION = {
  gift: 'panelas',
  amountCents: 45_000,
  daysAgo: 23,
} as const;
export const SAMPLE_WITHDRAWN_DECLARATION = {
  gift: 'lua-de-mel',
  amountCents: 10_000,
  daysAgo: 24,
} as const;

/** O aviso agrupado e não lido na central das pessoas donas: os informados mais novos. */
export const SAMPLE_NOTIFIED_DECLARATIONS = 3;
