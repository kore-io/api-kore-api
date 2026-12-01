import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/access/access.module';
import { PIX_QR_IMAGE_READER } from './application/ports/pix-qr-image-reader.port';
import { PIX_QR_RENDERER } from './application/ports/pix-qr-renderer.port';
import { PreviewPixQr } from './application/pix-key/preview-pix-qr.use-case';
import { PIX_KEY_EMAILS } from './application/ports/pix-key-emails.port';
import { PIX_KEY_NOTICE_SIGNAL } from './application/ports/pix-key-notice-outbox.port';
import { PixKeyNoticeSealer } from './application/pix-key/pix-key-notice-sealer.service';
import { BullmqPixKeyNoticeSignal } from './infrastructure/jobs/bullmq-pix-key-notice-signal';
import { PIX_KEY_NOTICES_QUEUE } from './infrastructure/jobs/pix-key-notices.queue';
import { producerQueue } from '@/shared/jobs/producer-queue';
import { PIX_KEY_STORE } from './application/ports/pix-key-store.port';
import { ConfirmPixKey } from './application/pix-key/confirm-pix-key.use-case';
import { GetPixKey } from './application/pix-key/get-pix-key.use-case';
import { PixKeyNotices } from './application/pix-key/pix-key-notices.service';
import { RequestPixKey } from './application/pix-key/request-pix-key.use-case';
import { TemplatePixKeyEmails } from './infrastructure/mail/template-pix-key-emails';
import { PrismaPixKeyStore } from './infrastructure/persistence/prisma-pix-key.store';
import { ReadPixQr } from './application/pix-key/read-pix-qr.use-case';
import { JsqrPixQrImageReader } from './infrastructure/providers/jsqr-pix-qr-image-reader';
import { QrcodePixQrRenderer } from './infrastructure/providers/qrcode-pix-qr-renderer';
import { PixKeyController } from './presentation/controllers/pix-key.controller';
import { PixKeyCancellationsController } from './presentation/controllers/pix-key-cancellations.controller';
import { CancelPixKey } from './application/pix-key/cancel-pix-key.use-case';
import { CancelPixKeyByLink } from './application/pix-key/cancel-pix-key-by-link.use-case';
import { PIX_KEY_LINK_CANCELLATION } from './application/ports/pix-key-link-cancellation.port';
import { PrismaPixKeyLinkCancellation } from './infrastructure/backoffice/prisma-pix-key-link-cancellation';
import { ipHasherProvider } from '@/modules/logs/infrastructure/providers/ip-hasher.provider';
import { ipFailureLimitProviders } from '@/shared/rate-limit/ip-failure-limit';
import { ADMIN_PIX_KEY_READER } from './application/ports/admin-pix-key.reader.port';
import { GetAdminPixKey } from './application/pix-key/get-admin-pix-key.use-case';
import { PrismaAdminPixKeyReader } from './infrastructure/backoffice/prisma-admin-pix-key.reader';
import { SiteModule } from '@/modules/site/site.module';
import { CreateGift } from './application/gift-list/create-gift.use-case';
import { GiftViews } from './application/gift-list/gift-views.service';
import { ListGifts } from './application/gift-list/list-gifts.use-case';
import { MoveGift } from './application/gift-list/move-gift.use-case';
import { SavedGifts } from './application/gift-list/save-gift.service';
import { SetGiftClosed } from './application/gift-list/set-gift-closed.use-case';
import { UpdateGift } from './application/gift-list/update-gift.use-case';
import { GIFT_STORE } from './application/ports/gift-store.port';
import { PrismaGiftStore } from './infrastructure/persistence/prisma-gift.store';
import { GiftsController } from './presentation/controllers/gifts.controller';
import { TrashSourcesModule } from '@/modules/guests/trash-sources.module';
import { GiftTrashSource } from './application/gift-list/gift-trash.source';
import { TrashGift } from './application/gift-list/trash-gift.use-case';
import { GetPublicGifts } from './application/public/get-public-gifts.use-case';
import { PublicGiftsController } from './presentation/controllers/public-gifts.controller';
import { PixCodeRateLimitGuard } from '@/shared/rate-limit/pix-code-rate-limit.guard';
import { PIX_CODE_VOLUME } from './application/ports/pix-code-volume.port';
import { SITE_PIX_CODE_READER } from './application/ports/site-pix-code.reader.port';
import { GetGiftPixCode } from './application/public/get-gift-pix-code.use-case';
import { PIX_CODE_FLOOD_QUEUE } from './infrastructure/jobs/pix-code-flood.queue';
import { PrismaSitePixCodeReader } from './infrastructure/persistence/prisma-site-pix-code.reader';
import { RedisPixCodeVolume } from './infrastructure/providers/redis-pix-code-volume';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { RsvpSessions } from '@/modules/rsvp/application/responses/rsvp-sessions.service';
import { GiftWithdrawRateLimit } from '@/shared/rate-limit/gift-withdraw-rate-limit';
import { DECLARATION_STORE } from './application/ports/declaration-store.port';
import { GIFT_CLOCK, systemGiftClock } from './application/ports/gift-clock.port';
import { DeclareGift } from './application/public/declare-gift.use-case';
import { WithdrawDeclaration } from './application/public/withdraw-declaration.use-case';
import { PublicGiftDeclarationsController } from './presentation/controllers/public-gift-declarations.controller';
import {
  DECLARED_GIFTS_FILE,
  DECLARED_GIFT_READER,
} from './application/ports/declared-gift-reader.port';
import { ExportDeclaredGifts } from './application/declarations/export-declared-gifts.use-case';
import { HideDeclaredGift } from './application/declarations/hide-declared-gift.use-case';
import { ListDeclaredGifts } from './application/declarations/list-declared-gifts.use-case';
import { DeclaredGiftsController } from './presentation/controllers/declared-gifts.controller';
import { PrismaDeclaredGiftReader } from './infrastructure/persistence/prisma-declared-gift.reader';
import { DeclaredGiftsXlsx } from './infrastructure/providers/declared-gifts-xlsx';
import { PrismaDeclarationStore } from './infrastructure/persistence/prisma-declaration.store';

/** Contexto Presentes (F7): a chave Pix do casal, a lista, o código Pix e os informados. */
@Module({
  imports: [
    AccessModule,
    SiteModule,
    NotificationsModule,
    TrashSourcesModule,
    producerQueue(PIX_KEY_NOTICES_QUEUE),
    producerQueue(PIX_CODE_FLOOD_QUEUE),
  ],
  controllers: [
    PixKeyController,
    PixKeyCancellationsController,
    GiftsController,
    PublicGiftsController,
    PublicGiftDeclarationsController,
    DeclaredGiftsController,
  ],
  providers: [
    { provide: PIX_QR_IMAGE_READER, useClass: JsqrPixQrImageReader },
    { provide: PIX_QR_RENDERER, useClass: QrcodePixQrRenderer },
    ReadPixQr,
    PreviewPixQr,
    { provide: PIX_KEY_STORE, useClass: PrismaPixKeyStore },
    { provide: PIX_KEY_EMAILS, useClass: TemplatePixKeyEmails },
    { provide: PIX_KEY_NOTICE_SIGNAL, useClass: BullmqPixKeyNoticeSignal },
    PixKeyNoticeSealer,
    PixKeyNotices,
    GetPixKey,
    RequestPixKey,
    ConfirmPixKey,
    CancelPixKey,
    CancelPixKeyByLink,
    { provide: PIX_KEY_LINK_CANCELLATION, useClass: PrismaPixKeyLinkCancellation },
    ipHasherProvider,
    ...ipFailureLimitProviders,
    { provide: ADMIN_PIX_KEY_READER, useClass: PrismaAdminPixKeyReader },
    GetAdminPixKey,
    { provide: GIFT_STORE, useClass: PrismaGiftStore },
    GiftViews,
    SavedGifts,
    ListGifts,
    CreateGift,
    UpdateGift,
    SetGiftClosed,
    MoveGift,
    TrashGift,
    // A Lixeira dos convidados recebe os presentes por esta fonte (RN07).
    GiftTrashSource,
    GetPublicGifts,
    GetGiftPixCode,
    { provide: SITE_PIX_CODE_READER, useClass: PrismaSitePixCodeReader },
    { provide: PIX_CODE_VOLUME, useClass: RedisPixCodeVolume },
    PixCodeRateLimitGuard,
    { provide: DECLARATION_STORE, useClass: PrismaDeclarationStore },
    // Quem grava pelo site é o mesmo do RSVP: o grupo do cookie, na transação dele.
    RsvpSessions,
    { provide: GIFT_CLOCK, useValue: systemGiftClock },
    DeclareGift,
    GiftWithdrawRateLimit,
    WithdrawDeclaration,
    { provide: DECLARED_GIFT_READER, useClass: PrismaDeclaredGiftReader },
    { provide: DECLARED_GIFTS_FILE, useClass: DeclaredGiftsXlsx },
    ListDeclaredGifts,
    HideDeclaredGift,
    ExportDeclaredGifts,
  ],
  // A aba Geral do Backoffice (Chave Pix do casal RN12).
  exports: [GetAdminPixKey],
})
export class GiftsModule {}
