import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';

const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;

/**
 * O texto de busca que vai ao banco não leva caractere de controle: o Postgres
 * recusa o byte nulo (22021) e a rota responderia 500. Vira 400 `MATCHES`, e o
 * padrão sai no OpenAPI. É para parâmetro opcional ou não: a obrigatoriedade
 * continua a do campo.
 */
export const NoControlCharacters = () =>
  applyDecorators(
    Matches(NO_CONTROL_CHARACTERS),
    ApiProperty({ pattern: NO_CONTROL_CHARACTERS.source, required: undefined }),
  );
