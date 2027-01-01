import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextcloud } from '../src/index';
import { nextcloudAuth } from '../src/lib/auth';
import { NextcloudApiError, nextcloudClient } from '../src/lib/common/client';
import { SERVER, mockFetch, ocsBody, props, reply } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function validate(auth: Record<string, string>) {
  return nextcloudAuth.validate?.({ auth, server: { apiUrl: '', publicUrl: '' } } as never);
}

describe('the piece', () => {
  it('never offers a destructive action', () => {
    for (const action of Object.values(nextcloud.actions())) {
      expect(['READ', 'SEARCH', 'WRITE']).toContain(action.classification);
    }
  });

  it('describes every read-only action as read-only and every write as a change', () => {
    for (const action of Object.values(nextcloud.actions())) {
      const startsReadOnly = [action.description, action.aiMetadata?.description ?? ''].map((text) => text.trim().toLowerCase().startsWith('read-only'));
      if (action.classification === 'WRITE') {
        expect(startsReadOnly, action.name).toEqual([false, false]);
      } else {
        expect(startsReadOnly, action.name).toEqual([true, true]);
      }
      expect(action.audience, action.name).toBe('both');
    }
  });

  it('declares a top-level id on every trigger output', () => {
    for (const trigger of Object.values(nextcloud.triggers())) {
      expect(trigger.type, trigger.name).toBe('POLLING');
      expect(trigger.outputSchema?.fields.map((field) => field.key), trigger.name).toContain('id');
      expect(trigger.sampleData, trigger.name).toHaveProperty('id');
    }
  });
});

function ocsBodyWithMessage(message: string): string {
  return JSON.stringify({ ocs: { meta: { status: 'failure', statuscode: 500, message }, data: [] } });
}

describe('nextcloudClient', () => {
  it('keeps only the server address and refuses anything but https', () => {
    expect(nextcloudClient.serverUrl(props)).toBe(SERVER);
    expect(nextcloudClient.serverUrl({ ...props, serverUrl: 'https://cloud.acme.test/index.php/' })).toBe(SERVER);
    for (const serverUrl of ['http://cloud.acme.test', 'cloud.acme.test', 'ftp://x', '']) {
      expect(() => nextcloudClient.serverUrl({ ...props, serverUrl })).toThrow('https');
    }
  });

  it('refuses dot segments and encodes every path segment', () => {
    expect(nextcloudClient.encodePath('/Raven Test//a#b/')).toBe('/Raven%20Test/a%23b');
    expect(nextcloudClient.encodePath('')).toBe('/');
    expect(() => nextcloudClient.normalizePath('/a/../b')).toThrow('".."');
    expect(nextcloudClient.normalizePath('  /Raven-Test/a b/  ')).toBe('/Raven-Test/a b');
    expect(() => nextcloudClient.normalizePath('/Raven-Test /x')).toThrow('"Raven-Test " starts or ends with a space');
    expect(() => nextcloudClient.normalizePath('/Raven-Test/ x')).toThrow('" x" starts or ends with a space');
    expect(nextcloudClient.davFilesUrl({ auth: props, user: 'a@b.c', path: 'x y' })).toBe(`${SERVER}/remote.php/dav/files/a%40b.c/x%20y`);
  });

  it('sends basic auth with trimmed credentials, the OCS header and format=json, and unwraps data', async () => {
    const requests = mockFetch(() => reply({ body: ocsBody({ id: 'anna' }) }));
    await expect(nextcloudClient.ocs({ auth: props, method: 'GET', path: '/cloud/user' })).resolves.toEqual({ id: 'anna' });
    expect(requests[0].url.toString()).toBe(`${SERVER}/ocs/v2.php/cloud/user?format=json`);
    expect(requests[0].headers['authorization']).toBe(`Basic ${Buffer.from('anna:app-pass').toString('base64')}`);
    expect(requests[0].headers['ocs-apirequest']).toBe('true');
  });

  it('turns a refused login into a clear message and asks exactly once', async () => {
    const requests = mockFetch(() => reply({ status: 401, body: ocsBody([], 401) }));
    const error = await nextcloudClient.ocs({ auth: props, method: 'GET', path: '/cloud/user' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NextcloudApiError);
    expect(String(error)).toContain('refused the login');
    expect(requests).toHaveLength(1);
  });

  it('reports maintenance mode instead of a login failure', async () => {
    mockFetch(() => reply({ status: 503, headers: { 'X-Nextcloud-Maintenance-Mode': '1' } }));
    await expect(nextcloudClient.ocs({ auth: props, method: 'GET', path: '/cloud/user' })).rejects.toThrow('maintenance mode');
  });

  it('names a missing app from the capabilities', async () => {
    mockFetch(() => reply({ body: ocsBody({ capabilities: { spreed: { version: '25' } } }) }));
    await expect(nextcloudClient.requireApp({ auth: props, capability: 'deck', appName: 'Deck' })).rejects.toThrow('The Deck app is not installed');
    await expect(nextcloudClient.requireApp({ auth: props, capability: 'spreed', appName: 'Talk' })).resolves.toBeUndefined();
  });

  it('does not follow redirects', async () => {
    const requests = mockFetch(() => reply({ status: 302, headers: { Location: 'https://elsewhere.test/' } }));
    await expect(nextcloudClient.ocs({ auth: props, method: 'GET', path: '/cloud/user' })).rejects.toThrow('(302)');
    expect(requests).toHaveLength(1);
  });

  it('never repeats the login a server or a proxy sends back in its error', async () => {
    const auth = { ...props, appPassword: 'Ab1&x-"Zz9<k' };
    const token = Buffer.from('anna:Ab1&x-"Zz9<k').toString('base64');
    const echoes = [
      `Bad header Authorization: Basic ${token}`,
      `bad header authorization: basic ${token.toLowerCase()}`,
      `token ${token.replace(/=+$/, '')} refused`,
      `token ${encodeURIComponent(token)} refused`,
      `${'x'.repeat(480)} Basic ${token}`,
      `Basic ${token.slice(0, 12)}…`,
      'password Ab1&x-"Zz9<k is wrong',
      'password Ab1&amp;x-&quot;Zz9&lt;k is wrong',
      `password ${encodeURIComponent('Ab1&x-"Zz9<k')} is wrong`,
    ];
    for (const echo of echoes) {
      for (const body of [ocsBodyWithMessage(echo), JSON.stringify({ message: echo }), `<d:error><s:message>${echo.replace(/<k/, '&lt;k')}</s:message></d:error>`]) {
        mockFetch(() => reply({ status: 500, body }));
        const error = await nextcloudClient.ocs({ auth, method: 'GET', path: '/x' }).catch((caught: unknown) => caught);
        expect(error).toMatchObject({ status: 500, message: 'Nextcloud returned an error (500)' });
      }
    }
    mockFetch(() => reply({ status: 500, body: JSON.stringify({ message: 'Basic authentication is off for anna' }) }));
    await expect(nextcloudClient.ocs({ auth, method: 'GET', path: '/x' })).rejects.toThrow('Basic authentication is off for anna');
  });

  it('stops reading an endless error body and still reports the status', async () => {
    mockFetch(() => new Response(endless(), { status: 500 }));
    await expect(nextcloudClient.ocs({ auth: props, method: 'GET', path: '/cloud/user' })).rejects.toThrow('(500)');
  });

  it('refuses a text or JSON answer above its size limit instead of reading it all', async () => {
    mockFetch(() => new Response(endless(), { status: 200 }));
    await expect(nextcloudClient.send({ auth: props, method: 'GET', url: SERVER, responseType: 'text', maxBytes: 1024 })).rejects.toThrow('more than 1 KB');
    await expect(nextcloudClient.ocs({ auth: props, method: 'GET', path: '/cloud/user' })).rejects.toThrow('more than 20 MB');
  });

  it('hands a capped download back one byte over the limit so the caller can tell', async () => {
    mockFetch(() => new Response(endless(), { status: 200 }));
    const response = await nextcloudClient.send({ auth: props, method: 'GET', url: SERVER, responseType: 'buffer', maxBytes: 100 });
    expect(Buffer.isBuffer(response.body) ? response.body.length : -1).toBe(101);
  });
});

describe('nextcloudAuth', () => {
  it('accepts a working app password with one request', async () => {
    const requests = mockFetch(() => reply({ body: ocsBody({ id: 'anna' }) }));
    await expect(validate(props)).resolves.toEqual({ valid: true });
    expect(requests).toHaveLength(1);
  });

  it('rejects a non-https address without calling Nextcloud', async () => {
    const requests = mockFetch(() => reply({ body: ocsBody({}) }));
    await expect(validate({ ...props, serverUrl: 'http://cloud.acme.test' })).resolves.toMatchObject({ valid: false });
    expect(requests).toHaveLength(0);
  });

  it('lets a refused app password leave with its status after exactly one attempt', async () => {
    const requests = mockFetch(() => reply({ status: 401, body: ocsBody([], 401) }));
    await expect(validate(props)).rejects.toMatchObject({ status: 401 });
    expect(requests).toHaveLength(1);
  });

  it.each([403, 302, 404, 429, 500, 503])('never calls a %i a wrong password', async (status) => {
    const requests = mockFetch(() => new Response('', { status }));
    await expect(validate(props)).rejects.toMatchObject({ status });
    expect(requests).toHaveLength(1);
  });

  it('never calls an answer that is no OCS answer a wrong password', async () => {
    for (const body of ['<html>Hotel Wi-Fi</html>', '{"hello":"world"}']) {
      const requests = mockFetch(() => new Response(body, { status: 200 }));
      await expect(validate(props)).rejects.toMatchObject({ status: 200 });
      expect(requests).toHaveLength(1);
    }
  });

  it('never calls a server that cannot be reached or does not answer a wrong password', async () => {
    for (const error of [new TypeError('fetch failed'), Object.assign(new Error('aborted'), { name: 'AbortError' })]) {
      const requests = mockFetch(() => {
        throw error;
      });
      await expect(validate(props)).rejects.toMatchObject({ name: 'NextcloudApiError', status: 0 });
      expect(requests).toHaveLength(1);
    }
  });
});

function endless(): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024).fill(120);
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk);
    },
  });
}
