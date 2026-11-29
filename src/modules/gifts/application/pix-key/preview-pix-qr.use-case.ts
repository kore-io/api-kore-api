import { Inject, Injectable } from '@nestjs/common';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import { requireRecentSession } from '@/modules/access/domain/sessions/recent-session';
import { buildBrCode } from '@/shared/kernel/pix/br-code';
import { normalizePixKey, type PixKeyType } from '@/shared/kernel/pix/pix-key';
import {
  PIX_QR_RENDERER,
  type PixQrRenderer,
} from '@/modules/gifts/application/ports/pix-qr-renderer.port';

/**
 * Teste o QR no seu banco (Chave Pix do casal RN04): o QR real dos dados
 * digitados, sem valor, com sessão recente (RN05). Não grava nada.
 */
@Injectable()
export class PreviewPixQr {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(PIX_QR_RENDERER) private readonly renderer: PixQrRenderer,
  ) {}

  async execute({
    session,
    weddingId,
    keyType,
    key,
    holderName,
    city,
    now,
  }: {
    session: Pick<AuthenticatedSession, 'userId' | 'authenticatedAt'>;
    weddingId: string;
    keyType: PixKeyType;
    key: string;
    holderName: string;
    city: string;
    now: Date;
  }): Promise<{ qrSvg: string; copyPaste: string }> {
    await this.authorization.require({
      userId: session.userId,
      weddingId,
      action: 'manage_pix_key',
    });
    requireRecentSession({ session, now });
    // O DTO já recusou a chave fora do formato.
    const normalized = normalizePixKey({ type: keyType, value: key })!;
    const copyPaste = buildBrCode({ key: normalized, holderName, city });
    return { copyPaste, qrSvg: await this.renderer.svg({ payload: copyPaste }) };
  }
}
