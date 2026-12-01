export const PIX_CODE_FLOOD_QUEUE = 'wedding-pix-code-flood';

export interface PixCodeFloodJob {
  weddingId: string;
  /** O dia, no fuso do casamento. */
  day: string;
  codes: number;
}
