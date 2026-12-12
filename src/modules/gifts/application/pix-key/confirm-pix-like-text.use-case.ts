import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@/shared/config/app-config.service';
import { requireNoRecentAccessChange } from '@/modules/access/domain/members/recent-access-change';
import {
  APPLICATION_LOG_WRITER,
  type ApplicationLogWriter,
} from '@/modules/logs/application/ports/application-log-writer.port';
import {
  PIX_LIKE_TEXT_STORE,
  type PixLikeTextStore,
} from '@/modules/gifts/application/ports/pix-like-text-store.port';
import { PixKeyNotices } from './pix-key-notices.service';

/** Os campos de texto do site que o aviso nomeia: o agradecimento e as seções. */
export type PixLikeTextField =
  | 'thank_you'
  | 'story'
  | 'countdown'
  | 'ceremony'
  | 'lodging'
  | 'dress_code'
  | 'faq'
  | 'gifts'
  | 'song_question';

/** Os nomes do Editor (`site.sections.names`), os que a pessoa procura ao receber o aviso. */
export const SECTION_NAMES: Record<PixLikeTextField, string> = {
  thank_you: 'Agradecimento',
  story: 'Nossa história',
  countdown: 'Contagem regressiva',
  ceremony: 'Cerimônia & Recepção',
  lodging: 'Hospedagem e transporte',
  dress_code: 'Dress code',
  faq: 'FAQ',
  gifts: 'Presentes',
  song_question: 'Pergunta de música',
};

/**
 * O Salvar com o aviso da chave Pix confirmado (Agradecimento RN11; decisão
 * 484(6)). O servidor não detecta a chave (473(9)): só recusa nas 48 h depois
 * da troca do e-mail de acesso, grava `site.pix_like_text_confirmed` (os campos,
 * nunca o texto) e avisa as outras pessoas donas pela caixa de saída da chave.
 * Enquanto valer o Cancelar de uma troca de e-mail de quem salvou, uma cópia sem
 * nomes vai também ao endereço antigo (Conta RN03).
 * Tudo na transação do Salvar: se ele falhar, nada disso fica.
 */
@Injectable()
export class ConfirmPixLikeText {
  private readonly siteUrl: string;

  constructor(
    @Inject(PIX_LIKE_TEXT_STORE) private readonly store: PixLikeTextStore,
    @Inject(APPLICATION_LOG_WRITER) private readonly log: ApplicationLogWriter,
    private readonly notices: PixKeyNotices,
    config: AppConfigService,
  ) {
    this.siteUrl = config.get({ key: 'SITE_URL' }).replace(/\/+$/, '');
  }

  /** Lança `RecentAccessChangeError` nas 48 h. Sem campo de texto no Salvar, só confere a trava. */
  async execute({
    userId,
    weddingId,
    fields,
    now,
  }: {
    userId: string;
    weddingId: string;
    fields: readonly PixLikeTextField[];
    now: Date;
  }): Promise<void> {
    const context = await this.store.context({ weddingId, userId, now });
    requireNoRecentAccessChange({ accessEmailChangedAt: context.accessEmailChangedAt, now });
    if (fields.length === 0) return;

    await this.log.record({
      entry: {
        action: 'site.pix_like_text_confirmed',
        actorKind: 'user',
        actorUserId: userId,
        weddingId,
        entityType: 'wedding',
        entityId: weddingId,
        data: { fields: [...fields] },
      },
    });

    const { others, timezone } = await this.notices.recipients({
      weddingId,
      requesterId: userId,
    });
    for (const owner of others)
      await this.notices.send({
        weddingId,
        owner,
        timezone,
        now,
        notice: {
          email: 'pix_like_text',
          actorName: context.actorFirstName,
          sections: fields.map((field) => SECTION_NAMES[field]),
          siteUrl: context.slug ? `${this.siteUrl}/${context.slug.toLowerCase()}` : null,
        },
      });
    if (context.openOldEmail)
      await this.notices.send({
        weddingId,
        // O destinatário da linha é a própria conta; o endereço é o antigo.
        owner: {
          userId,
          email: context.openOldEmail,
          firstName: null,
        },
        timezone,
        now,
        notice: { email: 'pix_like_text', toOldEmail: true },
      });
  }
}
