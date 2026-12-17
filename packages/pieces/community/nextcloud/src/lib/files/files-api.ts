import { randomUUID } from 'crypto';
import { FilesService, isNil } from '@activepieces/pieces-framework';
import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';
import { values } from '../common/values';
import { FileEntry, filesDav } from './dav';

export const filesApi = {
  readFile,
  upload,
  createFolder,
  createShareLink,
  isTextual,
  expirationDate,
};

async function readFile({ auth, user, path, files }: { auth: NextcloudAuthProps; user: string; path: string; files: FilesService }): Promise<ReadResult> {
  const target = nextcloudClient.normalizePath(path);
  const entry = await filesDav.stat({ auth, user, path: target });
  if (isNil(entry)) {
    throw new NextcloudApiError({ status: 404, message: `There is no file at ${target}.` });
  }
  if (entry.type === 'folder') {
    throw new NextcloudApiError({ status: 0, message: `${target} is a folder. Use List Folder to see what is inside.` });
  }
  const url = nextcloudClient.davFilesUrl({ auth, user, path: target });
  if (isTextual({ contentType: entry.contentType, name: entry.name })) {
    const partial = !isNil(entry.size) && entry.size > MAX_TEXT_BYTES;
    const response = await nextcloudClient.send({
      auth,
      method: 'GET',
      url,
      headers: partial ? { Range: `bytes=0-${MAX_TEXT_BYTES - 1}` } : {},
      responseType: 'buffer',
      maxBytes: MAX_TEXT_BYTES,
    });
    const data = toBuffer(response.body);
    const truncated = partial || data.length > MAX_TEXT_BYTES;
    return {
      ...entry,
      kind: 'text',
      content: new TextDecoder('utf-8').decode(data.subarray(0, MAX_TEXT_BYTES)),
      truncated,
      notice: truncated ? `Only the first ${MAX_TEXT_BYTES / 1024 / 1024} MB of ${isNil(entry.size) ? 'the file' : `${entry.size} bytes`} are returned.` : undefined,
    };
  }
  if (!isNil(entry.size) && entry.size > MAX_BINARY_BYTES) {
    throw tooLarge(target);
  }
  const response = await nextcloudClient.send({ auth, method: 'GET', url, responseType: 'buffer', maxBytes: MAX_BINARY_BYTES });
  const data = toBuffer(response.body);
  if (data.length > MAX_BINARY_BYTES) {
    throw tooLarge(target);
  }
  const file = await files.write({ fileName: entry.name, data });
  return { ...entry, kind: 'file', file };
}

function tooLarge(target: string): NextcloudApiError {
  return new NextcloudApiError({ status: 0, message: `${target} is larger than ${MAX_BINARY_BYTES / 1024 / 1024} MB and cannot be read in one step.` });
}

async function upload({ auth, user, folder, fileName, data, contentType, overwrite }: UploadParams): Promise<UploadResult> {
  const name = validFileName(fileName);
  const target = nextcloudClient.normalizePath(`${folder}/${name}`);
  const existing = await filesDav.stat({ auth, user, path: target });
  if (!isNil(existing) && existing.type === 'folder') {
    throw new NextcloudApiError({ status: 0, message: `${target} is a folder and cannot be replaced by a file.` });
  }
  if (!isNil(existing) && !overwrite) {
    throw alreadyExists(target);
  }
  const chunked = data.length > CHUNK_SIZE;
  try {
    const headerId = chunked
      ? await uploadChunked({ auth, user, target, data, overwrite, previousEtag: existing?.etag })
      : await uploadSimple({ auth, user, target, data, contentType, overwrite });
    const fileId = headerId ?? (await filesDav.stat({ auth, user, path: target }))?.fileId;
    return {
      name,
      path: target,
      size: data.length,
      fileId,
      url: isNil(fileId) ? nextcloudClient.webUrl({ auth, path: `/index.php/apps/files/?dir=${encodeURIComponent(nextcloudClient.normalizePath(folder))}` }) : nextcloudClient.webUrl({ auth, path: `/index.php/f/${fileId}` }),
      replaced: !isNil(existing),
      chunked,
    };
  } catch (error) {
    if (error instanceof NextcloudApiError && error.status === 412) {
      throw alreadyExists(target);
    }
    throw error;
  }
}

async function uploadSimple({ auth, user, target, data, contentType, overwrite }: { auth: NextcloudAuthProps; user: string; target: string; data: Buffer; contentType: string | undefined; overwrite: boolean }): Promise<string | undefined> {
  const response = await nextcloudClient.send({
    auth,
    method: 'PUT',
    url: nextcloudClient.davFilesUrl({ auth, user, path: target }),
    headers: { 'Content-Type': contentType ?? 'application/octet-stream', ...(overwrite ? {} : { 'If-None-Match': '*' }) },
    body: data,
    responseType: 'text',
  });
  return filesDav.fileIdFromHeader(response.headers['oc-fileid']);
}

async function uploadChunked({ auth, user, target, data, overwrite, previousEtag }: ChunkedParams): Promise<string | undefined> {
  const uploadUrl = `${nextcloudClient.serverUrl(auth)}/remote.php/dav/uploads/${encodeURIComponent(user)}/raven-${randomUUID()}`;
  const destination = nextcloudClient.davFilesUrl({ auth, user, path: target });
  const headers = { Destination: destination, 'OC-Total-Length': String(data.length) };
  await nextcloudClient.send({ auth, method: 'MKCOL', url: uploadUrl, headers: { Destination: destination }, responseType: 'text' });
  try {
    const count = Math.ceil(data.length / CHUNK_SIZE);
    for (let index = 0; index < count; index += 1) {
      await nextcloudClient.send({
        auth,
        method: 'PUT',
        url: `${uploadUrl}/${String(index + 1).padStart(5, '0')}`,
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: data.subarray(index * CHUNK_SIZE, Math.min(data.length, (index + 1) * CHUNK_SIZE)),
        responseType: 'text',
      });
    }
  } catch (error) {
    await discardUpload({ auth, uploadUrl, error });
    throw error;
  }
  try {
    const moved = await nextcloudClient.send({
      auth,
      method: 'MOVE',
      url: `${uploadUrl}/.file`,
      headers: { ...headers, Overwrite: overwrite ? 'T' : 'F' },
      responseType: 'text',
      timeoutMs: ASSEMBLY_TIMEOUT_MS,
    });
    return filesDav.fileIdFromHeader(moved.headers['oc-fileid']);
  } catch (error) {
    if (isRefusedLogin(error)) {
      throw error;
    }
    const conflict = error instanceof NextcloudApiError && error.status === 412;
    const landed = conflict ? undefined : await filesDav.stat({ auth, user, path: target }).catch(() => undefined);
    if (!isNil(landed) && landed.type === 'file' && landed.size === data.length && (isNil(previousEtag) || landed.etag !== previousEtag)) {
      return landed.fileId;
    }
    await discardUpload({ auth, uploadUrl, error });
    throw error;
  }
}

async function discardUpload({ auth, uploadUrl, error }: { auth: NextcloudAuthProps; uploadUrl: string; error: unknown }): Promise<void> {
  if (isRefusedLogin(error)) {
    return;
  }
  await nextcloudClient.send({ auth, method: 'DELETE', url: uploadUrl, responseType: 'text' }).catch(() => undefined);
}

function isRefusedLogin(error: unknown): boolean {
  return error instanceof NextcloudApiError && error.status === 401;
}

async function createFolder({ auth, user, path, createParents }: { auth: NextcloudAuthProps; user: string; path: string; createParents: boolean }): Promise<FolderResult> {
  const target = nextcloudClient.normalizePath(path);
  if (target === '/') {
    throw new NextcloudApiError({ status: 0, message: 'Enter the folder to create, for example /Projects/2027.' });
  }
  const segments = target.split('/').filter((segment) => segment.length > 0);
  const steps = createParents ? segments.map((_, index) => `/${segments.slice(0, index + 1).join('/')}`) : [target];
  const created = await steps.reduce<Promise<boolean>>(
    async (previous, step) => {
      await previous;
      return mkcol({ auth, user, path: step, createParents });
    },
    Promise.resolve(false),
  );
  const entry = await filesDav.stat({ auth, user, path: target });
  if (isNil(entry)) {
    throw new NextcloudApiError({ status: 404, message: `Nextcloud did not create ${target}.` });
  }
  if (entry.type !== 'folder') {
    throw new NextcloudApiError({ status: 0, message: `${target} already exists as a file.` });
  }
  return { ...entry, created };
}

async function mkcol({ auth, user, path, createParents }: { auth: NextcloudAuthProps; user: string; path: string; createParents: boolean }): Promise<boolean> {
  try {
    await nextcloudClient.send({ auth, method: 'MKCOL', url: nextcloudClient.davFilesUrl({ auth, user, path }), responseType: 'text' });
    return true;
  } catch (error) {
    if (error instanceof NextcloudApiError && error.status === 405) {
      return false;
    }
    if (error instanceof NextcloudApiError && error.status === 409 && !createParents) {
      throw new NextcloudApiError({ status: 409, message: `The parent folder of ${path} does not exist. Turn on Create Missing Parent Folders or create it first.` });
    }
    throw error;
  }
}

async function createShareLink({ auth, path, expireDate, expiresInDays, password, label }: ShareParams): Promise<ShareResult> {
  const target = nextcloudClient.normalizePath(path);
  if (target === '/') {
    throw new NextcloudApiError({ status: 0, message: 'Choose a file or folder to share, not the whole account.' });
  }
  const expiration = expirationDate({ expireDate, expiresInDays, now: new Date() });
  const secret = password?.trim();
  const title = label?.trim();
  const data = await nextcloudClient.ocs({
    auth,
    method: 'POST',
    path: '/apps/files_sharing/api/v1/shares',
    body: {
      path: target,
      shareType: PUBLIC_LINK,
      permissions: READ_ONLY,
      ...(isNil(expiration) ? {} : { expireDate: expiration }),
      ...(isNil(secret) || secret.length === 0 ? {} : { password: secret }),
      ...(isNil(title) || title.length === 0 ? {} : { label: title }),
    },
  });
  if (!values.isRecord(data) || typeof data['url'] !== 'string' || typeof data['token'] !== 'string') {
    throw new NextcloudApiError({ status: 0, message: 'Nextcloud did not return a share link.' });
  }
  const id = String(data['id']);
  const permissions = values.numberOf(data['permissions']);
  if (isNil(permissions) || !ALLOWED_SHARE_PERMISSIONS.has(permissions)) {
    const granted = isNil(permissions) ? 'unknown permissions' : (permissions & WRITE_PERMISSION_BITS) !== 0 ? `permissions ${permissions}, which allow changing, adding or deleting files` : `unexpected permissions ${permissions}`;
    throw new NextcloudApiError({
      status: 0,
      message: `Nextcloud created share ${id} for ${target} with ${granted} instead of read-only. The share was left in place; check or remove share ${id} in Nextcloud under Sharing.`,
    });
  }
  return {
    id,
    url: data['url'],
    token: data['token'],
    path: typeof data['path'] === 'string' ? data['path'] : target,
    expiration: typeof data['expiration'] === 'string' ? data['expiration'] : null,
    passwordProtected: !isNil(secret) && secret.length > 0,
    permissions,
    readOnly: (permissions & WRITE_PERMISSION_BITS) === 0,
  };
}

function expirationDate({ expireDate, expiresInDays, now }: { expireDate: string | undefined; expiresInDays: number | undefined; now: Date }): string | undefined {
  const date = (expireDate ?? '').trim();
  if (date.length > 0 && !isNil(expiresInDays)) {
    throw new NextcloudApiError({ status: 0, message: 'Set either an expiration date or a number of days, not both.' });
  }
  if (date.length > 0) {
    return calendarDay(date);
  }
  if (isNil(expiresInDays)) {
    return undefined;
  }
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1) {
    throw new NextcloudApiError({ status: 0, message: 'Expires in days must be a whole number of at least 1.' });
  }
  return dayIn({ instant: new Date(now.getTime() + expiresInDays * DAY_MS), timeZone: SHARE_TIME_ZONE });
}

function calendarDay(value: string): string {
  const plain = /^(\d{4}-\d{2}-\d{2})$/.exec(value)?.[1];
  if (!isNil(plain) && isRealDay(plain)) {
    return plain;
  }
  if (ZONED_TIMESTAMP.test(value)) {
    const instant = new Date(value);
    if (!Number.isNaN(instant.getTime())) {
      return dayIn({ instant, timeZone: SHARE_TIME_ZONE });
    }
  }
  const local = LOCAL_TIMESTAMP.exec(value)?.[1];
  if (!isNil(local) && isRealDay(local)) {
    return local;
  }
  throw new NextcloudApiError({ status: 0, message: 'The expiration date must be a date such as 2027-01-31.' });
}

function dayIn({ instant, timeZone }: { instant: Date; timeZone: string }): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
  const part = (type: string): string => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function isRealDay(day: string): boolean {
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

function isTextual({ contentType, name }: { contentType: string | undefined; name: string }): boolean {
  const type = (contentType ?? '').toLowerCase().split(';')[0].trim();
  if (type.startsWith('text/') || TEXT_TYPE_PATTERN.test(type)) {
    return true;
  }
  const extension = /\.([^./]+)$/.exec(name.toLowerCase())?.[1];
  return !isNil(extension) && TEXT_EXTENSIONS.has(extension);
}

function validFileName(value: string): string {
  const name = value.trim();
  if (name.length === 0 || name === '.' || name === '..' || /[/\\]/.test(name)) {
    throw new NextcloudApiError({ status: 0, message: 'The file name must be a single name without "/" or "\\", for example report.pdf.' });
  }
  return name;
}

function alreadyExists(target: string): NextcloudApiError {
  return new NextcloudApiError({ status: 412, message: `${target} already exists. Turn on Overwrite to replace it.` });
}

function toBuffer(body: unknown): Buffer {
  if (Buffer.isBuffer(body)) {
    return body;
  }
  return Buffer.from(typeof body === 'string' ? body : '');
}


const CHUNK_SIZE = 10 * 1024 * 1024;
const ASSEMBLY_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_BINARY_BYTES = 100 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const SHARE_TIME_ZONE = 'Europe/Berlin';
const ZONED_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
const LOCAL_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const PUBLIC_LINK = 3;
const READ_ONLY = 1;
const WRITE_PERMISSION_BITS = 2 | 4 | 8;
const ALLOWED_SHARE_PERMISSIONS = new Set([1, 17]);
const TEXT_TYPE_PATTERN = /(json|xml|javascript|ecmascript|yaml|toml|csv|markdown|x-sh|sql|x-httpd-php|calendar|vcard)/;
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'log',
  'html', 'htm', 'css', 'js', 'mjs', 'ts', 'py', 'sh', 'sql', 'svg', 'ics', 'vcf', 'rst', 'tex',
]);

export type ReadResult = FileEntry & (
  | { kind: 'text'; content: string; truncated: boolean; notice: string | undefined }
  | { kind: 'file'; file: string }
);

export type UploadResult = {
  name: string;
  path: string;
  size: number;
  fileId: string | undefined;
  url: string;
  replaced: boolean;
  chunked: boolean;
};

export type FolderResult = FileEntry & { created: boolean };

export type ShareResult = {
  id: string;
  url: string;
  token: string;
  path: string;
  expiration: string | null;
  passwordProtected: boolean;
  permissions: number;
  readOnly: boolean;
};

type UploadParams = {
  auth: NextcloudAuthProps;
  user: string;
  folder: string;
  fileName: string;
  data: Buffer;
  contentType: string | undefined;
  overwrite: boolean;
};

type ChunkedParams = {
  auth: NextcloudAuthProps;
  user: string;
  target: string;
  data: Buffer;
  overwrite: boolean;
  previousEtag: string | undefined;
};

type ShareParams = {
  auth: NextcloudAuthProps;
  path: string;
  expireDate: string | undefined;
  expiresInDays: number | undefined;
  password: string | undefined;
  label: string | undefined;
};
