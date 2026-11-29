/** O QR de um copia e cola, em SVG (Chave Pix do casal RN17): correção M e borda de 4 módulos. */
export interface PixQrRenderer {
  svg(input: { payload: string }): Promise<string>;
}

export const PIX_QR_RENDERER = Symbol('PixQrRenderer');
