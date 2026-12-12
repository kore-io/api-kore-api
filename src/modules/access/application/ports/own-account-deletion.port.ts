/** O pedido de exclusão aberto da própria pessoa, na transação dela (RLS). */
export interface OwnAccountDeletion {
  current(input: { userId: string }): Promise<{
    requestedAt: Date;
    /** AAAA-MM-DD, o dia do fim do acesso em Brasília. */
    accessEndsOn: string;
    /** Os casamentos em que o Cancelar a deixa como única dona (S3). */
    soleOwnerAfterCancel: { weddingId: string; name: string }[];
  } | null>;
}

export const OWN_ACCOUNT_DELETION = Symbol('OwnAccountDeletion');
