/** O e-mail com o link da exportação (Conta RN21; texto da Pena). */
export interface DataExportMailer {
  link(input: { to: string; name: string | null; token: string; expiresAt: Date }): Promise<void>;
}

export const DATA_EXPORT_MAILER = Symbol('DataExportMailer');
