/** A ativação das trocas que venceram, pela conexão do backoffice (o worker; RN07). */
export interface PixKeyActivationStore {
  /** Os casamentos com uma troca na hora de valer, em ordem de id. */
  dueWeddings(input: { now: Date; weddingId?: string }): Promise<string[]>;
  /** Trava o casamento e ativa; false se a troca já saiu da pendência. */
  activate(input: { weddingId: string; now: Date; alertId: string }): Promise<boolean>;
}

export const PIX_KEY_ACTIVATION_STORE = Symbol('PixKeyActivationStore');
