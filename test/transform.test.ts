import { describe, expect, it } from 'vitest';
import {
  decideTransform,
  injectionSource,
  shellUrlPath,
} from '../src/integration/vite-plugin.js';
import { INJECTION_MARKER } from '../src/constants.js';

describe('decideTransform', () => {
  it('injects when the module has no getStaticPaths', async () => {
    const decision = await decideTransform('export default {};\n', ['id']);
    expect(decision.action).toBe('inject');
    if (decision.action !== 'inject') return;
    expect(decision.code).toContain(INJECTION_MARKER);
    expect(decision.code).toContain('__ACPS_id__');
    expect(decision.code.trim().endsWith('}')).toBe(true);
  });

  it('marks modules that already export getStaticPaths as user-managed', async () => {
    const decision = await decideTransform(
      'export function getStaticPaths() { return []; }\n',
      ['id'],
    );
    expect(decision).toEqual({ action: 'mark-user' });
  });

  it('recognizes its own marker before the export check (idempotent re-transform)', async () => {
    const injected = injectionSource(['slug']);
    const decision = await decideTransform(`export default {};\n${injected}`, [
      'slug',
    ]);
    expect(decision.action).toBe('mark-injected');
  });

  it('ignores modules without params', async () => {
    expect(await decideTransform('export default {};', [])).toEqual({
      action: 'ignore',
    });
  });
});

describe('injectionSource', () => {
  it('returns a placeholder param per route param', () => {
    const source = injectionSource(['category', 'id']);
    expect(source).toContain('"category":"__ACPS_category__"');
    expect(source).toContain('"id":"__ACPS_id__"');
    expect(source).toContain('export async function getStaticPaths()');
  });
});

describe('shellUrlPath', () => {
  it('strips index.html for directory format only', () => {
    expect(shellUrlPath('/a/__ACPS_x__/index.html', 'directory')).toBe(
      '/a/__ACPS_x__',
    );
    expect(shellUrlPath('/a/__ACPS_x__.html', 'file')).toBe(
      '/a/__ACPS_x__.html',
    );
  });
});
