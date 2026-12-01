import type { GiftIssue } from '@/modules/gifts/domain/gift';

/** A leitura do QR (Chave Pix do casal RN03). Nenhum erro leva a chave nem o código. */
export class PixQrFileTypeError extends Error {
  override name = 'PixQrFileTypeError';
}

export class PixQrMissingError extends Error {
  override name = 'PixQrMissingError';
}

/** A imagem não tem um QR que se leia (decisão 381(9)). */
export class PixQrUnreadableError extends Error {
  override name = 'PixQrUnreadableError';
}

/** QR de cobrança de um prestador, sem a chave. */
export class PixQrDynamicError extends Error {
  override name = 'PixQrDynamicError';
}

/** O que não é um Pix. */
export class PixQrInvalidError extends Error {
  override name = 'PixQrInvalidError';
}

/** Já há um pedido em andamento na chave do casal (Chave Pix do casal RN07). */
export class WeddingPixKeyPendingError extends Error {
  override name = 'WeddingPixKeyPendingError';
  constructor(
    readonly requestedAt: Date,
    /** Só na troca já confirmada: quando a chave nova vale. */
    readonly activeFrom: Date | null,
  ) {
    super();
  }
}

/** A trava de 48 h do casamento (RN05; decisões 381(7), 382(2) e 383(2)). */
export class WeddingPixKeyLockedError extends Error {
  override name = 'WeddingPixKeyLockedError';
  constructor(
    readonly availableAt: Date,
    readonly lockCause: 'access_email' | 'owners',
  ) {
    super();
  }
}

/** Mais de 5 pedidos por hora no casamento (RN07). */
export class WeddingPixKeyRateLimitedError extends Error {
  override name = 'WeddingPixKeyRateLimitedError';
}

/** Não há pedido (ou chave ativa) a que a ação se refira. */
export class WeddingPixKeyNotFoundError extends Error {
  override name = 'WeddingPixKeyNotFoundError';
}

/** O link de confirmação passou dos 30 minutos (RN07). */
export class WeddingPixKeyLinkExpiredError extends Error {
  override name = 'WeddingPixKeyLinkExpiredError';
}

/** Muitos links de cancelar que não valem, do mesmo IP (RN10). */
export class PixKeyCancelRateLimitedError extends Error {
  override name = 'PixKeyCancelRateLimitedError';
}

/** O presente não está na lista: de outro casamento, na lixeira ou apagado. */
export class GiftNotFoundError extends Error {
  override name = 'GiftNotFoundError';
}

/** A colaboradora não remove presente com informados (RN07). */
export class GiftHasDeclarationsError extends Error {
  override name = 'GiftHasDeclarationsError';
}

/** A lista chegou a 100, contando os encerrados (RN03). */
export class GiftLimitReachedError extends Error {
  override name = 'GiftLimitReachedError';
}

/** A foto não é uma imagem pronta deste casamento (RN02). */
export class GiftImageNotFoundError extends Error {
  override name = 'GiftImageNotFoundError';
}

/** Um campo que não vale para o tipo do presente (RN01). */
export class GiftFieldsInvalidError extends Error {
  override name = 'GiftFieldsInvalidError';
  constructor(readonly issues: readonly GiftIssue[]) {
    super('Invalid gift fields.');
  }
}

/** A seção Presentes não aparece no site: a lista não é servida (Presentes no site RN02). */
export class GiftSectionUnavailableError extends Error {
  override name = 'GiftSectionUnavailableError';
}

/** Sem chave Pix em vigor: não há código (Presentes no site RN07). */
export class PixKeyUnavailableError extends Error {
  override name = 'PixKeyUnavailableError';
}

/** A chave de idempotência já é de outro envio (Presentes informados RN04). */
export class DeclarationKeyReusedError extends Error {
  override name = 'DeclarationKeyReusedError';
}

/**
 * Avisos demais: 10 do grupo na última hora, contando os desfeitos (Presentes
 * informados RN04), ou 20 desfazer por minuto por IP e grupo (RN05).
 */
export class DeclarationLimitError extends Error {
  override name = 'DeclarationLimitError';
}

/** Já desfeito, de outro grupo ou de um presente fora da lista (Presentes informados RN05). */
export class DeclarationNotFoundError extends Error {
  override name = 'DeclarationNotFoundError';
}

/** Quem assina não é um convidado com nome deste grupo (Presentes informados RN03). */
export class DeclarationSignerInvalidError extends Error {
  override name = 'DeclarationSignerInvalidError';
}

/** O cursor da lista dos informados que não é dela. */
export class DeclarationCursorInvalidError extends Error {
  override name = 'DeclarationCursorInvalidError';
}

/** Sem aviso ativo para exportar (Presentes informados RN09). */
export class NoDeclaredGiftsToExportError extends Error {
  override name = 'NoDeclaredGiftsToExportError';
}
