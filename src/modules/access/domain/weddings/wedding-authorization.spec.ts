import {
  eventDayAllows,
  eventStaffAllows,
  roleAllows,
  WEDDING_ACTIONS,
  type MembershipRole,
  type WeddingAction,
} from './wedding-authorization';

describe('Matriz de papéis (Papéis e permissões)', () => {
  it.each<WeddingAction>(['view', 'invite_partner', 'invite_planner', 'remove_collaborator'])(
    'RN02 - dado o dono, quando faz %s, então pode',
    (action) => {
      expect(roleAllows({ role: 'owner', action })).toBe(true);
    },
  );

  it('RN03 - dado o colaborador, quando vê o casamento, então pode', () => {
    expect(roleAllows({ role: 'collaborator', action: 'view' })).toBe(true);
  });

  it.each<WeddingAction>(['invite_partner', 'invite_planner', 'remove_collaborator'])(
    'RN03 e RN04 - dado o colaborador, quando tenta %s, então não pode (não gerencia colaboradores)',
    (action) => {
      expect(roleAllows({ role: 'collaborator', action })).toBe(false);
    },
  );

  it.each<WeddingAction>(['manage_guests', 'export_guests', 'trash_responded'])(
    'Grupos RN02, Exportação RN07 e Lixeira RN07 - dado o dono, quando faz %s, então pode',
    (action) => {
      expect(roleAllows({ role: 'owner', action })).toBe(true);
    },
  );

  it.each<WeddingAction>(['manage_guests', 'export_guests'])(
    'Grupos RN02 e Exportação RN07 - dado o colaborador (cerimonialista ou vendedor), quando faz %s, então pode (decisão 186(4))',
    (action) => {
      expect(roleAllows({ role: 'collaborator', action })).toBe(true);
    },
  );

  it('Lixeira RN07 - dado o colaborador, quando tenta mandar para a lixeira quem já respondeu, então não pode (decisão 184(15))', () => {
    expect(roleAllows({ role: 'collaborator', action: 'trash_responded' })).toBe(false);
  });

  it('Publicação RN02 - só o dono publica o site; a colaboradora, não', () => {
    expect(roleAllows({ role: 'owner', action: 'publish_site' })).toBe(true);
    expect(roleAllows({ role: 'collaborator', action: 'publish_site' })).toBe(false);
  });

  it('Preço e cotação RN04 e Publicar e pagar RN01 - só o dono cota e paga (manage_billing)', () => {
    expect(roleAllows({ role: 'owner', action: 'manage_billing' })).toBe(true);
    expect(roleAllows({ role: 'collaborator', action: 'manage_billing' })).toBe(false);
  });

  it('Prazo RN04 - depois do prazo, só o dono altera respostas', () => {
    expect(roleAllows({ role: 'owner', action: 'edit_response_after_deadline' })).toBe(true);
    expect(roleAllows({ role: 'collaborator', action: 'edit_response_after_deadline' })).toBe(
      false,
    );
  });

  it('Lista de presentes RN04 - dono e colaboradora montam a lista (manage_gifts)', () => {
    expect(roleAllows({ role: 'owner', action: 'manage_gifts' })).toBe(true);
    expect(roleAllows({ role: 'collaborator', action: 'manage_gifts' })).toBe(true);
  });

  it.each<WeddingAction>([
    'manage_pix_key',
    'remove_declared_gift',
    'view_declared_gift_details',
    'export_declared_gifts',
    'hide_declared_gifts',
  ])(
    'Chave Pix do casal RN01, Lista RN07 e Informados RN07 a RN09 - só o dono faz %s',
    (action) => {
      expect(roleAllows({ role: 'owner', action })).toBe(true);
      expect(roleAllows({ role: 'collaborator', action })).toBe(false);
    },
  );

  it('decisão 408(5) - lista de permissão por papel: o dono faz exatamente todas as ações; o colaborador, exatamente as 12 da lista', () => {
    const allowed = (role: MembershipRole) =>
      WEDDING_ACTIONS.filter((action) => roleAllows({ role, action })).sort();
    expect(allowed('owner')).toEqual([...WEDDING_ACTIONS].sort());
    expect(allowed('collaborator')).toEqual([
      'check_in',
      'export_guests',
      'manage_event_day_settings',
      'manage_event_staff',
      'manage_gifts',
      'manage_guests',
      'manage_seating',
      'manage_site',
      'move_seat',
      'view',
      'view_event_day',
      'view_seating',
    ]);
  });

  const EVENT_DAY: WeddingAction[] = [
    'check_in',
    'manage_event_day_settings',
    'manage_event_staff',
    'manage_seating',
    'move_seat',
    'view_event_day',
    'view_seating',
  ];

  it('Equipe do evento RN06 e RN07 - a equipe faz exatamente ver o Check-in, marcar chegada e mudar de mesa', () => {
    expect(WEDDING_ACTIONS.filter((action) => eventStaffAllows({ action })).sort()).toEqual([
      'check_in',
      'move_seat',
      'view_event_day',
    ]);
  });

  it.each(EVENT_DAY)(
    'Mapa de mesas RN01 e Equipe do evento RN03 (407(3)) - o dono e a cerimonialista fazem %s; o vendedor, não',
    (action) => {
      expect(eventDayAllows({ role: 'owner', referrerKind: null, action })).toBe(true);
      expect(eventDayAllows({ role: 'collaborator', referrerKind: 'planner', action })).toBe(true);
      expect(eventDayAllows({ role: 'collaborator', referrerKind: 'seller', action })).toBe(false);
    },
  );

  it('Mapa de mesas RN01 - a pessoa dona que também é vendedora continua podendo; fora do Dia do evento o vendedor não muda', () => {
    expect(
      eventDayAllows({ role: 'owner', referrerKind: 'seller', action: 'manage_seating' }),
    ).toBe(true);
    expect(
      eventDayAllows({ role: 'collaborator', referrerKind: 'seller', action: 'manage_guests' }),
    ).toBe(true);
  });

  it('decisão 408(5) - recusa por padrão: um papel desconhecido não faz nada e nenhum papel faz uma ação desconhecida (nem o dono)', () => {
    for (const action of WEDDING_ACTIONS)
      expect(roleAllows({ role: 'novo_papel' as MembershipRole, action })).toBe(false);
    expect(roleAllows({ role: 'owner', action: 'nova_acao' as WeddingAction })).toBe(false);
    expect(roleAllows({ role: 'collaborator', action: 'nova_acao' as WeddingAction })).toBe(false);
  });
});
