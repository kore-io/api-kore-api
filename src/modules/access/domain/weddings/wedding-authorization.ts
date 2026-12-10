export type MembershipRole = 'owner' | 'collaborator';

/**
 * Ações sobre um casamento que a Fase 0 autoriza (Papéis e permissões). Cada
 * fase acrescenta as suas aqui, com a regra da spec.
 */
export type WeddingAction =
  /** Ver o casamento (RN01): qualquer vínculo ativo. */
  | 'view'
  /** Convidar o parceiro (RN02 de Convites): dono. */
  | 'invite_partner'
  /** Convidar o cerimonialista (RN02 de Convites): dono. */
  | 'invite_planner'
  /** Remover colaborador (RN02, RN03 e RN06 de Papéis): só o dono. */
  | 'remove_collaborator'
  /** Mexer na lista de convidados, tags e lixeira (Grupos RN02): qualquer vínculo (186(4)). */
  | 'manage_guests'
  /** Exportar a lista (Exportação RN07): qualquer vínculo (186(4)). */
  | 'export_guests'
  /** Mandar para a lixeira quem já respondeu (Lixeira RN07): só o dono (184(15)). */
  | 'trash_responded'
  /** Editar o site e enviar imagens (Dados básicos RN04; F2): qualquer vínculo. */
  | 'manage_site'
  /** Publicar o site (Publicação por Cortesia RN02; F4): só o dono. */
  | 'publish_site'
  /** Alterar resposta depois do prazo ou no pós-evento (Prazo RN04; F4): só o dono. */
  | 'edit_response_after_deadline'
  /** Mostrar ou ocultar a assinatura da assessoria (Assinatura RN05; F6): só o dono. */
  | 'manage_planner_credit'
  /**
   * Cotar, pagar e ver os valores da cobrança (Preço e cotação RN04; Publicar
   * e pagar RN01; F3): só o dono. Inclui publicar (`publish_site`).
   */
  | 'manage_billing'
  /**
   * Montar a lista de presentes: criar, editar, ordenar, encerrar, reabrir,
   * remover sem informados e restaurar (Lista de presentes RN04; F7): qualquer
   * vínculo.
   */
  | 'manage_gifts'
  /**
   * Cadastrar, trocar, testar e cancelar a chave Pix do casamento (Chave Pix do
   * casal RN01; Papéis RN09; F7): só o dono.
   */
  | 'manage_pix_key'
  /** Remover presente com informados (Lista de presentes RN07; F7): só o dono. */
  | 'remove_declared_gift'
  /** Ver o valor, a mensagem e quem assinou (Presentes informados RN08; F7): só o dono. */
  | 'view_declared_gift_details'
  /** Exportar os presentes informados (Presentes informados RN09; F7): só o dono. */
  | 'export_declared_gifts'
  /** Ocultar e reexibir um presente informado (Presentes informados RN07; F7): só o dono. */
  | 'hide_declared_gifts'
  /*
   * Dia do evento (F9): o dono e a colaboradora cerimonialista. O vendedor, que
   * também é `collaborator`, é recusado pelo `eventDayAllows`.
   */
  /** Convidar, reenviar e remover a equipe (Equipe do evento RN03 e RN09). */
  | 'manage_event_staff'
  /** Ver o mapa de mesas (Mapa de mesas RN01). */
  | 'view_seating'
  /** Criar, editar e remover mesas; sentar em lote (Mapa de mesas RN01). */
  | 'manage_seating'
  /** Mudar uma pessoa de mesa (Mapa de mesas RN01); também da equipe. */
  | 'move_seat'
  /** As chaves "Mostrar a mesa" e "Mostrar o QR" no site (Mapa de mesas RN09). */
  | 'manage_event_day_settings'
  /** Ver o Check-in (Equipe do evento RN06); também da equipe. */
  | 'view_event_day'
  /** Marcar e desfazer a chegada (Equipe do evento RN06); também da equipe. */
  | 'check_in';

/**
 * Toda ação que existe. O `satisfies Record<WeddingAction, true>` faz o
 * compilador exigir uma entrada para cada ação do tipo: uma ação nova sem
 * entrada aqui não compila, em vez de virar 403 para o dono.
 */
const ALL_ACTIONS = {
  view: true,
  invite_partner: true,
  invite_planner: true,
  remove_collaborator: true,
  manage_guests: true,
  export_guests: true,
  trash_responded: true,
  manage_site: true,
  publish_site: true,
  edit_response_after_deadline: true,
  manage_planner_credit: true,
  manage_billing: true,
  manage_gifts: true,
  manage_pix_key: true,
  remove_declared_gift: true,
  view_declared_gift_details: true,
  export_declared_gifts: true,
  hide_declared_gifts: true,
  manage_event_staff: true,
  view_seating: true,
  manage_seating: true,
  move_seat: true,
  manage_event_day_settings: true,
  view_event_day: true,
  check_in: true,
} satisfies Record<WeddingAction, true>;

export const WEDDING_ACTIONS = Object.keys(ALL_ACTIONS) as readonly WeddingAction[];

/** As ações do Dia do evento: o vendedor não faz nenhuma (decisão 407(3)). */
const EVENT_DAY_ACTIONS: ReadonlySet<WeddingAction> = new Set<WeddingAction>([
  'manage_event_staff',
  'view_seating',
  'manage_seating',
  'move_seat',
  'manage_event_day_settings',
  'view_event_day',
  'check_in',
]);

/**
 * A lista da equipe do evento (Equipe do evento RN06 e RN07), fora do
 * `MembershipRole`: ação nova não vale para ela até ser posta aqui.
 */
const EVENT_STAFF_ALLOWED: ReadonlySet<WeddingAction> = new Set<WeddingAction>([
  'view_event_day',
  'check_in',
  'move_seat',
]);

/**
 * O que cada papel pode (decisão 408(5)): uma lista de permissão por papel.
 * Papel sem linha aqui, ou ação fora da lista dele, é recusado: um papel novo
 * não herda nada. O `Record` obriga quem cria um papel a listá-lo.
 */
const ROLE_ALLOWED: Readonly<Record<MembershipRole, ReadonlySet<WeddingAction>>> = {
  owner: new Set<WeddingAction>(WEDDING_ACTIONS),
  collaborator: new Set<WeddingAction>([
    'view',
    'manage_guests',
    'export_guests',
    'manage_site',
    'manage_gifts',
    ...EVENT_DAY_ACTIONS,
  ]),
};

/**
 * A matriz de papéis (RN02 a RN04 de Papéis): o dono faz tudo o que existe; o
 * colaborador (cerimonialista, ou vendedor antes do aceite) só o que está na
 * lista dele. A autorização central é esta função; a RLS é a segunda barreira.
 */
export function roleAllows({
  role,
  action,
}: {
  role: MembershipRole;
  action: WeddingAction;
}): boolean {
  return ROLE_ALLOWED[role]?.has(action) ?? false;
}

/**
 * Mudar a data, a UF e o endereço do site (Dados básicos RN04; decisão 207,
 * item 13): o dono, ou, num casamento sem dono ativo, o colaborador com
 * perfil de indicador `seller` (decisões 31 e 65) ou a cerimonialista que o
 * criou (Novo casamento RN08). Fica fora do `roleAllows`
 * porque depende do perfil de indicador e do casamento, não só do papel: o
 * vendedor e a cerimonialista são os dois `collaborator`.
 */
export function canManageSiteIdentity({
  role,
  referrerKind,
  hasActiveOwner,
  createdByMe,
  referralSource,
}: {
  role: MembershipRole;
  referrerKind: 'planner' | 'seller' | null;
  hasActiveOwner: boolean;
  createdByMe: boolean;
  referralSource: string | null;
}): boolean {
  if (role === 'owner') return true;
  if (hasActiveOwner) return false;
  if (referrerKind === 'seller') return true;
  // Novo casamento RN08 (decisão 223, D10): a cerimonialista que criou o
  // casamento, até o aceite do casal.
  return referrerKind === 'planner' && createdByMe && referralSource === 'created_by_planner';
}

export function eventStaffAllows({ action }: { action: WeddingAction }): boolean {
  return EVENT_STAFF_ALLOWED.has(action);
}

/**
 * Quem tem vínculo, nas rotas do Dia do evento (Mapa de mesas RN01; Equipe do
 * evento RN03; decisão 407(3)): a matriz de papéis, menos o vendedor. Como o
 * `canManageSiteIdentity`, olha o perfil de indicador, porque o vendedor e a
 * cerimonialista são os dois `collaborator`.
 */
export function eventDayAllows({
  role,
  referrerKind,
  action,
}: {
  role: MembershipRole;
  referrerKind: 'planner' | 'seller' | null;
  action: WeddingAction;
}): boolean {
  if (role !== 'owner' && referrerKind === 'seller' && EVENT_DAY_ACTIONS.has(action)) return false;
  return roleAllows({ role, action });
}
