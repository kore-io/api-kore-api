export interface DataExportContent {
  account: {
    id: string;
    email: string | null;
    name: string | null;
    createdAt: Date;
    lastLoginAt: Date | null;
    lastEmailLoginAt: Date | null;
    emailIssue: 'bounce' | 'complaint' | null;
    emailIssueAt: Date | null;
    termsVersion: string | null;
    termsAcceptedAt: Date | null;
    eventStaffTermsVersion: string | null;
    eventStaffTermsAcceptedAt: Date | null;
  };
  loginMethods: { provider: string; createdAt: Date }[];
  weddings: {
    weddingId: string;
    slug: string | null;
    role: 'owner' | 'collaborator';
    since: Date;
    leftAt: Date | null;
  }[];
  eventStaff: {
    weddingId: string;
    status: string;
    grantedAt: Date;
    acceptedAt: Date | null;
    revokedAt: Date | null;
  }[];
  referrer: {
    kind: string;
    referralCode: string;
    status: string;
    ratePercent: number;
    taxIdType: 'cpf' | 'cnpj' | null;
    taxIdEncrypted: string | null;
    planner: {
      creditName: string | null;
      phone: string | null;
      whatsapp: string | null;
      cities: string[];
    } | null;
  } | null;
  organizations: { organizationId: string; name: string; role: string; since: Date }[];
}

/** Abrir o link e ler os dados da própria pessoa, na transação dela (a RLS só mostra os dela). */
export interface OwnDataExport {
  /** Só o link da própria pessoa da sessão (a função lê `current_user_id()`). */
  open(input: { tokenHash: string; now: Date }): Promise<'ok' | 'expired' | 'not_found'>;
  content(input: { userId: string }): Promise<DataExportContent>;
}

export const OWN_DATA_EXPORT = Symbol('OwnDataExport');
