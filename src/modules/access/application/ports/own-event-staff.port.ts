export interface OwnEventStaffAccess {
  weddingId: string;
  eventDate: Date | null;
  timezone: string | null;
  city: string | null;
  state: string | null;
  /** Bloqueado ou com a exclusão agendada, sem dizer qual. */
  suspended: boolean;
  partnerNames: string[];
}

/** Os acessos de equipe da própria pessoa, de casamentos em que ela não tem vínculo. */
export interface OwnEventStaff {
  /** Os aceitos e não revogados de quem pede, na transação da requisição. */
  mine(): Promise<OwnEventStaffAccess[]>;
  /**
   * Os acessos que a pessoa já aceitou, quando ela é só equipe (sem vínculo nem
   * perfil); vazio quando não é, ou nunca foi.
   */
  staffOnlyHistory(input: {
    userId: string;
  }): Promise<{ eventDate: Date | null; timezone: string | null; revokedAt: Date | null }[]>;
}

export const OWN_EVENT_STAFF = Symbol('OwnEventStaff');
