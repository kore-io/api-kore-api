import type { FactoryProvider } from '@nestjs/common';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { PAYMENT_GATEWAY_PROVIDERS } from './payment-gateway.providers';

describe('PAYMENT_GATEWAY_PROVIDERS (Publicar e pagar RN14 e RN16)', () => {
  const { useFactory } = PAYMENT_GATEWAY_PROVIDERS.find(
    (provider) => (provider as FactoryProvider).provide === PAYMENT_GATEWAY,
  ) as FactoryProvider<PaymentGateway>;
  const build = (env: Record<string, string | undefined>) =>
    useFactory({ get: ({ key }: { key: string }) => env[key] }, {}, {}) as PaymentGateway;

  it('RN14 - monta o adaptador da variável', () => {
    const PAYMENT_WEBHOOK_SECRET = 'segredo';
    expect(
      build({ APP_ENV: 'test', PAYMENT_GATEWAY_PROVIDER: 'local', PAYMENT_WEBHOOK_SECRET }).name,
    ).toBe('local');
    expect(
      build({
        APP_ENV: 'homolog',
        PAYMENT_GATEWAY_PROVIDER: 'asaas',
        ASAAS_API_KEY: '$aact_hmlg_chave-de-teste',
        PAYMENT_WEBHOOK_SECRET,
      }).name,
    ).toBe('asaas');
  });

  it('511(6) - a segunda barreira: production e a chave ausente não montam nada', () => {
    const asaas = { PAYMENT_GATEWAY_PROVIDER: 'asaas', PAYMENT_WEBHOOK_SECRET: 'segredo' };
    expect(() => build({ ...asaas, APP_ENV: 'production', ASAAS_API_KEY: '$aact_hmlg_x' })).toThrow(
      /511\(6\)/,
    );
    expect(() => build({ ...asaas, APP_ENV: 'homolog' })).toThrow(/511\(6\)/);
  });
});
