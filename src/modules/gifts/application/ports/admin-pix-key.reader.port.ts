import type { RequestedBy } from '@/modules/gifts/application/ports/pix-key-store.port';
import type { PixKeyRecord } from '@/modules/gifts/domain/pix-key-view';

/** As linhas da chave de um casamento para o Backoffice: sem o cifrado e os hashes (RN16). */
export interface AdminPixKeyReader {
  rows(input: { weddingId: string }): Promise<(PixKeyRecord & RequestedBy)[]>;
}

export const ADMIN_PIX_KEY_READER = Symbol('AdminPixKeyReader');
