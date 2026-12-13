import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIGEST = `sha256:${'a'.repeat(64)}`;

/** O comando do PO (decisões 510 e 525), com o GitHub, o Docker, a AWS e a rede simulados. */
describe('deploy-production.sh', () => {
  const script = 'scripts/deploy/deploy-production.sh';
  let base: string;
  let repo: string;
  let version: string;

  const write = (name: string, content: string) => writeFileSync(join(base, name), content);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: base },
    }).trim();
  const tool = (name: string, body: string) => {
    write(`bin/${name}`, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(base, 'bin', name), 0o755);
  };
  const release = ({
    message,
    files = {},
  }: {
    message: string;
    files?: Record<string, string>;
  }) => {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(repo, name, '..'), { recursive: true });
      writeFileSync(join(repo, name), content);
    }
    git('add', '.');
    git('commit', '-q', '--allow-empty', '-m', message);
    git('push', '-q', join(base, 'origin.git'), 'HEAD:refs/heads/production');
    const sha = git('rev-parse', 'HEAD');
    const tips = join(base, 'tips');
    write('tips', `${sha}\n${existsSync(tips) ? readFileSync(tips, 'utf8') : ''}`);
    write('revision', sha);
    return sha;
  };
  const run = (command: string, args: string[], input: string) => {
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      input,
      env: {
        PATH: `${join(base, 'bin')}:${process.env.PATH}`,
        HOME: base,
        KORE_PUBLISH_ORIGIN: join(base, 'origin.git'),
        POLL_SECONDS: '0',
      },
    });
    const sent = existsSync(join(base, 'sent')) ? readFileSync(join(base, 'sent'), 'utf8') : '';
    return { status: result.status, output: result.stdout + result.stderr, sent };
  };
  const deploy = (sha: string, input = 'production\n') =>
    run(join(base, '.local/share/kore-api/deploy'), [sha, DIGEST, DIGEST], input);

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'kore-deploy-'));
    repo = join(base, 'repo');
    mkdirSync(join(base, 'bin'));
    cpSync(join(__dirname), join(repo, 'scripts/deploy'), { recursive: true });
    git('init', '-q', '-b', 'production');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'production', join(base, 'origin.git')]);
    version = release({ message: 'versão' });
    write('live', version);
    tool('gh', `case "$*" in *'/activity?ref=refs/heads/production&'*) cat ${base}/tips ;; esac`);
    tool('docker', `[[ "$1" == pull ]] || cat ${base}/revision`);
    tool('curl', `printf 'HTTP/2 503\\r\\nX-Kore-Version: %s\\r\\n' "$(cat ${base}/live)"`);
    tool(
      'aws',
      `case "$*" in
        configure*) echo "export AWS_SESSION_TOKEN=sessao" ;;
        *send-command*) echo "$AWS_SESSION_TOKEN $*" >> ${base}/sent; echo comando ;;
        *list-command-invocations*) echo Success ;;
      esac`,
    );
    expect(run(join(repo, script), ['--install'], '').status).toBe(0);
  });

  it('manda o deploy só depois da confirmação', () => {
    const next = release({ message: 'nova' });
    expect(deploy(next, 'sim\n')).toMatchObject({ status: 1, sent: '' });
    const { status, sent } = deploy(next);
    expect(status).toBe(0);
    expect(sent).toContain('sessao ssm send-command --document-name kore-production-deploy');
    expect(sent).toContain(`version=${next},apiDigest=${DIGEST}`);
  });

  it('recusa commit que nunca foi a ponta, mesmo com uma tag chamada production', () => {
    write('tips', 'outra');
    git('tag', 'production', version);
    git('push', '-q', join(base, 'origin.git'), 'refs/tags/production');
    const { status, output, sent } = deploy(version);
    expect(output).toContain('nunca foi a ponta');
    expect({ status, sent }).toEqual({ status: 1, sent: '' });
  });

  it('recusa digest de outro commit', () => {
    write('revision', 'b'.repeat(40));
    expect(deploy(version)).toMatchObject({ status: 1, sent: '' });
  });

  it('decisão 525(1): lista todos os commits e destaca o que mexe na publicação', () => {
    release({ message: 'primeira\u001b[2K' });
    const next = release({ message: 'segunda', files: { '.github/workflows/x.yml': 'x' } });
    const { output } = deploy(next, 'não\n');
    expect(output).toMatch(/\+ .* t: segunda\n.*\+ .* t: primeira/);
    expect(output).toMatch(/ATENÇÃO: muda como se publica[^]*\.github\/workflows\/x\.yml/);
    expect(output).not.toContain('VOLTA DE VERSÃO');
    expect(output).not.toContain('\u001b');
  });

  it('decisão 525(1): destaca a volta de versão e a versão desconhecida', () => {
    write('live', release({ message: 'a que sai' }));
    write('revision', version);
    expect(deploy(version, 'não\n').output).toMatch(/VOLTA DE VERSÃO[^]*- .* t: a que sai/);
    write('live', '');
    expect(deploy(version, 'não\n').output).toContain('não sei que versão está no ar');
  });

  it('decisão 525(2): mostra a diferença do comando e só troca a cópia com o sim', () => {
    const changed = `${readFileSync(join(repo, script), 'utf8')}# linha nova\n`;
    const next = release({ message: 'muda o comando', files: { [script]: changed } });
    const copy = join(base, '.local/share/kore-api/tool', script);

    expect(deploy(next, '\nnão\n').output).toContain('+# linha nova');
    expect(readFileSync(copy, 'utf8')).not.toContain('# linha nova');

    expect(deploy(next, 'atualizar\nproduction\n')).toMatchObject({ status: 0, sent: '' });
    expect(readFileSync(copy, 'utf8')).toBe(changed);
    expect(deploy(next).output).not.toContain('é diferente da sua cópia');
  });

  it('decisão 525(2): de dentro do repositório, só instala', () => {
    const { status, output } = run(join(repo, script), [version, DIGEST, DIGEST], 'production\n');
    expect(output).toContain('rode a cópia instalada');
    expect(status).toBe(1);
  });
});
