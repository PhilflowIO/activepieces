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

function html(text: string): string {
  const named: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return text.replace(/[&<>"']/g, (sign) => named[sign]);
}

async function expectNoEcho(auth: typeof props, echoes: string[]): Promise<void> {
  for (const echo of echoes) {
    for (const body of [ocsBodyWithMessage(echo), JSON.stringify({ message: echo }), `<d:error><s:message>${echo.replace(/</g, '&lt;')}</s:message></d:error>`]) {
      mockFetch(() => reply({ status: 500, body }));
      const error = await nextcloudClient.ocs({ auth, method: 'GET', path: '/x' }).catch((caught: unknown) => caught);
      expect(error, echo).toMatchObject({ status: 500, message: 'Nextcloud returned an error (500)' });
    }
  }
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

  it('never repeats the login a server or a proxy sends back in its error, however it is written', async () => {
    const password = 'Ab1&x-"Zz9<k !(w)ö/4567890';
    const auth = { ...props, appPassword: password };
    const token = Buffer.from(`anna:${password}`).toString('base64');
    const php = encodeURIComponent(password).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
    const html = password.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/ö/g, '&ouml;');
    await expectNoEcho(auth, [
      `Bad header Authorization: Basic ${token}`,
      `bad header authorization: basic ${token.toLowerCase()}`,
      `token ${token.replace(/=+$/, '')} refused`,
      `token ${encodeURIComponent(token)} refused`,
      `token ${token.slice(0, 20)}\n ${token.slice(20)}`,
      `${'x'.repeat(480)} Basic ${token}`,
      `Basic  ${token.slice(0, 16)}…`,
      `tok ${token.slice(0, 16)}`,
      `password ${password} is wrong`,
      `password ${encodeURIComponent(password)} is wrong`,
      `password ${php} is wrong`,
      `password ${php.replace(/%20/g, '+')} is wrong`,
      `password ${encodeURIComponent(php)} is wrong`,
      `password ${html} is wrong`,
      `password ${html.replace(/&/g, '&amp;')} is wrong`,
      `password ${Array.from(password, (sign) => `&#${sign.codePointAt(0)};`).join('')} is wrong`,
      `password ${Array.from(password, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')} is wrong`,
      `password ${password.replace(/\//g, '\\/')} is wrong`,
    ]);
    const made = { ...props, username: 'a', appPassword: 'AbCdE-FgHiJ-kLmNo-PqRsT-uVwXy' };
    const short = Buffer.from(`a:${made.appPassword}`).toString('base64').slice(0, 14);
    await expectNoEcho(made, [`login('a', 'AbCdE-FgHiJ-kLm...')`, `Basic ${short}…`, `got ${short}`]);
  });

  it('knows a password that looks like an encoding itself, plain and encoded', async () => {
    for (const appPassword of ['abc%12defg', 'tR4%9eWq!', 'ab%41cd%42ef%43gh', 'Kq7&ab;Xw9z', 'xy\\u0041zzab', 'a1=2Db3=41c4', 'p&#65;q&amp;r7s8', "R+Jon>~&*d=e4*}sC*'d", ";Dc'S^s%eF%", "CyEmA'|=EA;Tm>|"]) {
      await expectNoEcho({ ...props, appPassword }, [`password ${appPassword} is wrong`, `password ${encodeURIComponent(appPassword)} is wrong`, `password ${html(appPassword)} is wrong`, `password ${html(html(appPassword))} is wrong`, `password ${html(encodeURIComponent(appPassword))} is wrong`]);
    }
  });

  it('knows an app password whatever stands between its groups', async () => {
    const appPassword = 'AbCdE-FgHiJ-kLmNo-PqRsT-uVwXy';
    await expectNoEcho({ ...props, appPassword }, ['\\x2d', '=2D', '\\055', '%u002D', '&#45', '\\u{2d}', '{dash}'].map((dash) => `password ${appPassword.replace(/-/g, dash)} is wrong`));
  });

  it('still passes on what the server says about anything else', async () => {
    mockFetch(() => reply({ status: 500, body: JSON.stringify({ message: 'Basic authentication is off for anna, 100% sure &amp; final' }) }));
    await expect(nextcloudClient.ocs({ auth: props, method: 'GET', path: '/x' })).rejects.toThrow('Basic authentication is off for anna, 100% sure &amp; final');
  });

  it('passes nothing on beside a password too short to be recognised', async () => {
    await expectNoEcho({ ...props, appPassword: '§!ä7-x' }, ['password %A7!&auml;7-x is wrong', 'anything']);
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
