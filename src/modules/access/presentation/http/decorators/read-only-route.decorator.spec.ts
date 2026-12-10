import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const SRC = resolve(__dirname, '../../../../..');

describe('@ReadOnlyRoute (Check-in RN12; decisão 407(3))', () => {
  it('é usado só no lookup do Check-in', () => {
    const uses = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
      .flatMap((file) =>
        Array.from(readFileSync(join(SRC, file), 'utf8').matchAll(/^\s*@ReadOnlyRoute\(\)/gm), () =>
          relative(SRC, join(SRC, file)),
        ),
      );

    expect(uses).toEqual(['modules/event-day/presentation/controllers/check-in.controller.ts']);
  });
});
