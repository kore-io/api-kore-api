/** O QR do convite impresso (Envios RN09): só o link do grupo, com correção de erro M. */
export interface QrRenderer {
  /** SVG preto sobre branco, com margem de 4 módulos (Mesa e QR no site RN06). */
  svg({ url }: { url: string }): Promise<string>;
  /** PNG de 1024 × 1024. */
  png({ url }: { url: string }): Promise<Buffer>;
  /** PDF A4, um QR por página, com o nome do grupo embaixo e nada mais. */
  pdf({ pages }: { pages: readonly { url: string; name: string }[] }): Promise<Buffer>;
}

export const QR_RENDERER = Symbol('QrRenderer');
