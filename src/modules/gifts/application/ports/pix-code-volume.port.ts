/**
 * Quantos códigos o casamento entregou no dia (Presentes no site RN08; decisão
 * 382, D6). Acima do limite, abre o alerta do Admin; nunca barra o código.
 */
export interface PixCodeVolume {
  count(input: { weddingId: string; timezone: string | null; now: Date }): Promise<void>;
}

export const PIX_CODE_VOLUME = Symbol('PixCodeVolume');

/** A abertura do alerta, no worker. */
export interface PixCodeFloodAlerts {
  open(input: { weddingId: string; day: string; codes: number; now: Date }): Promise<void>;
}

export const PIX_CODE_FLOOD_ALERTS = Symbol('PixCodeFloodAlerts');
