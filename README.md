# api-kore-api

API do Kore (NestJS, Prisma, PostgreSQL). Documentação no vault `docs-kore-hub`.

## Ambiente local

Requer Docker com Docker Compose.

```bash
docker compose up -d   # Postgres 5433, Redis 6380, MinIO 9000/9001, Mailpit 1025/8025
docker compose down    # para os serviços (os volumes kore-* ficam)
```

| Serviço  | Host                                           | Credenciais locais            |
| -------- | ---------------------------------------------- | ----------------------------- |
| Postgres | `localhost:5433`                               | `kore` / `kore`, banco `kore` |
| Redis    | `localhost:6380`                               | —                             |
| MinIO    | API `localhost:9000`, console `localhost:9001` | `kore` / `kore-minio-local`   |
| Mailpit  | SMTP `localhost:1025`, web `localhost:8025`    | —                             |

## Desenvolvimento

Node 24 (`.nvmrc`) e pnpm 10.

```bash
pnpm install
pnpm start:dev         # API em http://localhost:3000, Swagger em /docs, health em /health
pnpm start:worker:dev  # worker das filas e rotinas (BullMQ), processo separado da API
pnpm lint && pnpm typecheck
pnpm test              # unitários
pnpm test:e2e          # ponta a ponta, com banco real (precisa do docker compose no ar)
```

Os e2e usam o banco do `.env.test` no mesmo Postgres do compose (`kore_test`; na
branch de integração `conta`, `kore_test_conta`): o `globalSetup` cria o banco, aplica
as migrations e o usuário da API. Os scripts
de teste ligam `--experimental-vm-modules` porque o runtime do Prisma 7 carrega o
query compiler (wasm) por import dinâmico.

## Estrutura de pastas

Monolito modular em camadas (hexagonal: portas e adaptadores). Cada pasta de
`src/modules/` é um contexto de negócio; `src/shared/` tem o que é comum a todos.

```
src/
  main.ts, worker.ts         # pontos de entrada da API e do worker
  app/                       # módulos raiz (AppModule, WorkerModule)
  cli/                       # comandos fora da API: seed, openapi-export
  shared/
    kernel/                  # utilitários puros: ids, datas, concorrência
    database/, redis/, jobs/, email/, storage/, crypto/, http/, config/…
  modules/<modulo>/
    <modulo>.module.ts, <modulo>-worker.module.ts
    domain/                  # regras puras, sem Nest nem Prisma
      <conceito>/            # mesmo nome da feature em application/ (módulos grandes)
      <modulo>.errors.ts     # erros do domínio, na raiz
    application/
      ports/                 # interfaces que a infraestrutura implementa
      <feature>/             # casos de uso agrupados por assunto (módulos grandes)
    infrastructure/
      persistence/           # prisma-*.store / reader / repository
      backoffice/            # acesso BYPASSRLS — só aqui (regra do ESLint)
      jobs/                  # *.job, *.queue, processors, bullmq-*
      mail/                  # outbox-*-mailer e templates/ dos e-mails
      providers/             # demais adaptadores (OIDC, hashers, renderizadores…)
    presentation/
      controllers/  dto/  errors/
      http/                  # guards, decorators, interceptors, cookies
test/e2e/
  <modulo>/*.e2e-spec.ts
  setup/                     # globalSetup e setupFiles do Jest
  support/harness/           # app e worker de teste, sessões, Mailpit
  support/factories/         # criação de dados (casamentos, convites, pagamentos…)
```

- Testes unitários (`*.spec.ts`) ficam ao lado do arquivo testado.
- Imports de `src/` usam o alias `@/` (`@/modules/<modulo>/…`, `@/shared/…`,
  `tsconfig.json`); só arquivos da mesma pasta usam `./`.
- Subpasta só quando a pasta passa de ~10 arquivos; módulos pequenos ficam planos.

## Configuração e banco

As variáveis ficam em `.env` (copie de `.env.example`) e são validadas na subida:
a API não sobe com variável faltando ou inválida.

```bash
cp .env.example .env
pnpm db:setup          # aplica as migrations e cria o usuário local kore_api
pnpm storage:setup     # cria os buckets do MinIO (privado dos originais e público das versões)
pnpm db:migrate:dev    # nova migration (--create-only): revise o SQL antes de aplicar
pnpm db:check-migrations  # aplica tudo num banco vazio e compara com o schema.prisma (CI)
pnpm db:seed           # Dados de exemplo do Kore (local, test e homolog; recusa produção)
```

O `db:seed` é idempotente e imprime os links dos convites de acesso pendentes
para o E2E do app. Em local e test os tokens são fixos (`/convite/seed-…`); em
homologação, novos a cada execução. Todo e-mail é `@exemplo.kore.local`.

O papel do staff no Backoffice (`platformRole`) só muda por script de operação,
com a linha `user.platform_role_changed` no log da aplicação (Backoffice -
acesso RN01). A conta precisa existir (a pessoa entra uma vez pelo Google da
empresa); o papel vale na próxima requisição:

```bash
pnpm staff:role --email renata@kore.com.br --role admin --by ops@kore.com.br --reason "Entrada na equipe"
pnpm staff:role --email renata@kore.com.br --role none --by ops@kore.com.br --reason "Saiu da equipe"
```

Em homolog e produção não há `pnpm` nem `.env` na imagem (`pnpm prune --prod`): o
script roda do `dist`, com as variáveis do host (só a `DATABASE_BACKOFFICE_URL`),
dentro do container da API:

```bash
node dist/cli/platform-role/main --email renata@kore.com.br --role admin --by ops@kore.com.br --reason "Entrada na equipe"
```

A API conecta como `kore_api`, membro do papel `kore_app` (sujeito à RLS). As
migrations rodam com o dono do schema (`DATABASE_MIGRATION_URL`).

## Adaptadores locais

| Porta (`application/`) | Adaptador local (`infrastructure/`)                                            | Depois, com a infra |
| ---------------------- | ------------------------------------------------------------------------------ | ------------------- |
| `EmailOutbox`          | fila BullMQ (`emails-login`, prioritária, e `emails`); sem Redis, envio direto | —                   |
| `EmailSender`          | SMTP no Mailpit (usado pelo worker)                                            | Amazon SES (pronto) |
| `KeyManagement`        | chave mestra local (só `local`/`test`)                                         | AWS KMS (pronto)    |
| `FieldCipher`          | envelope AES-256-GCM sobre o `KeyManagement`                                   | —                   |

Observabilidade: OpenTelemetry com exportador de console (`OTEL_EXPORTER=console`)
e logs do `pino` com `traceId`. Só sai o que está na lista fechada
(`src/shared/observability/allowed-attributes.ts`): método, molde da rota, status e
IDs; URL real, query, cabeçalhos, SQL e dado pessoal são descartados.

### Chaves no AWS KMS

Com `KMS_PROVIDER=aws` (homolog e production; ADR-32), a chave mestra fica no AWS
KMS. Cada ambiente tem a sua chave (`KMS_KEY_ARN`, o ARN completo) e o seu usuário
da AWS (`AWS_ACCESS_KEY_ID` e `AWS_SECRET_ACCESS_KEY`), que só pode
`kms:GenerateDataKey` e `kms:Decrypt` nessa chave.

- O contexto de criptografia é `app=kore`, `env=<APP_ENV>` e `purpose=<tabela>.<coluna>`.
  Aparece no CloudTrail e não leva dado pessoal. Mudar `APP_ENV` ou o nome da coluna
  impede de abrir o que já foi gravado.
- Se o KMS não responder, a operação falha. Nada é gravado em claro, e a chave local
  não é reserva: a API não sobe com as duas.
- O que foi cifrado pela chave local (`v1.`) não é lido com o KMS (`v1-aws.`), nem o contrário.
- A API e o worker decifram a `TAX_ID_HASH_KEY_ENCRYPTED` na subida: sem o KMS, não sobem.

A `TAX_ID_HASH_KEY_ENCRYPTED` é gerada uma vez por ambiente, por quem administra a
conta, sem a chave aberta passar pelo terminal. **Trocá-la invalida os hashes já gravados.**

```bash
aws kms generate-data-key-without-plaintext --key-id "$KMS_KEY_ARN" --key-spec AES_256 \
  --encryption-context "app=kore,env=$APP_ENV,purpose=tax-id-hash" \
  --query CiphertextBlob --output text
```

### E-mail no Amazon SES

Com `EMAIL_PROVIDER=ses` (homolog e production; ADR-35), o envio sai pelo SES na
`SES_REGION`, com o mesmo usuário da AWS do KMS. Ele precisa de `ses:SendEmail` na
identidade do Kore e de `ses:GetAccount` (o Testar conexão do Backoffice).

O SDK não repete o envio: sem resposta, o SES pode já ter aceitado o e-mail. Quem
repete é a fila, até 5 vezes, como no SMTP.

**Devoluções e reclamações** (decisão 509): o `SES_CONFIGURATION_SET` publica os
eventos no SNS, que os põe na fila SQS `SES_FEEDBACK_QUEUE_URL`, e o worker lê a
fila. A devolução permanente e a reclamação marcam a conta (`users.email_issue`):
param os resumos e avisos de rotina; login, segurança e dinheiro continuam. A marca
sai quando o e-mail muda e, na devolução, também no login com o código recebido.

O configuration set precisa ter a **supressão da conta desligada**: com ela, o SES
aceita o e-mail para quem já devolveu e não entrega, sem erro, inclusive o do login.

## Worker e rotinas

As rotinas agendadas e as filas (BullMQ, no mesmo Redis) rodam num processo
separado da API (`src/worker.ts`; na imagem: `node dist/worker`). Cada rotina
tem um agendamento com id fixo, registrado na subida do worker.

| Rotina                           | Quando                    | O que faz                                                                                     |
| -------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------- |
| `purge-expired-access-ip-logs`   | todo dia, 4h (Brasília)   | apaga o IP real com mais de 6 meses (decisão 116)                                             |
| `purge-expired-application-logs` | todo dia, 4h30 (Brasília) | apaga o log da aplicação com mais de 5 anos (decisão 137)                                     |
| `purge-expired-product-events`   | todo dia, 5h (Brasília)   | apaga os eventos de produto com mais de 18 meses (decisão 135)                                |
| `purge-ended-access`             | todo dia, 5h30 (Brasília) | apaga sessões vencidas ou encerradas e pedidos de login com mais de 1 hora (a janela da RN04) |

Toda execução de rotina fica registrada no log da aplicação (`access_ip_log.purged`,
`application_log.purged`, `product_event.purged`, `access_cleanup.purged`).

O backoffice e as rotinas usam a conexão `DATABASE_BACKOFFICE_URL`, que assume o
papel `kore_backoffice` (BYPASSRLS). O log da aplicação e o log de IP real são
só inserção para a API: o banco nega leitura, alteração e exclusão a `kore_app`.

## Origens, CORS e CSRF

`ALLOWED_ORIGINS` lista as origens do app (só esquema, host e porta). Elas recebem
os cabeçalhos de CORS com credenciais, e o `OriginGuard` recusa com
`403 ORIGIN_NOT_ALLOWED` toda escrita (POST, PUT, PATCH, DELETE) vinda de outra
origem, ou sem `Origin` quando há cookie de sessão. Clientes fora do navegador
(Bruno, webhooks), sem cookie de sessão, não precisam mandar `Origin`.

## Rate limit

Limite por IP, por minuto, com o contador no Redis (`@nestjs/throttler`): 100
requisições no geral (`RATE_LIMIT_GENERAL_PER_MINUTE`) e 10 nas rotas de auth
marcadas com `@AuthRateLimit()` (`RATE_LIMIT_AUTH_PER_MINUTE`), somadas entre
elas. Acima do limite: `429 RATE_LIMITED` (o `TOO_MANY_REQUESTS` é o limite de pedidos de código por e-mail, RN04). Com o Redis fora, as requisições
passam e o log avisa (decisão 97). Atrás de proxy, `TRUST_PROXY_HOPS` diz quantos
saltos do `X-Forwarded-For` são confiáveis.

## Login pelo Google no local

Com `GOOGLE_PROVIDER=dev` (só `local` e `test`), `GET /v1/auth/google` leva a um
formulário mínimo em `/v1/auth/google/dev` que pede o e-mail e volta ao callback
como o Google voltaria, sem credencial. Com `GOOGLE_PROVIDER=google`, informe
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` e `GOOGLE_REDIRECT_URI`.

## OpenAPI

O `openapi.json` da raiz é gerado do código (`@nestjs/swagger`) e versionado: o
`web-kore-app` gera o client com o Orval a partir dele (decisão 149).

```bash
pnpm openapi:export   # regrava o openapi.json (build + export, sem subir servidor)
pnpm openapi:check    # falha se o openapi.json estiver desatualizado (CI)
```

Mudou rota ou DTO: rode o `openapi:export` e faça commit do arquivo junto.

## Deploy

A infraestrutura, as contas e os papéis estão no `tool-kore-infra`. Aqui ficam as imagens e o pedido de deploy (decisões 508 e 510).

| Branch       | Depois do CI verde                                                              |
| ------------ | ------------------------------------------------------------------------------- |
| `homolog`    | publica as duas imagens no GHCR e põe a versão no ar em homologação             |
| `production` | publica as imagens e mostra os digests no resumo. **O deploy é do PO, com MFA** |

- **Vem desligado.** Sem a variável que liga o ambiente, nada é publicado nem enviado.
- A imagem é identificada pelo **digest**, não pela etiqueta, que pode ser regravada. Os digests de cada versão ficam no resumo do CI dela: o rollback da homologação pede os dois.
- O log é público: mostra só a situação. O detalhe fica na máquina e no SSM.
- `scripts/deploy/check-image.sh` confere a imagem inteira e barra `.env`, chave, credencial, mapa de código ou arquivo fora do previsto em `/app`.

**Ligar, em ordem (PO):**

> Não crie `HOMOLOG_DEPLOY_ENABLED` nem `PRODUCTION_IMAGES_ENABLED` antes de a conferência da imagem inteira (`chore/54-conferencia-imagem`) estar na branch do ambiente. Os pacotes são públicos, e a conferência anterior não via arquivos em `/root` nem em `/opt`.

1. Aplicar a infraestrutura do ambiente e gravar os segredos (README do `tool-kore-infra`).
2. Neste repositório, criar o **segredo** `HOMOLOG_ACCOUNT_ID`, com o número da conta (segredo porque o log é público), e depois a **variável** `HOMOLOG_DEPLOY_ENABLED` com `true`.
3. Rodar de novo o CI da `homolog`. O primeiro envio cria os dois pacotes **privados**, e o deploy falha.
4. No GHCR, deixar `api-kore-api` e `api-kore-api-migrate` públicos, e rodar o CI de novo.
5. Só quando a produção existir, criar a variável `PRODUCTION_IMAGES_ENABLED` com `true`. Ela só libera a publicação das imagens.

**Produção**, no terminal do PO (com Docker), por uma cópia do comando instalada fora do repositório, com o sha do resumo do CI da `production`:

```bash
scripts/deploy/deploy-production.sh --install    # uma vez
~/.local/share/kore-api/deploy <sha>
```

O comando, nesta ordem:

1. Se o da `production` mudou, mostra a diferença. Só troca a cópia se você digitar `atualizar`; com Enter, segue com a sua.
2. Confere se o commit foi a ponta da `production` e busca os digests das duas imagens na corrida verde do CI dele. **Não aceita digest de fora** (decisão 525(4)): a etiqueta da imagem não prova de onde ela veio.
3. Lista **todos os commits** que entram e os que saem, com aviso em destaque se for volta de versão ou se mudou algo em `scripts/deploy` ou `.github`. **Leia antes de confirmar.**
4. Pede a confirmação e só então o MFA.

**Limite (decisão 525(3)):** hoje os agentes e o PO usam a mesma conta do GitHub e o mesmo usuário da máquina. A cópia evita acidente, não má-fé: quem usa o mesmo usuário pode alterá-la. Antes do primeiro deploy, o recomendado é uma conta do GitHub só do PO, que aprova os PRs da `production`, e rodar o comando num usuário do computador que os agentes não usam.

**Rollback:** em produção, o mesmo comando com o sha da versão anterior. Os digests ficam guardados por 90 dias: depois disso, o comando recusa aquela versão. Em homologação, o workflow **Rollback da homologação**, na branch `homolog`. O banco não volta.
