import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import { NOT_IN_SUPPORT_SESSION_EXTENSION } from '@/shared/http/wedding-write-errors';

export const NOT_IN_SUPPORT_SESSION = 'notInSupportSession';

/**
 * O GET que grava ou leva dados para fora (o Exportar) fica fechado durante o
 * Ver como o casal (Backoffice - acesso RN08): 403 SUPPORT_READ_ONLY. A marca no
 * OpenAPI faz o documento dizer a recusa (decisão 386(d)).
 */
export const NotInSupportSession = () =>
  applyDecorators(
    SetMetadata(NOT_IN_SUPPORT_SESSION, true),
    ApiExtension(NOT_IN_SUPPORT_SESSION_EXTENSION, true),
  );
