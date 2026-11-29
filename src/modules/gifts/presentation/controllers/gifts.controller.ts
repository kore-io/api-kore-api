import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ActionNotAllowedErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { SiteImageNotFoundErrorBody } from '@/modules/site/presentation/dto/site-error.dto';
import { CreateGift } from '@/modules/gifts/application/gift-list/create-gift.use-case';
import { ListGifts } from '@/modules/gifts/application/gift-list/list-gifts.use-case';
import { MoveGift } from '@/modules/gifts/application/gift-list/move-gift.use-case';
import { SetGiftClosed } from '@/modules/gifts/application/gift-list/set-gift-closed.use-case';
import { UpdateGift } from '@/modules/gifts/application/gift-list/update-gift.use-case';
import {
  CreateGiftBody,
  GiftListResponse,
  GiftResponse,
  MoveGiftBody,
  UpdateGiftBody,
} from '@/modules/gifts/presentation/dto/gift.dto';
import {
  GiftHasDeclarationsErrorBody,
  GiftLimitReachedErrorBody,
  GiftNotFoundErrorBody,
} from '@/modules/gifts/presentation/dto/gifts-error.dto';
import { GiftNotFoundError } from '@/modules/gifts/domain/gifts.errors';
import { toHttpError } from '@/modules/gifts/presentation/errors/gifts-http-errors';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { TrashGift } from '@/modules/gifts/application/gift-list/trash-gift.use-case';

const GiftId = () =>
  Param(
    'giftId',
    new ParseUUIDPipe({ exceptionFactory: () => toHttpError(new GiftNotFoundError()) as Error }),
  );

/** A lista de presentes (F7; Lista de presentes), do casal e da cerimonialista. */
@ApiTags('gifts')
@Controller('weddings/:weddingId/gifts')
export class GiftsController {
  constructor(
    private readonly listGifts: ListGifts,
    private readonly createGift: CreateGift,
    private readonly updateGift: UpdateGift,
    private readonly setGiftClosed: SetGiftClosed,
    private readonly moveGift: MoveGift,
    private readonly trashGift: TrashGift,
  ) {}

  /** Fora da lixeira, em ordem, com os encerrados; lista curta, sem cursor. */
  @Get()
  @ApiErrorResponses(...commonErrors({ session: true }), WeddingNotFoundErrorBody)
  async list(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
  ): Promise<GiftListResponse> {
    try {
      const list = await this.listGifts.execute({ userId: session.userId, weddingId });
      return GiftListResponse.from({ list });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Adicionar presente, no fim da lista (RN01 a RN05). */
  @Post()
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    SiteImageNotFoundErrorBody,
    GiftLimitReachedErrorBody,
  )
  async create(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @Body() body: CreateGiftBody,
  ): Promise<GiftResponse> {
    try {
      const gift = await this.createGift.execute({
        userId: session.userId,
        weddingId,
        gift: {
          kind: body.kind,
          title: body.title,
          description: body.description ?? null,
          imageId: body.imageId ?? null,
          amountCents: body.amountCents ?? null,
          suggestedAmountsCents: body.suggestedAmountsCents ?? null,
        },
        now: new Date(),
      });
      return GiftResponse.from({ gift });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Editar: só o que vem muda (RN01 e RN02). */
  @Patch(':giftId')
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    GiftNotFoundErrorBody,
    SiteImageNotFoundErrorBody,
  )
  async update(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GiftId() giftId: string,
    @Body() body: UpdateGiftBody,
  ): Promise<GiftResponse> {
    try {
      const gift = await this.updateGift.execute({
        userId: session.userId,
        weddingId,
        giftId,
        changes: { ...body },
        now: new Date(),
      });
      return GiftResponse.from({ gift });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Encerrar: sai do site e guarda os informados (RN06). */
  @Post(':giftId/close')
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    GiftNotFoundErrorBody,
  )
  close(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GiftId() giftId: string,
  ): Promise<GiftResponse> {
    return this.closed({ userId: session.userId, weddingId, giftId, closed: true });
  }

  /** Reabrir: volta à posição que tinha (RN05 e RN06). */
  @Post(':giftId/reopen')
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    GiftNotFoundErrorBody,
  )
  reopen(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GiftId() giftId: string,
  ): Promise<GiftResponse> {
    return this.closed({ userId: session.userId, weddingId, giftId, closed: false });
  }

  /** Remover: para a lixeira por 30 dias (RN07 e RN10). */
  @Delete(':giftId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrorResponses(
    ...commonErrors({ session: true, write: true }),
    ActionNotAllowedErrorBody,
    GiftHasDeclarationsErrorBody,
    WeddingNotFoundErrorBody,
    GiftNotFoundErrorBody,
  )
  async remove(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GiftId() giftId: string,
    @Ip() ip: string,
  ): Promise<void> {
    try {
      await this.trashGift.execute({
        userId: session.userId,
        weddingId,
        giftId,
        ip: ip ?? null,
        now: new Date(),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Subir e Descer (RN05); devolve a lista na ordem nova. */
  @Post(':giftId/move')
  @HttpCode(HttpStatus.OK)
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    ActionNotAllowedErrorBody,
    WeddingNotFoundErrorBody,
    GiftNotFoundErrorBody,
  )
  async move(
    @CurrentSession() session: AuthenticatedSession,
    @Param('weddingId') weddingId: string,
    @GiftId() giftId: string,
    @Body() body: MoveGiftBody,
  ): Promise<GiftListResponse> {
    try {
      const list = await this.moveGift.execute({
        userId: session.userId,
        weddingId,
        giftId,
        direction: body.direction,
        now: new Date(),
      });
      return GiftListResponse.from({ list });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  private async closed(input: {
    userId: string;
    weddingId: string;
    giftId: string;
    closed: boolean;
  }): Promise<GiftResponse> {
    try {
      const gift = await this.setGiftClosed.execute({ ...input, now: new Date() });
      return GiftResponse.from({ gift });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
