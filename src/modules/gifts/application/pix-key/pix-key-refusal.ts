import {
  WeddingActionForbiddenError,
  WeddingBlockedError,
  WeddingDeletionScheduledError,
} from '@/modules/access/domain/access.errors';
import type { PixKeyRefusal } from '@/modules/gifts/application/ports/pix-key-store.port';
import {
  WeddingPixKeyLockedError,
  WeddingPixKeyNotFoundError,
} from '@/modules/gifts/domain/gifts.errors';

/** O que a função do banco recusou, sob o lock do casamento (RN05 e RN19). */
export function pixKeyRefusalError(refusal: PixKeyRefusal): Error {
  switch (refusal.result) {
    case 'not_owner':
      return new WeddingActionForbiddenError();
    case 'blocked':
      return new WeddingBlockedError();
    case 'deletion_scheduled':
      return new WeddingDeletionScheduledError();
    case 'not_found':
      return new WeddingPixKeyNotFoundError();
    case 'recent_access_change':
      return new WeddingPixKeyLockedError(refusal.availableAt, refusal.cause);
  }
}
