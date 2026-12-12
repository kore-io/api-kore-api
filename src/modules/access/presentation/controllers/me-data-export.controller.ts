import { Body, Controller, Header, HttpCode, HttpStatus, Ip, Post, Res } from '@nestjs/common';
import { ApiOkResponse, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { DownloadDataExport } from '@/modules/access/application/account/download-data-export.use-case';
import { RequestDataExport } from '@/modules/access/application/account/request-data-export.use-case';
import type { AuthenticatedSession } from '@/modules/access/domain/sessions/authenticated-session';
import {
  ReauthRequiredErrorBody,
  RecentAccessChangeErrorBody,
} from '@/modules/access/presentation/dto/access-error.dto';
import { AccountDeletionScheduledErrorBody } from '@/modules/access/presentation/dto/account-deletion-error.dto';
import {
  DataExportDownloadBody,
  DataExportExpiredErrorBody,
  DataExportFileResponse,
  DataExportNotFoundErrorBody,
  DataExportRequestedResponse,
  TooManyDataExportsErrorBody,
} from '@/modules/access/presentation/dto/data-export.dto';
import { toHttpError } from '@/modules/access/presentation/errors/access-http-errors';
import { CurrentSession } from '@/modules/access/presentation/http/decorators/current-session.decorator';
import { FrozenDuringAccountDeletion } from '@/modules/access/presentation/http/decorators/frozen-during-account-deletion.decorator';
import { NotInSupportSession } from '@/modules/access/presentation/http/decorators/not-in-support-session.decorator';
import { OwnTransactions } from '@/modules/access/presentation/http/decorators/own-transactions.decorator';
import { ApiErrorResponses, commonErrors } from '@/shared/http/api-error-responses.decorator';
import { AuthRateLimit } from '@/shared/rate-limit/rate-limits';

/** Exportar os dados da própria conta (Conta RN20 e RN21): o link vai ao e-mail, e abre com login. */
@ApiTags('me')
@Controller('me/data-export')
export class MeDataExportController {
  constructor(
    private readonly requestExport: RequestDataExport,
    private readonly downloadExport: DownloadDataExport,
  ) {}

  /** Pede os dados: login recente; o link de 24 horas vai ao e-mail da conta, nada baixa na tela. */
  @Post()
  @FrozenDuringAccountDeletion()
  @NotInSupportSession()
  @HttpCode(HttpStatus.ACCEPTED)
  @OwnTransactions()
  @AuthRateLimit()
  @ApiResponse({ status: 202, type: DataExportRequestedResponse })
  @ApiErrorResponses(
    AccountDeletionScheduledErrorBody,
    ...commonErrors({ session: true, write: true }),
    ReauthRequiredErrorBody,
    RecentAccessChangeErrorBody,
    TooManyDataExportsErrorBody,
  )
  async request(
    @CurrentSession() session: AuthenticatedSession,
    @Ip() ip: string,
  ): Promise<DataExportRequestedResponse> {
    try {
      const requested = await this.requestExport.execute({ session, ip, now: new Date() });
      return { emailMasked: requested.emailMasked, expiresAt: requested.expiresAt.toISOString() };
    } catch (error) {
      throw toHttpError(error);
    }
  }

  /** Abre o link, com a sessão da mesma conta: o JSON sai na hora, sem cache. */
  @Post('download')
  @NotInSupportSession()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: DataExportFileResponse })
  @ApiErrorResponses(
    ...commonErrors({ validated: true, session: true, write: true }),
    DataExportNotFoundErrorBody,
    DataExportExpiredErrorBody,
  )
  async download(
    @CurrentSession() session: AuthenticatedSession,
    @Body() body: DataExportDownloadBody,
    @Ip() ip: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Record<string, unknown>> {
    try {
      const file = await this.downloadExport.execute({
        userId: session.userId,
        token: body.token,
        ip,
        now: new Date(),
      });
      response.setHeader('Content-Disposition', 'attachment; filename="meus-dados-kore.json"');
      return file;
    } catch (error) {
      throw toHttpError(error);
    }
  }
}
