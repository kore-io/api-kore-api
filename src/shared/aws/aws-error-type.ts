/**
 * O tipo do erro do SDK da AWS (AccessDeniedException, TimeoutError), para o log.
 * Nunca a mensagem: ela pode trazer ARN, credencial ou o e-mail do destinatário.
 */
export function awsErrorType({ error }: { error: unknown }): string {
  const name = error instanceof Error ? error.name : '';
  return /^[A-Za-z]{1,60}$/.test(name) ? name : 'UnknownError';
}
