import { BadRequestException } from '@nestjs/common';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O cabeçalho Idempotency-Key, um UUID, como no pagamento (Presentes informados RN04). */
export function idempotencyKeyOf({ value }: { value: string | undefined }): string {
  if (!value || !UUID.test(value))
    throw new BadRequestException({
      statusCode: 400,
      error: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'Send an Idempotency-Key header with a UUID.',
    });
  return value.toLowerCase();
}
