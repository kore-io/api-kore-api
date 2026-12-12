import { Inject, Injectable } from '@nestjs/common';
import { ConfirmPixLikeText } from '@/modules/gifts/application/pix-key/confirm-pix-like-text.use-case';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { DEFAULT_SONG_QUESTION, SONG_TEXT_MAX } from '@/modules/site/domain/public-site';
import { SiteFieldsInvalidError } from '@/modules/site/domain/site.errors';
import { SITE_STORE, type SiteStore } from '@/modules/site/application/ports/site-store.port';

/**
 * PUT …/site/song-question (Música RN01 e RN02): a seção Pergunta de música do
 * Editor. `manage_site` (qualquer vínculo). O texto vai sem espaços nas pontas,
 * até 120; vazio volta ao padrão. Desligar só esconde: as sugestões ficam.
 */
@Injectable()
export class UpdateSongQuestion {
  constructor(
    private readonly authorization: WeddingAuthorization,
    @Inject(SITE_STORE) private readonly store: SiteStore,
    private readonly pixLikeText: ConfirmPixLikeText,
  ) {}

  async execute({
    userId,
    weddingId,
    enabled,
    text,
    pixKeyWarningConfirmed = false,
    now,
  }: {
    userId: string;
    weddingId: string;
    enabled: boolean;
    text: string | null;
    /** A pessoa confirmou o aviso de texto com chave Pix (Agradecimento RN11). */
    pixKeyWarningConfirmed?: boolean;
    now: Date;
  }): Promise<{ enabled: boolean; text: string }> {
    await this.authorization.require({ userId, weddingId, action: 'manage_site' });
    const clean = text?.trim() || null;
    if (clean !== null && clean.length > SONG_TEXT_MAX)
      throw new SiteFieldsInvalidError({
        issues: [{ path: 'text', code: 'TOO_LONG', params: { max: SONG_TEXT_MAX } }],
      });
    // RN11: o aviso confirmado vai ao log e aos outros donos; nas 48 h, 409.
    if (pixKeyWarningConfirmed)
      await this.pixLikeText.execute({
        userId,
        weddingId,
        fields: clean ? ['song_question'] : [],
        now,
      });
    await this.store.updateSongQuestion({ weddingId, enabled, text: clean, now });
    return { enabled, text: clean ?? DEFAULT_SONG_QUESTION };
  }
}
