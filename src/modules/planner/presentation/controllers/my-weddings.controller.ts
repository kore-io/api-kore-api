import { Controller, Get, Header, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { WeddingNotFoundError } from '@/modules/access/domain/access.errors';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ProfileNotOwnedErrorBody,
  WeddingNotFoundErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { toHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import { SnapshotRead } from '@/modules/access/presentation/http/decorators/snapshot-read.decorator';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { GetMyWedding, ListMyWeddings } from '@/modules/planner/application/my-weddings.use-cases';
import {
  MyWeddingDetailResponse,
  MyWeddingsQuery,
  MyWeddingsResponse,
} from '@/modules/planner/presentation/dto/my-weddings.dto';

/**
 * Meus casamentos da cerimonialista (Meus casamentos e alertas). O parâmetro
 * é `id`, não `weddingId`: a leitura roda sem `app.wedding_id` (revisão C2-2)
 * e não conta como atividade do casamento (revisão C2-8).
 */
@ApiTags('planner')
@Controller('me/weddings')
export class MyWeddingsController {
  constructor(
    private readonly listWeddings: ListMyWeddings,
    private readonly getWedding: GetMyWedding,
  ) {}

  @Get()
  @SnapshotRead()
  @ApiErrorResponses(...commonErrors({ session: true, validated: true }), ProfileNotOwnedErrorBody)
  async list(
    @CurrentSession() session: AuthenticatedSession,
    @Query() query: MyWeddingsQuery,
  ): Promise<MyWeddingsResponse> {
    try {
      return MyWeddingsResponse.from({
        view: await this.listWeddings.execute({
          userId: session.userId,
          now: new Date(),
          ...(query.status ? { status: query.status } : {}),
        }),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiErrorResponses(
    ...commonErrors({ session: true }),
    ProfileNotOwnedErrorBody,
    WeddingNotFoundErrorBody,
  )
  async detail(
    @CurrentSession() session: AuthenticatedSession,
    @Param(
      'id',
      new ParseUUIDPipe({ exceptionFactory: () => toHttpError(new WeddingNotFoundError()) }),
    )
    weddingId: string,
  ): Promise<MyWeddingDetailResponse> {
    try {
      return MyWeddingDetailResponse.from({
        detail: await this.getWedding.execute({
          userId: session.userId,
          weddingId,
          now: new Date(),
        }),
      });
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
