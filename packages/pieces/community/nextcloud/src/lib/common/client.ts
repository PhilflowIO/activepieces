import { isNil } from '@activepieces/pieces-framework';
import { values } from './values';

export class NextcloudApiError extends Error {
  readonly status: number;

  constructor({ status, message }: { status: number; message: string }) {
    super(message);
    this.name = 'NextcloudApiError';
    this.status = status;
  }
}

export const nextcloudClient = {
  serverUrl,
  ocs,
  rest,
  send,
  userId,
  requireApp,
  capabilities,
  davFilesUrl,
  webUrl,
  encodePath,
  normalizePath,
  clampLimit,
};

function serverUrl(auth: NextcloudAuthProps): string {
  const trimmed = auth.serverUrl.trim().replace(/\/+$/, '').replace(/\/index\.php$/, '');
  const parsed = parseHttps(trimmed);
  if (isNil(parsed)) {
    throw new NextcloudApiError({ status: 0, message: 'The Nextcloud address must be a full https link, for example https://cloud.example.com' });
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new NextcloudApiError({ status: 0, message: 'The Nextcloud address must not contain a user name or password. Enter only the address, for example https://cloud.example.com' });
  }
  return trimmed;
}

function webUrl({ auth, path }: { auth: NextcloudAuthProps; path: string }): string {
  return `${serverUrl(auth)}${path.startsWith('/') ? path : `/${path}`}`;
}

async function ocs({ auth, method, path, query, body }: OcsParams): Promise<unknown> {
  const response = await send({
    auth,
    method,
    url: `${serverUrl(auth)}/ocs/v2.php${path}`,
    query: { ...query, format: 'json' },
    headers: { 'OCS-APIRequest': 'true', Accept: 'application/json', ...(isNil(body) ? {} : { 'Content-Type': 'application/json' }) },
    body: isNil(body) ? undefined : JSON.stringify(body),
    responseType: 'json',
  });
  const envelope = response.body;
  if (isOcsEnvelope(envelope)) {
    return envelope.ocs.data;
  }
  throw new NextcloudApiError({ status: response.status, message: 'Nextcloud answered with something that is not an OCS response. Check the Nextcloud address.' });
}

async function rest({ auth, method, path, query, body, headers }: RestParams): Promise<RawResponse> {
  const response = await send({
    auth,
    method,
    url: `${serverUrl(auth)}${path}`,
    query,
    headers: { 'OCS-APIRequest': 'true', Accept: 'application/json', ...(isNil(body) ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: isNil(body) ? undefined : JSON.stringify(body),
    responseType: 'json',
  });
  return response;
}

async function send({ auth, method, url, query, headers, body, responseType, timeoutMs, maxBytes }: SendParams): Promise<RawResponse> {
  const target = new URL(url);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (!isNil(value)) {
      target.searchParams.set(key, String(value));
    }
  }
  const controller = new AbortController();
  const limit = timeoutMs ?? REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), limit);
  try {
    const response = await fetch(target.toString(), {
      method,
      headers: { Authorization: basicAuth(auth), ...headers },
      body,
      redirect: 'manual',
      signal: controller.signal,
    });
    const responseHeaders = headerMap(response.headers);
    if (response.status < 200 || response.status >= 300) {
      const text = await readCapped({ response, maxBytes: MAX_ERROR_BODY_BYTES })
        .then((captured) => UTF8.decode(captured.data))
        .catch(() => '');
      throw new NextcloudApiError({ status: response.status, message: describeFailure({ auth, status: response.status, text, headers: responseHeaders }) });
    }
    return { status: response.status, headers: responseHeaders, body: await readBody({ response, responseType, maxBytes }) };
  } catch (error) {
    if (error instanceof NextcloudApiError) {
      throw error;
    }
    if (error instanceof Error && error.name === 'AbortError') {
      throw new NextcloudApiError({ status: 0, message: `Nextcloud did not answer within ${limit / 1000} seconds.` });
    }
    throw new NextcloudApiError({ status: 0, message: describeUnreachable({ auth, reason: error instanceof Error ? error.message : String(error) }) });
  } finally {
    clearTimeout(timer);
  }
}

function headerMap(headers: Headers): Record<string, string> {
  const collected: Record<string, string> = {};
  headers.forEach((value, key) => {
    collected[key.toLowerCase()] = value;
  });
  return collected;
}

async function readBody({ response, responseType, maxBytes }: { response: Response; responseType: ResponseKind; maxBytes: number | undefined }): Promise<unknown> {
  if (response.status === 204) {
    return undefined;
  }
  const limit = maxBytes ?? DEFAULT_BODY_BYTES;
  const captured = await readCapped({ response, maxBytes: limit });
  if (responseType === 'buffer' && !isNil(maxBytes)) {
    return captured.data;
  }
  if (captured.overflow) {
    throw new NextcloudApiError({ status: response.status, message: `Nextcloud answered with more than ${formatBytes(limit)}, which is more than this step reads.` });
  }
  if (responseType === 'buffer') {
    return captured.data;
  }
  const text = UTF8.decode(captured.data);
  if (responseType === 'text') {
    return text;
  }
  if (text.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new NextcloudApiError({ status: response.status, message: 'Nextcloud answered with something that is not JSON. Check the Nextcloud address.' });
  }
}

async function readCapped({ response, maxBytes }: { response: Response; maxBytes: number }): Promise<{ data: Buffer; overflow: boolean }> {
  if (isNil(response.body)) {
    return { data: Buffer.alloc(0), overflow: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total <= maxBytes) {
    const { done, value } = await reader.read();
    if (done) {
      return { data: Buffer.concat(chunks), overflow: false };
    }
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  return { data: Buffer.concat(chunks).subarray(0, maxBytes + 1), overflow: true };
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`;
}

async function userId(auth: NextcloudAuthProps): Promise<string> {
  const user = await ocs({ auth, method: 'GET', path: '/cloud/user' });
  const id = values.isRecord(user) ? values.textOf(user['id'])?.trim() : undefined;
  if (isNil(id) || id.length === 0) {
    throw new NextcloudApiError({ status: 0, message: 'Nextcloud did not say which user this connection belongs to. Check the Nextcloud address.' });
  }
  return id;
}

async function capabilities(auth: NextcloudAuthProps): Promise<Record<string, unknown>> {
  const data = await ocs({ auth, method: 'GET', path: '/cloud/capabilities' });
  const found = values.isRecord(data) ? data['capabilities'] : undefined;
  return values.isRecord(found) ? found : {};
}

async function requireApp({ auth, capability, appName }: { auth: NextcloudAuthProps; capability: string; appName: string }): Promise<void> {
  const caps = await capabilities(auth);
  if (isNil(caps[capability])) {
    throw new NextcloudApiError({ status: 404, message: `The ${appName} app is not installed or not enabled for this account on this Nextcloud.` });
  }
}

function davFilesUrl({ auth, user, path }: { auth: NextcloudAuthProps; user: string; path: string }): string {
  return `${serverUrl(auth)}/remote.php/dav/files/${encodeURIComponent(user)}${encodePath(path)}`;
}

function normalizePath(value: string | undefined): string {
  const segments = (value ?? '')
    .trim()
    .split('/')
    .filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new NextcloudApiError({ status: 0, message: 'A path must not contain "." or ".." segments.' });
  }
  const padded = segments.find((segment) => segment.trim() !== segment);
  if (!isNil(padded)) {
    throw new NextcloudApiError({ status: 0, message: `The path part "${padded}" starts or ends with a space. Remove the space, or use the exact name as it is in Nextcloud.` });
  }
  return `/${segments.join('/')}`;
}

function encodePath(path: string): string {
  const normalized = normalizePath(path);
  return normalized === '/' ? '/' : normalized.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function clampLimit({ value, fallback, max }: { value: number | undefined; fallback: number; max: number }): number {
  return Math.min(max, Math.max(1, Math.floor(value ?? fallback)));
}

function basicAuth(auth: NextcloudAuthProps): string {
  return `Basic ${Buffer.from(`${auth.username.trim()}:${auth.appPassword.trim()}`).toString('base64')}`;
}

function parseHttps(value: string): URL | undefined {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.host.length > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isOcsEnvelope(value: unknown): value is { ocs: { data: unknown } } {
  return typeof value === 'object' && value !== null && 'ocs' in value && typeof value.ocs === 'object' && value.ocs !== null && 'data' in value.ocs;
}

function describeUnreachable({ auth, reason }: { auth: NextcloudAuthProps; reason: string }): string {
  const shown = reason.slice(0, 500);
  return repeatsLogin({ auth, text: shown }) ? 'Nextcloud could not be reached.' : `Nextcloud could not be reached: ${shown}`;
}

function describeFailure({ auth, status, text, headers }: { auth: NextcloudAuthProps; status: number; text: string; headers: Record<string, string> }): string {
  if (status === 503 && headers['x-nextcloud-maintenance-mode'] === '1') {
    return 'Nextcloud is in maintenance mode right now. Try again later.';
  }
  const detail = vendorMessage({ auth, text })?.replace(/\.+$/, '');
  const hint = STATUS_HINTS[status];
  return [`Nextcloud returned an error (${status})`, detail, hint]
    .filter((part): part is string => !isNil(part) && part.length > 0)
    .join('. ');
}

function vendorMessage({ auth, text }: { auth: NextcloudAuthProps; text: string }): string | undefined {
  const shown = (jsonMessage(text) ?? /<s:message>([^<]*)<\/s:message>/.exec(text)?.[1]?.trim())?.slice(0, 500);
  return isNil(shown) || shown.length === 0 || repeatsLogin({ auth, text: shown }) ? undefined : shown;
}

/*
 * A server or proxy may send the request's own login back in its error, encoded
 * in its own way, wrapped or cut short. A text holding six letters or digits in a
 * row of the app password or of the header is left out whole. It is read as it
 * stands and after every step of decoding it. Where the password has other signs,
 * anything may stand in the text, so it does not matter how those are encoded.
 * A password with fewer than six letters and digits cannot be told from ordinary
 * words, so then no text is passed on.
 */
function repeatsLogin({ auth, text }: { auth: NextcloudAuthProps; text: string }): boolean {
  const password = signsOf(auth.appPassword.trim());
  if (password.length < SECRET_RUN) {
    return true;
  }
  const secrets = [password, signsOf(basicAuth(auth).slice('Basic '.length))];
  return readings(text).some((reading) =>
    secrets.some((secret) => holdsRun({ text: reading.toLowerCase(), secret }) || holdsRun({ text: bare(reading), secret: signsOf(secret.map(({ sign }) => sign).join('')) })),
  );
}

// The letters and digits of a secret, each with the room the signs before it may take in a text.
function signsOf(secret: string): SecretSign[] {
  const signs: SecretSign[] = [];
  let others = 0;
  for (const sign of secret.toLowerCase()) {
    if (/[a-z0-9]/.test(sign)) {
      signs.push({ sign, room: others * ESCAPED_SIGN_LENGTH });
      others = 0;
    } else {
      others += 1;
    }
  }
  return signs;
}

function holdsRun({ text, secret }: { text: string; secret: SecretSign[] }): boolean {
  return secret.slice(SECRET_RUN - 1).some((_, start) => {
    const [first, ...rest] = secret.slice(start, start + SECRET_RUN);
    let ends = Array.from({ length: text.length }, (_sign, at) => at).filter((at) => text[at] === first.sign);
    for (const { sign, room } of rest) {
      const next = new Set<number>();
      for (const end of ends) {
        for (let at = end + 1; at <= end + 1 + room && at < text.length; at += 1) {
          if (text[at] === sign) {
            next.add(at);
          }
        }
      }
      ends = [...next];
    }
    return ends.length > 0;
  });
}

function bare(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

// The text as it stands and after every single step of decoding, also where it is encoded several deep.
function readings(text: string): string[] {
  const found = [text];
  for (let round = 0; round < 5; round += 1) {
    const before = found.length;
    for (const [escape, base] of ESCAPES) {
      const current = found[found.length - 1];
      const next = current.replace(escape, (_, code: string) => character(parseInt(code, base)));
      if (next !== current) {
        found.push(next);
      }
    }
    const current = found[found.length - 1];
    const plain = current.replace(/&amp;/gi, '&');
    if (plain !== current) {
      found.push(plain);
    }
    if (found.length === before) {
      break;
    }
  }
  return found;
}

function character(point: number): string {
  return point <= 0x10ffff ? String.fromCodePoint(point) : '';
}

function jsonMessage(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined;
    }
    if ('ocs' in parsed && typeof parsed.ocs === 'object' && parsed.ocs !== null && 'meta' in parsed.ocs) {
      const meta = parsed.ocs.meta;
      if (typeof meta === 'object' && meta !== null && 'message' in meta && typeof meta.message === 'string' && meta.message.length > 0) {
        return meta.message.split('\n')[0];
      }
    }
    if ('message' in parsed && typeof parsed.message === 'string' && parsed.message.length > 0) {
      return parsed.message;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_BODY_BYTES = 20 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const SECRET_RUN = 6;
const ESCAPED_SIGN_LENGTH = 16;
const ESCAPES: [RegExp, number][] = [
  [/%u([0-9a-f]{4})/gi, 16],
  [/%([0-9a-f]{2})/gi, 16],
  [/\\u([0-9a-f]{4})/gi, 16],
  [/\\u\{([0-9a-f]{1,6})\}/gi, 16],
  [/\\x([0-9a-f]{2})/gi, 16],
  [/\\([0-3][0-7]{2})/g, 8],
  [/=([0-9a-f]{2})/gi, 16],
  [/&#x([0-9a-f]{1,6});?/gi, 16],
  [/&#(\d{1,7});?/g, 10],
];
const UTF8 = new TextDecoder('utf-8');
const STATUS_HINTS: Record<number, string> = {
  401: 'Nextcloud refused the login. Check the user name and the app password in your connection; the connection is not retried automatically',
  403: 'Your Nextcloud account is not allowed to do this',
  404: 'Not found. Check the path or ID, or the app may not be installed on this Nextcloud',
  405: 'Nextcloud does not allow this here, for example the folder may already exist',
  409: 'The parent folder does not exist',
  412: 'The item was changed in the meantime. Read it again and retry',
  423: 'The item is locked by someone else',
  429: 'Nextcloud is limiting requests right now. Try again in a few minutes',
  507: 'There is not enough storage left in this Nextcloud account',
};

export type NextcloudAuthProps = {
  serverUrl: string;
  username: string;
  appPassword: string;
};

type SecretSign = { sign: string; room: number };

type ResponseKind = 'json' | 'text' | 'buffer';

type OcsParams = {
  auth: NextcloudAuthProps;
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: Record<string, unknown>;
};

type RestParams = {
  auth: NextcloudAuthProps;
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
};

type SendParams = {
  auth: NextcloudAuthProps;
  method: string;
  url: string;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  responseType: ResponseKind;
  timeoutMs?: number;
  maxBytes?: number;
};

export type RawResponse = {
  status: number;
  headers: Record<string, string>;
  body: unknown;
};
