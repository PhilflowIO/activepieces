import { vi } from 'vitest';

export const props = { serverUrl: 'https://cloud.acme.test/', username: ' anna ', appPassword: ' app-pass \n' };
export const auth = { type: 'CUSTOM_AUTH', props };
export const SERVER = 'https://cloud.acme.test';

export function ocsBody(data: unknown, status = 200): string {
  return JSON.stringify({ ocs: { meta: { status: status < 300 ? 'ok' : 'failure', statuscode: status, message: status < 300 ? 'OK' : 'failure' }, data } });
}

export function reply({ status = 200, body = '', headers = {} }: { status?: number; body?: string; headers?: Record<string, string> }): Response {
  return new Response(status === 204 ? null : body, { status, headers });
}

export function mockFetch(handler: (request: RecordedRequest) => Response | Promise<Response>): RecordedRequest[] {
  const recorded: RecordedRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const request: RecordedRequest = {
        url: new URL(url),
        method: init.method ?? 'GET',
        headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)])),
        body: init.body,
      };
      recorded.push(request);
      return handler(request);
    }),
  );
  return recorded;
}

export function run(action: { run: (ctx: never) => Promise<unknown> }, propsValue: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<unknown> {
  return action.run({ auth, propsValue, ...extra } as never);
}

export type RecordedRequest = {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};
