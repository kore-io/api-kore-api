import { ValidateBy, type ValidationOptions } from 'class-validator';

/** Os dois filtros não vêm juntos: o campo marcado é recusado (`400 NOT_WITH`). */
export const NotWith = (other: string, options?: ValidationOptions) =>
  ValidateBy(
    {
      name: 'notWith',
      constraints: [other],
      validator: {
        validate: (value, args) =>
          value === undefined || (args?.object as Record<string, unknown>)[other] === undefined,
        defaultMessage: () => `$property não combina com ${other}`,
      },
    },
    options,
  );
