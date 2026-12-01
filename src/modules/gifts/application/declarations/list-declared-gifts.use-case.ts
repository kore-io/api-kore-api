import { Inject, Injectable } from '@nestjs/common';
import { SupportContext } from '@/shared/database/support-context';
import { WeddingAuthorization } from '@/modules/access/application/services/wedding-authorization.service';
import { WeddingActionForbiddenError } from '@/modules/access/domain/access.errors';
import {
  DECLARED_GIFT_READER,
  type DeclaredGiftCursor,
  type DeclaredGiftDetails,
  type DeclaredGiftReader,
  type DeclaredGiftRow,
  type DetailsAccess,
} from '@/modules/gifts/application/ports/declared-gift-reader.port';
import { DeclarationCursorInvalidError } from '@/modules/gifts/domain/gifts.errors';

export const DECLARED_GIFTS_PAGE_SIZE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const encodeCursor = ({ createdAt, id }: DeclaredGiftCursor) =>
  Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');

export function decodeCursor({ cursor }: { cursor: string }): DeclaredGiftCursor {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(at ?? '');
  if (Number.isNaN(createdAt.getTime()) || !UUID.test(id ?? ''))
    throw new DeclarationCursorInvalidError();
  return { createdAt, id };
}

export interface DeclaredGiftPage {
  data: (DeclaredGiftRow & { details: DeclaredGiftDetails | null })[];
  nextCursor: string | null;
  giftOptions: { giftId: string; title: string }[];
}

/**
 * GET …/declared-gifts (Presentes informados RN06 a RN08), para qualquer
 * vínculo, sem os desfeitos e sem total em R$. As pessoas donas veem o valor, a
 * mensagem e quem assinou, e os ocultos; a colaboradora, só o grupo, o presente
 * e a data, e o filtro Ocultos é 403. No Ver como o casal, o Admin vê como o
 * casal, e o suporte, como a colaboradora (decisão 379(c)).
 */
@Injectable()
export class ListDeclaredGifts {
  constructor(
    private readonly authorization: WeddingAuthorization,
    private readonly support: SupportContext,
    @Inject(DECLARED_GIFT_READER) private readonly reader: DeclaredGiftReader,
  ) {}

  async execute({
    userId,
    weddingId,
    hidden,
    giftId,
    cursor,
  }: {
    userId: string;
    weddingId: string;
    hidden: boolean;
    giftId: string | null;
    cursor: string | null;
  }): Promise<DeclaredGiftPage> {
    await this.authorization.require({ userId, weddingId, action: 'view' });
    const details = await this.detailsAccess({ userId, weddingId });
    if (hidden && details === 'none') throw new WeddingActionForbiddenError();
    const rows = await this.reader.list({
      weddingId,
      hidden,
      giftId,
      after: cursor === null ? null : decodeCursor({ cursor }),
      limit: DECLARED_GIFTS_PAGE_SIZE + 1,
      details,
    });
    const data = rows.slice(0, DECLARED_GIFTS_PAGE_SIZE);
    return {
      data,
      nextCursor: rows.length > data.length ? encodeCursor(data[data.length - 1]) : null,
      giftOptions: await this.reader.giftOptions({ weddingId, hidden }),
    };
  }

  private async detailsAccess({
    userId,
    weddingId,
  }: {
    userId: string;
    weddingId: string;
  }): Promise<DetailsAccess> {
    if (this.support.forWedding(weddingId))
      return (await this.reader.supportSessionIsAdmin()) ? 'support_admin' : 'none';
    return (await this.authorization.can({
      userId,
      weddingId,
      action: 'view_declared_gift_details',
    }))
      ? 'member'
      : 'none';
  }
}
