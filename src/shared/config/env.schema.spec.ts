import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { simulatorEnabled, validateEnv } from './env.schema';
import {
  PUBLIC_EXAMPLE_SECRET_HASHES,
  SECRET_ENV_KEYS,
  SECRET_URL_ENV_KEYS,
  sha256Hex,
  urlPassword,
} from './public-example-secrets';

const validConfig = {
  APP_ENV: 'local',
  DATABASE_URL: 'postgresql://kore_api:kore_api@localhost:5433/kore',
  DATABASE_BACKOFFICE_URL: 'postgresql://kore_backoffice_login:x@localhost:5433/kore',
  REDIS_URL: 'redis://localhost:6380',
  ALLOWED_ORIGINS: 'http://localhost:5173, https://app.kore.com.br',
  EMAIL_PROVIDER: 'smtp',
  EMAIL_FROM: 'Kore <nao-responda@kore.local>',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  KMS_PROVIDER: 'local',
  IP_HASH_KEY: 'y23SHU7SsFQYQZEEX9Pdr9F/FoCILgoWhQHBAAS44gc=',
  PRODUCT_EVENT_KEY: 'XzCeByXDR3XJNoRpPJNl4XyRC7WMhdK1MF7T2llEXOk=',
  LOGIN_CODE_KEY: 'AMUIAxq32RpneQW5IM0YNjUxG4zz+Z+GxGdUeEj0Rmc=',
  GOOGLE_PROVIDER: 'dev',
  OAUTH_STATE_KEY: 'nKTxWhY4lzQ+sR037TnEfHcScVZXA1kcFbG/ODTNFik=',
  APP_URL: 'http://localhost:5173',
  SITE_URL: 'http://localhost:5174',
  KMS_LOCAL_MASTER_KEY: '258+JWcuRfDrsS0xeKuTKgRV7p+kFlSMaIu3PErymmo=',
  PARTY_COOKIE_KEY: 'Qk7j0cX6vJ2m3nL9pR5tW8yZ1aB4dE7gH0kM3nP6qS8=',
  PREVIEW_COOKIE_KEY: 'gGXUHiAkgObPVjMgOTTQoB8bQ2x3bAQZFsTsRZ2mT0E=',
  STORAGE_ENDPOINT: 'http://localhost:9000',
  STORAGE_ACCESS_KEY_ID: 'kore',
  STORAGE_SECRET_ACCESS_KEY: 'kore-minio-local',
  STORAGE_PRIVATE_BUCKET: 'kore-private',
  STORAGE_PUBLIC_BUCKET: 'kore-public',
  STORAGE_PUBLIC_URL: 'http://localhost:9000/kore-public',
  PAYMENT_GATEWAY_PROVIDER: 'local',
  PAYMENT_WEBHOOK_SECRET: 'local-webhook-secret-only-for-dev-and-tests-0001',
  TAX_ID_HASH_KEY_ENCRYPTED:
    'CltkHGWe/+yKMJl8JI1nIOa/jb2HMmHMZ8EJeYchSE+Mcv+nN82KPDW+1CyvIFV9twm0oj0U2+ij7fwI',
};

describe('validateEnv', () => {
  it('dada a configuração mínima, quando valida, então aplica os padrões', () => {
    expect(validateEnv({ config: validConfig })).toEqual({
      ...validConfig,
      ALLOWED_ORIGINS: ['http://localhost:5173', 'https://app.kore.com.br'],
      RATE_LIMIT_GENERAL_PER_MINUTE: 100,
      RATE_LIMIT_AUTH_PER_MINUTE: 10,
      TRUST_PROXY_HOPS: 0,
      PORT: 3000,
      SMTP_PORT: 1025,
      EMAIL_REPLY_TO: 'suporte@kore.com.br',
      OTEL_EXPORTER: 'none',
      LOG_LEVEL: 'info',
      TERMS_VERSION: '2026-09',
      EVENT_STAFF_TERMS_VERSION: '2026-12',
      STORAGE_REGION: 'auto',
      STORAGE_FORCE_PATH_STYLE: false,
      SIMULATOR_ENABLED: true,
      PLANNER_SIGNUP_ENABLED: false,
      PAYOUTS_ENABLED: false,
      REFERRAL_LINK_URL: 'https://kore.com.br/i',
    });
  });

  it('dado um APP_ENV fora da lista, quando valida, então recusa subir', () => {
    expect(() => validateEnv({ config: { ...validConfig, APP_ENV: 'staging' } })).toThrow(
      /APP_ENV/,
    );
  });

  it('dada uma variável obrigatória ausente, quando valida, então diz qual falta', () => {
    expect(() => validateEnv({ config: { APP_ENV: 'local' } })).toThrow(/DATABASE_URL/);
  });

  it('dada uma URL de banco inválida, quando valida, então recusa sem mostrar o valor', () => {
    const run = () =>
      validateEnv({ config: { ...validConfig, DATABASE_URL: 'mysql://segredo@host/db' } });
    expect(run).toThrow(/DATABASE_URL/);
    expect(run).not.toThrow(/segredo/);
  });

  it('dada uma porta não numérica, quando valida, então recusa', () => {
    expect(() => validateEnv({ config: { ...validConfig, PORT: 'abc' } })).toThrow(/PORT/);
  });

  it('dada a chave KMS local fora de local ou test, quando valida, então recusa subir (decisão 97)', () => {
    expect(() => validateEnv({ config: { ...validConfig, APP_ENV: 'homolog' } })).toThrow(
      /KMS_PROVIDER: a chave local só é aceita com APP_ENV local ou test/,
    );
    expect(() => validateEnv({ config: { ...validConfig, APP_ENV: 'production' } })).toThrow(
      /KMS_PROVIDER/,
    );
  });

  it('dado QUEUE_PREFIX, quando valida, então só aceita em test e no formato kore:test:<id>', () => {
    const local = { ...validConfig, APP_ENV: 'local', QUEUE_PREFIX: 'kore:test:abc123' };
    expect(() => validateEnv({ config: local })).toThrow(
      /QUEUE_PREFIX: só é aceito com APP_ENV test/,
    );
    expect(() =>
      validateEnv({ config: { ...validConfig, APP_ENV: 'test', QUEUE_PREFIX: 'kore:local' } }),
    ).toThrow(/QUEUE_PREFIX/);
    expect(
      validateEnv({ config: { ...validConfig, APP_ENV: 'test', QUEUE_PREFIX: 'kore:test:abc123' } })
        .QUEUE_PREFIX,
    ).toBe('kore:test:abc123');
  });

  it('dada a chave KMS local com tamanho errado, quando valida, então recusa', () => {
    expect(() => validateEnv({ config: { ...validConfig, KMS_LOCAL_MASTER_KEY: 'YWJj' } })).toThrow(
      /KMS_LOCAL_MASTER_KEY/,
    );
  });

  it('dado KMS_PROVIDER local sem a chave, quando valida, então diz que ela falta', () => {
    expect(() =>
      validateEnv({ config: { ...validConfig, KMS_LOCAL_MASTER_KEY: undefined } }),
    ).toThrow(/KMS_LOCAL_MASTER_KEY: obrigatória/);
  });

  describe('EMAIL_PROVIDER (ADR-35)', () => {
    const sesConfig = {
      ...validConfig,
      EMAIL_PROVIDER: 'ses',
      SMTP_HOST: undefined,
      SMTP_PORT: undefined,
      SES_REGION: 'sa-east-1',
      SES_CONFIGURATION_SET: 'kore-teste',
      SES_FEEDBACK_QUEUE_URL: 'https://sqs.sa-east-1.amazonaws.com/111122223333/kore-teste',
      AWS_ACCESS_KEY_ID: 'AKIAEXEMPLO',
      AWS_SECRET_ACCESS_KEY: 'segredo-de-teste',
    };

    it('com ses, dispensa o SMTP, e a resposta vai ao suporte', () => {
      expect(validateEnv({ config: sesConfig })).toMatchObject({
        EMAIL_PROVIDER: 'ses',
        EMAIL_REPLY_TO: 'suporte@kore.com.br',
      });
    });

    it.each(['homolog', 'production'])('com APP_ENV %s, recusa o SMTP e aceita o SES', (appEnv) => {
      expect(() => validateEnv({ config: { ...validConfig, APP_ENV: appEnv } })).toThrow(
        /EMAIL_PROVIDER: o SMTP só é aceito/,
      );
      expect(() => validateEnv({ config: { ...sesConfig, APP_ENV: appEnv } })).toThrow(
        expect.objectContaining({
          message: expect.not.stringMatching(/EMAIL_|SMTP_|SES_|AWS_/) as string,
        }),
      );
    });

    it('recusa uma fila fora do SQS', () => {
      const config = { ...sesConfig, SES_FEEDBACK_QUEUE_URL: 'https://fila.example/1/kore' };
      expect(() => validateEnv({ config })).toThrow(/SES_FEEDBACK_QUEUE_URL: precisa ser a URL/);
    });

    it.each([
      'SES_REGION',
      'SES_CONFIGURATION_SET',
      'SES_FEEDBACK_QUEUE_URL',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
    ])('com ses e sem %s, recusa e diz qual falta', (key) => {
      expect(() => validateEnv({ config: { ...sesConfig, [key]: undefined } })).toThrow(
        `${key}: obrigatória com EMAIL_PROVIDER=ses`,
      );
    });

    it.each(['SMTP_HOST', 'SMTP_PORT'])('com smtp e sem %s, recusa', (key) => {
      expect(() => validateEnv({ config: { ...validConfig, [key]: undefined } })).toThrow(
        `${key}: obrigatória com EMAIL_PROVIDER=smtp`,
      );
    });
  });

  describe('KMS_PROVIDER=aws (ADR-32)', () => {
    const awsConfig = {
      ...validConfig,
      KMS_PROVIDER: 'aws',
      KMS_LOCAL_MASTER_KEY: undefined,
      KMS_KEY_ARN: 'arn:aws:kms:sa-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab',
      AWS_ACCESS_KEY_ID: 'AKIAEXEMPLO',
      AWS_SECRET_ACCESS_KEY: 'segredo-de-teste',
      // O tamanho de uma chave cifrada pelo AWS KMS; a da chave local tem 60 bytes.
      TAX_ID_HASH_KEY_ENCRYPTED: randomBytes(184).toString('base64'),
    };

    it('com tudo preenchido, valida', () => {
      expect(validateEnv({ config: awsConfig }).KMS_PROVIDER).toBe('aws');
    });

    it.each(['homolog', 'production'])('com APP_ENV %s, o KMS não é recusado', (appEnv) => {
      expect(() => validateEnv({ config: { ...awsConfig, APP_ENV: appEnv } })).toThrow(
        expect.objectContaining({ message: expect.not.stringContaining('KMS_') as string }),
      );
    });

    it.each(['KMS_KEY_ARN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'])(
      'sem %s, recusa e diz qual falta',
      (key) => {
        expect(() => validateEnv({ config: { ...awsConfig, [key]: undefined } })).toThrow(
          `${key}: obrigatória com KMS_PROVIDER=aws`,
        );
      },
    );

    it.each([
      'alias/kore',
      '1234abcd-12ab-34cd-56ef-1234567890ab',
      'arn:aws:kms:sa-east-1:111122223333:alias/kore',
    ])('recusa %s no lugar do ARN da chave', (arn) => {
      expect(() => validateEnv({ config: { ...awsConfig, KMS_KEY_ARN: arn } })).toThrow(
        /KMS_KEY_ARN: precisa ser o ARN completo/,
      );
    });

    it('recusa a chave local junto: ela não é reserva do KMS', () => {
      const config = { ...awsConfig, KMS_LOCAL_MASTER_KEY: validConfig.KMS_LOCAL_MASTER_KEY };
      expect(() => validateEnv({ config })).toThrow(/KMS_LOCAL_MASTER_KEY: não pode existir/);
    });

    it('recusa a chave do HMAC cifrada pela chave local', () => {
      const config = {
        ...awsConfig,
        TAX_ID_HASH_KEY_ENCRYPTED: validConfig.TAX_ID_HASH_KEY_ENCRYPTED,
      };
      expect(() => validateEnv({ config })).toThrow(
        /TAX_ID_HASH_KEY_ENCRYPTED: não foi cifrada pelo AWS KMS/,
      );
    });
  });

  it('dada uma origem com caminho, quando valida, então recusa', () => {
    expect(() =>
      validateEnv({ config: { ...validConfig, ALLOWED_ORIGINS: 'https://app.kore.com.br/app' } }),
    ).toThrow(/ALLOWED_ORIGINS/);
  });

  it('dada a lista de origens vazia, quando valida, então recusa subir', () => {
    expect(() => validateEnv({ config: { ...validConfig, ALLOWED_ORIGINS: ' , ' } })).toThrow(
      /ALLOWED_ORIGINS: informe pelo menos uma origem/,
    );
  });

  it('dado o Google de desenvolvimento fora de local ou test, quando valida, então recusa subir (decisão 147)', () => {
    expect(() =>
      validateEnv({ config: { ...validConfig, APP_ENV: 'production', KMS_PROVIDER: 'local' } }),
    ).toThrow(/GOOGLE_PROVIDER: o Google de desenvolvimento/);
  });

  it('dado o Google real sem o cliente, quando valida, então diz o que falta', () => {
    expect(() => validateEnv({ config: { ...validConfig, GOOGLE_PROVIDER: 'google' } })).toThrow(
      /GOOGLE_CLIENT_ID: obrigatória com GOOGLE_PROVIDER=google/,
    );
  });

  it('dado o path-style do MinIO ligado, quando valida, então vira booleano', () => {
    expect(
      validateEnv({ config: { ...validConfig, STORAGE_FORCE_PATH_STYLE: 'true' } })
        .STORAGE_FORCE_PATH_STYLE,
    ).toBe(true);
  });

  it('dada a origem do site na lista do app, quando valida, então recusa subir (Site público RN07)', () => {
    expect(() =>
      validateEnv({
        config: { ...validConfig, ALLOWED_ORIGINS: 'http://localhost:5173, http://localhost:5174' },
      }),
    ).toThrow(/ALLOWED_ORIGINS: não pode ter a origem do SITE_URL/);
  });

  it('Simule RN01 - sem a variável, o simulador fica ligado em local e test e desligado nos outros', () => {
    expect(validateEnv({ config: validConfig }).SIMULATOR_ENABLED).toBe(true);
    expect(
      validateEnv({ config: { ...validConfig, SIMULATOR_ENABLED: 'false' } }).SIMULATOR_ENABLED,
    ).toBe(false);
    // Fora de local e test o ambiente inteiro não valida aqui (a chave KMS local); o padrão sim.
    expect(simulatorEnabled({ appEnv: 'test', value: undefined })).toBe(true);
    expect(simulatorEnabled({ appEnv: 'homolog', value: undefined })).toBe(false);
    expect(simulatorEnabled({ appEnv: 'production', value: undefined })).toBe(false);
    expect(simulatorEnabled({ appEnv: 'homolog', value: 'true' })).toBe(true);
  });

  it('Publicar e pagar RN17 - a chave da Cortesia saiu: a variável sobrando é ignorada', () => {
    const env = validateEnv({
      config: { ...validConfig, COURTESY_PUBLICATION_ENABLED: 'true' },
    }) as Record<string, unknown>;
    expect(env.COURTESY_PUBLICATION_ENABLED).toBeUndefined();
  });

  it.each([
    ['local', true],
    ['test', true],
    ['homolog', false],
    ['production', false],
  ])(
    'Cadastro e perfil RN02 - com APP_ENV %s e PLANNER_SIGNUP_ENABLED=true, aceita: %s',
    (appEnv, accepted) => {
      const config = { ...validConfig, APP_ENV: appEnv, PLANNER_SIGNUP_ENABLED: 'true' };
      if (accepted) expect(validateEnv({ config }).PLANNER_SIGNUP_ENABLED).toBe(true);
      else
        expect(() => validateEnv({ config })).toThrow(
          /PLANNER_SIGNUP_ENABLED: o cadastro de cerimonialista só pode ser ligado/,
        );
    },
  );

  it('Repasse RN01 - sem valor, os repasses vêm desligados; ligados, só em local e test', () => {
    expect(validateEnv({ config: validConfig }).PAYOUTS_ENABLED).toBe(false);
    expect(
      validateEnv({ config: { ...validConfig, APP_ENV: 'test', PAYOUTS_ENABLED: 'true' } })
        .PAYOUTS_ENABLED,
    ).toBe(true);
    for (const APP_ENV of ['homolog', 'production'])
      expect(() =>
        validateEnv({ config: { ...validConfig, APP_ENV, PAYOUTS_ENABLED: 'true' } }),
      ).toThrow(/PAYOUTS_ENABLED: os repasses só podem ser ligados com APP_ENV local ou test/);
  });

  it('Cadastro e perfil RN02 - sem valor, o cadastro de cerimonialista vem desligado', () => {
    expect(validateEnv({ config: validConfig }).PLANNER_SIGNUP_ENABLED).toBe(false);
  });

  it('E-mail e push RN07 - as chaves VAPID são opcionais em local e test e obrigatórias em homolog e production', () => {
    expect(() => validateEnv({ config: validConfig })).not.toThrow();
    expect(() => validateEnv({ config: { ...validConfig, APP_ENV: 'homolog' } })).toThrow(
      /VAPID_PUBLIC_KEY: obrigatória/,
    );
    expect(() =>
      validateEnv({ config: { ...validConfig, VAPID_SUBJECT: 'kore@kore.com.br' } }),
    ).toThrow(/VAPID_SUBJECT/);
  });

  it.each(['homolog', 'production'])(
    'Publicar e pagar RN16 - dado APP_ENV %s e PAYMENT_GATEWAY_PROVIDER local, a validação falha e a API não sobe',
    (appEnv) => {
      expect(() => validateEnv({ config: { ...validConfig, APP_ENV: appEnv } })).toThrow(
        /PAYMENT_GATEWAY_PROVIDER: o gateway local só é aceito com APP_ENV local ou test/,
      );
    },
  );

  it('Publicar e pagar RN14 - o gateway, o segredo do webhook e a chave do HMAC são obrigatórios', () => {
    for (const key of [
      'PAYMENT_GATEWAY_PROVIDER',
      'PAYMENT_WEBHOOK_SECRET',
      'TAX_ID_HASH_KEY_ENCRYPTED',
    ] as const) {
      const config: Record<string, unknown> = { ...validConfig };
      delete config[key];
      expect(() => validateEnv({ config })).toThrow(new RegExp(key));
    }
    expect(() =>
      validateEnv({ config: { ...validConfig, PAYMENT_WEBHOOK_SECRET: 'curto' } }),
    ).toThrow(/PAYMENT_WEBHOOK_SECRET/);
    expect(() =>
      validateEnv({ config: { ...validConfig, PAYMENT_GATEWAY_PROVIDER: 'asaas' } }),
    ).toThrow(/PAYMENT_GATEWAY_PROVIDER/);
  });

  describe('O Asaas (decisão 511(6))', () => {
    const asaas = {
      ...validConfig,
      APP_ENV: 'homolog',
      PAYMENT_GATEWAY_PROVIDER: 'asaas',
      ASAAS_API_KEY: '$aact_hmlg_chave-de-teste',
      PAYMENT_WEBHOOK_SECRET: 'segredo-proprio-do-webhook-com-32-ou-mais',
    };
    const errorOf = (overrides: Record<string, unknown>) => {
      try {
        validateEnv({ config: { ...asaas, ...overrides } });
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };
    const GATEWAY = /PAYMENT_GATEWAY_PROVIDER|ASAAS_API_KEY|PAYMENT_WEBHOOK_SECRET/;

    it('em homolog, com a chave do sandbox, o gateway não é recusado', () => {
      expect(errorOf({})).not.toMatch(GATEWAY);
    });

    it.each(['local', 'test', 'production'])('com APP_ENV %s, recusa o provedor', (appEnv) => {
      expect(errorOf({ APP_ENV: appEnv })).toContain(
        'PAYMENT_GATEWAY_PROVIDER: o Asaas só é aceito com APP_ENV homolog',
      );
    });

    it('recusa a chave de produção e a ausente, sem mostrar o valor', () => {
      const message = errorOf({ ASAAS_API_KEY: '$aact_prod_chave-real' });
      expect(message).toContain('ASAAS_API_KEY: só a chave do sandbox é aceita');
      expect(message).not.toContain('chave-real');
      expect(errorOf({ ASAAS_API_KEY: undefined })).toContain('ASAAS_API_KEY: obrigatória');
    });

    it('recusa o segredo do webhook que o Asaas não aceita, ou igual à chave', () => {
      for (const secret of ['x'.repeat(256), 'com espaço no meio do segredo do webhook'])
        expect(errorOf({ PAYMENT_WEBHOOK_SECRET: secret })).toContain(
          'PAYMENT_WEBHOOK_SECRET: com o Asaas',
        );
      const same = asaas.ASAAS_API_KEY.padEnd(40, '0');
      expect(errorOf({ PAYMENT_WEBHOOK_SECRET: same, ASAAS_API_KEY: same })).toContain(
        'PAYMENT_WEBHOOK_SECRET: não pode ser a chave da API',
      );
    });
  });

  it('Backoffice - acesso RN01 (B9-2) - GOOGLE_STAFF_DOMAIN é opcional em local e test e obrigatória em homolog e production', () => {
    expect(() => validateEnv({ config: validConfig })).not.toThrow();
    expect(() => validateEnv({ config: { ...validConfig, APP_ENV: 'homolog' } })).toThrow(
      /GOOGLE_STAFF_DOMAIN: obrigatória/,
    );
    expect(() =>
      validateEnv({ config: { ...validConfig, GOOGLE_STAFF_DOMAIN: 'Kore com br' } }),
    ).toThrow(/GOOGLE_STAFF_DOMAIN/);
  });

  describe('decisão 265(4) - os segredos do .env.example e do .env.test são públicos', () => {
    const envFile = (name: string) =>
      parseEnv(readFileSync(resolve(__dirname, '../../..', name), 'utf8'));
    const exampleFiles = ['.env.example', '.env.test'].map(envFile);
    const publicValue = (key: string) =>
      exampleFiles.map((file) => file[key]).find((value) => value !== undefined);
    const fresh = () => randomBytes(32).toString('base64');
    const errorOf = (config: Record<string, unknown>): string => {
      try {
        validateEnv({ config });
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };
    /** Os segredos de homolog todos próprios; o resto da validação de homolog segue valendo. */
    const ownSecrets = {
      ...validConfig,
      APP_ENV: 'homolog',
      DATABASE_URL: `postgresql://kore_api:${encodeURIComponent(fresh())}@db:5432/kore`,
      DATABASE_BACKOFFICE_URL: `postgresql://kore_routines:${encodeURIComponent(fresh())}@db:5432/kore`,
      IP_HASH_KEY: fresh(),
      PRODUCT_EVENT_KEY: fresh(),
      LOGIN_CODE_KEY: fresh(),
      OAUTH_STATE_KEY: fresh(),
      PARTY_COOKIE_KEY: fresh(),
      PREVIEW_COOKIE_KEY: fresh(),
      STORAGE_SECRET_ACCESS_KEY: fresh(),
      PAYMENT_WEBHOOK_SECRET: fresh(),
      TAX_ID_HASH_KEY_ENCRYPTED: fresh(),
      KMS_LOCAL_MASTER_KEY: fresh(),
      VAPID_PRIVATE_KEY: fresh(),
    };

    it('a lista de hashes é a dos dois arquivos: mudou um segredo de exemplo, atualize a lista', () => {
      const hashes = new Set<string>();
      for (const file of exampleFiles) {
        for (const key of SECRET_ENV_KEYS) if (file[key]) hashes.add(sha256Hex(file[key]));
        for (const key of SECRET_URL_ENV_KEYS) {
          const password = file[key] ? urlPassword(file[key]) : '';
          if (password) hashes.add(sha256Hex(password));
        }
      }
      expect([...PUBLIC_EXAMPLE_SECRET_HASHES].sort()).toEqual([...hashes].sort());
    });

    it.each(['homolog', 'production'])(
      'dado APP_ENV %s com um segredo igual ao do .env.example ou do .env.test, a API não sobe e o erro não mostra o valor',
      (appEnv) => {
        for (const key of SECRET_ENV_KEYS) {
          const value = publicValue(key);
          if (value === undefined) continue;
          const message = errorOf({ ...ownSecrets, APP_ENV: appEnv, [key]: value });
          expect(message).toContain(`${key}: é um valor público do .env.example ou do .env.test`);
          expect(message).not.toContain(value);
        }
        for (const key of SECRET_URL_ENV_KEYS) {
          const value = publicValue(key);
          if (value === undefined || !urlPassword(value)) continue;
          const message = errorOf({ ...ownSecrets, APP_ENV: appEnv, [key]: value });
          expect(message).toContain(`${key}: a senha é um valor público`);
          expect(message).not.toContain(urlPassword(value));
        }
      },
    );

    it('com os segredos próprios em homolog, nenhum é recusado como público', () => {
      expect(errorOf(ownSecrets)).not.toContain('valor público');
    });

    it.each(['local', 'test'])(
      'dado APP_ENV %s, os valores de exemplo seguem valendo',
      (appEnv) => {
        const file = appEnv === 'local' ? exampleFiles[0] : exampleFiles[1];
        const config = { ...validConfig, APP_ENV: appEnv };
        for (const key of [...SECRET_ENV_KEYS, ...SECRET_URL_ENV_KEYS])
          if (file[key] !== undefined) Object.assign(config, { [key]: file[key] });
        expect(() => validateEnv({ config })).not.toThrow();
      },
    );
  });
});
