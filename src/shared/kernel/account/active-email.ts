/**
 * O e-mail de uma conta que está logada ou que vai receber algo. Só a lápide da
 * conta excluída tem e-mail nulo (Conta RN11; CHECK chk_users_email_deleted), e ela
 * nunca chega aqui: quem lê uma conta viva usa este atalho, e a leitura que passa
 * por contas excluídas (listas de destinatários) filtra o nulo na consulta.
 */
export function activeEmail({ email }: { email: string | null }): string {
  if (email === null) throw new Error('A conta excluída não tem e-mail.');
  return email;
}

/** Os destinatários que ainda têm e-mail: o job de e-mail pula quem foi excluído. */
export function withEmail<T extends { email: string | null }>(
  items: readonly T[],
): (T & { email: string })[] {
  return items.filter((item): item is T & { email: string } => item.email !== null);
}
