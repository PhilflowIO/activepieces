import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextcloudAuth } from '../src/lib/auth';
import { NextcloudApiError, nextcloudClient } from '../src/lib/common/client';
import { mockFetch, ocsBody, props, reply } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function validate(auth: Record<string, string>) {
  return nextcloudAuth.validate?.({ auth, server: { apiUrl: '', publicUrl: '' } } as never);
}

// Every login in this file is invented.
describe('a login inside an address', () => {
  it('refuses an address that carries a login, without repeating it or calling Nextcloud', async () => {
    const requests = mockFetch(() => reply({ body: ocsBody({ id: 'anna' }) }));
    for (const serverUrl of ['https://anna:geheim-1@cloud.acme.test', 'https://geheim-1@cloud.acme.test/', 'https://:geheim-1@cloud.acme.test', 'https:\\\\anna:geheim-1@cloud.acme.test', 'https://anna:geheim-1@']) {
      const auth = { ...props, serverUrl };
      const refused = await nextcloudClient.ocs({ auth, method: 'GET', path: '/cloud/user' }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(NextcloudApiError);
      expect(String(refused)).not.toContain('geheim-1');
      expect(() => nextcloudClient.webUrl({ auth, path: '/x' })).toThrow(NextcloudApiError);
      const judged = await validate(auth);
      expect(judged).toMatchObject({ valid: false });
      expect(JSON.stringify(judged)).not.toContain('geheim-1');
      expect(String(await nextcloudAuth.getConnectionIdentifier?.({ auth } as never))).not.toContain('geheim-1');
    }
    expect(requests).toHaveLength(0);
  });

  it('never repeats the login a failed connection names', async () => {
    const token = Buffer.from('anna:app-pass').toString('base64');
    for (const text of [`cannot connect to https://anna:app-pass@cloud.acme.test`, `invalid header Basic ${token}`]) {
      mockFetch(() => {
        throw new TypeError(text);
      });
      const error = await nextcloudClient.ocs({ auth: props, method: 'GET', path: '/x' }).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ status: 0, message: 'Nextcloud could not be reached.' });
    }
    mockFetch(() => {
      throw new TypeError('fetch failed');
    });
    await expect(nextcloudClient.ocs({ auth: props, method: 'GET', path: '/x' })).rejects.toThrow('Nextcloud could not be reached: fetch failed');
  });
});
