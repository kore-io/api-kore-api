export type EmailIssue = 'bounce' | 'complaint';

/** A marca de devolução ou reclamação do e-mail da conta (ADR-35; decisão 509). */
export interface EmailIssues {
  /**
   * Marca a conta que usa o endereço hoje e devolve o id dela; nulo quando nada
   * muda: endereço sem conta, conta excluída, marca igual, ou devolução anterior a
   * um login com código ou com uma reclamação já marcada.
   */
  mark(input: { email: string; issue: EmailIssue; occurredAt: Date }): Promise<string | null>;
}

export const EMAIL_ISSUES = Symbol('EmailIssues');
