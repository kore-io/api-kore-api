import type { Provider } from '@nestjs/common';
import type Redis from 'ioredis';
import { AppConfigService } from '@/shared/config/app-config.service';
import { BackofficePrismaService } from '@/shared/database/backoffice-prisma.service';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '@/modules/billing/application/ports/payment-gateway.port';
import { REDIS_CLIENT } from '@/shared/redis/redis.module';
import { AsaasPaymentGateway } from './asaas-gateway/asaas-payment-gateway';
import { RedisChargeLock } from './asaas-gateway/charge-lock';
import { LocalGatewayStore } from './local-gateway/local-gateway.store';
import { LocalPaymentGateway } from './local-gateway/local-payment-gateway';

/**
 * A porta do gateway pela PAYMENT_GATEWAY_PROVIDER (Publicar e pagar RN14): o
 * `local`, com o estado no Postgres, ou o `asaas`, só em homolog e com a chave
 * do sandbox (decisão 511(6)). A API e o worker montam o mesmo adaptador.
 */
export const PAYMENT_GATEWAY_PROVIDERS: Provider[] = [
  {
    provide: LocalGatewayStore,
    inject: [BackofficePrismaService],
    useFactory: (db: BackofficePrismaService) => new LocalGatewayStore(db),
  },
  {
    provide: PAYMENT_GATEWAY,
    inject: [AppConfigService, LocalGatewayStore, REDIS_CLIENT],
    useFactory: (
      config: AppConfigService,
      store: LocalGatewayStore,
      redis: Redis,
    ): PaymentGateway => {
      const appEnv = config.get({ key: 'APP_ENV' });
      const webhookSecret = config.get({ key: 'PAYMENT_WEBHOOK_SECRET' });
      if (config.get({ key: 'PAYMENT_GATEWAY_PROVIDER' }) === 'local')
        return new LocalPaymentGateway(store, { appEnv, webhookSecret });
      return new AsaasPaymentGateway({
        appEnv,
        webhookSecret,
        // O env.schema exige a chave com o provedor asaas.
        apiKey: config.get({ key: 'ASAAS_API_KEY' }) ?? '',
        chargeLock: new RedisChargeLock(redis, { appEnv }),
      });
    },
  },
];
