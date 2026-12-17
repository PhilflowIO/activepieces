import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextcloud } from '../src/index';
import { createFolderAction } from '../src/lib/files/actions/create-folder';
import { createShareLinkAction } from '../src/lib/files/actions/create-share-link';
import { listFolderAction } from '../src/lib/files/actions/list-folder';
import { readFileAction } from '../src/lib/files/actions/read-file';
import { uploadFileAction } from '../src/lib/files/actions/upload-file';
import { filesApi } from '../src/lib/files/files-api';
import { filesDav } from '../src/lib/files/dav';
import { newFileInFolderTrigger } from '../src/lib/files/triggers/new-file-in-folder';
import { RecordedRequest, SERVER, auth, mockFetch, ocsBody, reply, run } from './helpers';

const USER = 'tech@philflow.io';
const DAV_ROOT = `/remote.php/dav/files/${encodeURIComponent(USER)}`;

function listing(entries: { href: string; folder?: boolean; id: number; size?: number; type?: string; modified?: string }[]): string {
  const responses = entries
    .map((entry) => `<d:response><d:href>${entry.href}</d:href><d:propstat><d:prop>`
      + `<d:getlastmodified>${entry.modified ?? 'Wed, 16 Dec 2026 23:55:50 GMT'}</d:getlastmodified>`
      + (entry.folder ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${entry.size ?? 0}</d:getcontentlength><d:getcontenttype>${entry.type ?? 'text/plain'}</d:getcontenttype>`)
      + `<d:getetag>&quot;e${entry.id}&quot;</d:getetag><oc:fileid>${entry.id}</oc:fileid><oc:size>${entry.size ?? 0}</oc:size>`
      + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>'
      + '<d:propstat><d:prop><d:getcontentlength/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>')
    .join('');
  return `<?xml version="1.0"?>\n<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">${responses}</d:multistatus>`;
}

function garbage(size: number): string {
  const alphabet = '<>/"\'=:ab &;![]?-';
  let seed = 7;
  return Array.from({ length: size }, () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return alphabet[seed % alphabet.length];
  }).join('');
}

function endlessXml(): ReadableStream<Uint8Array> {
  const chunk = new TextEncoder().encode('<d:response>'.repeat(5000));
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk);
    },
  });
}

function userReply(): Response {
  return reply({ body: ocsBody({ id: USER }) });
}

function isUser(request: RecordedRequest): boolean {
  return request.url.pathname === '/ocs/v2.php/cloud/user';
}

function memoryStore() {
  const values = new Map<string, unknown>();
  return {
    values,
    get: async (key: string) => values.get(key) ?? null,
    put: async (key: string, value: unknown) => {
      values.set(key, value);
      return value;
    },
    delete: async (key: string) => {
      values.delete(key);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the files area', () => {
  it('classifies reads as reads, writes as writes and offers the polling trigger', () => {
    const classes = Object.fromEntries(
      [listFolderAction, readFileAction, uploadFileAction, createFolderAction, createShareLinkAction].map((action) => [action.name, action.classification]),
    );
    expect(classes).toEqual({ list_folder: 'READ', read_file: 'READ', upload_file: 'WRITE', create_folder: 'WRITE', create_share_link: 'WRITE' });
    expect(listFolderAction.aiMetadata?.description).toMatch(/^Read-only\./);
    expect(readFileAction.aiMetadata?.description).toMatch(/^Read-only\./);
    expect(Object.keys(nextcloud.actions())).toEqual(expect.arrayContaining(['list_folder', 'read_file', 'upload_file', 'create_folder', 'create_share_link']));
    expect(nextcloud.triggers()['new_file_in_folder']).toBeDefined();
    expect(newFileInFolderTrigger.classification).toBe('READ');
    expect(newFileInFolderTrigger.outputSchema?.fields[0].key).toBe('id');
  });
});

describe('the WebDAV parser', () => {
  it('reads a listing whatever prefixes the server picks for the namespaces', () => {
    const xml = '<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:x="http://owncloud.org/ns"><response><href>/remote.php/dav/files/anna/A%20B/n%C3%A4me.txt</href>'
      + '<propstat><prop><resourcetype/><getcontentlength>5</getcontentlength><x:fileid>42</x:fileid></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>';
    const [resource] = filesDav.parseMultistatus(xml);
    const entry = filesDav.toEntry({ auth: auth.props, resource });
    expect(entry).toMatchObject({ name: 'näme.txt', path: '/A B/näme.txt', type: 'file', size: 5, fileId: '42', url: `${SERVER}/index.php/f/42` });
  });

  it('ignores properties reported as not found and decodes entities', () => {
    const [resource] = filesDav.parseMultistatus(listing([{ href: `${DAV_ROOT}/R/`, folder: true, id: 7, size: 23 }]));
    expect(filesDav.toEntry({ auth: auth.props, resource })).toMatchObject({ type: 'folder', size: 23, etag: 'e7', contentType: undefined });
  });

  it('refuses an answer that is not a multistatus', () => {
    expect(() => filesDav.parseMultistatus('<html><body>Login</body></html>')).toThrow('not a WebDAV listing');
  });

  it('reads the answer a real Nextcloud 35 sent for a folder', () => {
    const xml = '<?xml version="1.0"?>\n<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"><d:response><d:href>/remote.php/dav/files/tech@philflow.io/Raven-Test/</d:href><d:propstat><d:prop><d:getlastmodified>Wed, 16 Dec 2026 23:55:50 GMT</d:getlastmodified><d:resourcetype><d:collection/></d:resourcetype><d:getetag>&quot;6b2325067b97e&quot;</d:getetag><oc:fileid>7390</oc:fileid><oc:size>23</oc:size><nc:has-preview>false</nc:has-preview><d:displayname>Raven-Test</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><d:getcontentlength/><d:getcontenttype/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response><d:response><d:href>/remote.php/dav/files/tech@philflow.io/Raven-Test/hallo.txt</d:href><d:propstat><d:prop><d:getlastmodified>Wed, 16 Dec 2026 23:55:50 GMT</d:getlastmodified><d:getcontentlength>23</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><d:resourcetype/><d:getetag>&quot;031f1c506ced998a7dbcc77b6459ab23&quot;</d:getetag><oc:fileid>7391</oc:fileid><oc:size>23</oc:size><nc:has-preview>true</nc:has-preview><d:displayname>hallo.txt</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';
    const entries = filesDav.parseMultistatus(xml).map((resource) => filesDav.toEntry({ auth: auth.props, resource }));
    expect(entries).toEqual([
      { name: 'Raven-Test', path: '/Raven-Test', type: 'folder', size: 23, contentType: undefined, lastModified: '2026-12-16T23:55:50.000Z', etag: '6b2325067b97e', fileId: '7390', favorite: false, url: `${SERVER}/index.php/f/7390` },
      { name: 'hallo.txt', path: '/Raven-Test/hallo.txt', type: 'file', size: 23, contentType: 'text/plain', lastModified: '2026-12-16T23:55:50.000Z', etag: '031f1c506ced998a7dbcc77b6459ab23', fileId: '7391', favorite: false, url: `${SERVER}/index.php/f/7391` },
    ]);
  });

  it('handles CDATA, numeric entities, comments and self-closing tags with any prefix', () => {
    const xml = '<?xml version="1.0"?><!-- listing --><Q:multistatus xmlns:Q=\'DAV:\' xmlns:z="http://owncloud.org/ns"><Q:response><Q:href><![CDATA[/remote.php/dav/files/anna/a&b.txt]]></Q:href>'
      + '<Q:propstat><Q:prop><Q:resourcetype /><Q:getetag>&#x22;e&#49;&#x22;</Q:getetag><Q:getcontenttype>text/plain &amp; more &lt;x&gt; &apos;q&apos; &#1114112;</Q:getcontenttype><z:fileid>9</z:fileid></Q:prop><Q:status>HTTP/1.1 200 OK</Q:status></Q:propstat></Q:response></Q:multistatus>';
    const [resource] = filesDav.parseMultistatus(xml);
    expect(filesDav.toEntry({ auth: auth.props, resource })).toMatchObject({ name: 'a&b.txt', type: 'file', etag: 'e1', fileId: '9', contentType: "text/plain & more <x> 'q' &#1114112;" });
  });

  it('rejects hostile input in linear time instead of hanging', () => {
    const cases = ['<a'.repeat(4000), '<a'.repeat(8000), `<d:multistatus xmlns:d="DAV:">${'<a b="'.repeat(200_000)}`, garbage(5 * 1024 * 1024)];
    for (const xml of cases) {
      const started = performance.now();
      expect(() => filesDav.parseMultistatus(xml)).toThrow('not a WebDAV listing');
      expect(performance.now() - started).toBeLessThan(200);
    }
  });

  it('caps the listing answer before parsing it', async () => {
    mockFetch((request) => (isUser(request) ? userReply() : new Response(endlessXml(), { status: 207 })));
    await expect(run(listFolderAction, { folder: '/Raven-Test' })).rejects.toThrow('more than 20 MB');
  });

  it('reads the numeric file ID out of the OC-FileId header', () => {
    expect(filesDav.fileIdFromHeader('00007391octz3feaxbcz')).toBe('7391');
    expect(filesDav.fileIdFromHeader(undefined)).toBeUndefined();
  });
});

describe('list folder', () => {
  it('sends PROPFIND with depth 1 only and lists folders first without the folder itself', async () => {
    const requests = mockFetch((request) =>
      isUser(request)
        ? userReply()
        : reply({
          status: 207,
          body: listing([
            { href: `/remote.php/dav/files/${USER}/Raven-Test/`, folder: true, id: 1 },
            { href: `/remote.php/dav/files/${USER}/Raven-Test/b.txt`, id: 3, size: 4 },
            { href: `/remote.php/dav/files/${USER}/Raven-Test/Sub/`, folder: true, id: 2 },
          ]),
        }),
    );
    const result = await run(listFolderAction, { folder: '/Raven-Test' });
    expect(result).toMatchObject({
      path: '/Raven-Test',
      url: `${SERVER}/index.php/f/1`,
      count: 2,
      entries: [
        { name: 'Sub', path: '/Raven-Test/Sub', type: 'folder', fileId: '2' },
        { name: 'b.txt', path: '/Raven-Test/b.txt', type: 'file', size: 4, contentType: 'text/plain', lastModified: '2026-12-16T23:55:50.000Z', etag: 'e3', url: `${SERVER}/index.php/f/3` },
      ],
    });
    const dav = requests.filter((request) => !isUser(request));
    expect(dav.map((request) => [request.method, request.url.pathname, request.headers['depth']])).toEqual([['PROPFIND', `${DAV_ROOT}/Raven-Test`, '1']]);
    expect(String(dav[0].body)).toContain('<oc:fileid/>');
  });

  it('refuses ".." in the path before any call', async () => {
    const requests = mockFetch(() => userReply());
    await expect(run(listFolderAction, { folder: '/', subPath: '../etc' })).rejects.toThrow('".."');
    expect(requests).toHaveLength(0);
  });
});

describe('read file', () => {
  it('returns text content of a text file and only reads', async () => {
    const requests = mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'PROPFIND') {
        return reply({ status: 207, body: listing([{ href: `${DAV_ROOT}/Raven-Test/hallo.md`, id: 9, size: 11, type: 'text/markdown' }]) });
      }
      return reply({ body: '# Hallo Welt' });
    });
    const result = await run(readFileAction, { folder: '/Raven-Test', filePath: 'hallo.md' });
    expect(result).toMatchObject({ kind: 'text', content: '# Hallo Welt', truncated: false, fileId: '9', url: `${SERVER}/index.php/f/9` });
    expect(requests.filter((request) => !isUser(request)).map((request) => request.method)).toEqual(['PROPFIND', 'GET']);
  });

  it('asks only for the first megabyte of a large text file and says it was cut', async () => {
    const requests = mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'PROPFIND') {
        return reply({ status: 207, body: listing([{ href: `${DAV_ROOT}/big.log`, id: 5, size: 5_000_000, type: 'application/octet-stream' }]) });
      }
      return reply({ status: 206, body: 'x'.repeat(1024 * 1024) });
    });
    const result = await run(readFileAction, { filePath: 'big.log' });
    expect(result).toMatchObject({ kind: 'text', truncated: true, notice: expect.stringContaining('1 MB') });
    expect(requests.find((request) => request.method === 'GET' && !isUser(request))?.headers['range']).toBe('bytes=0-1048575');
  });

  it('hands a binary file to the file store', async () => {
    mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'PROPFIND') {
        return reply({ status: 207, body: listing([{ href: `${DAV_ROOT}/a.pdf`, id: 6, size: 3, type: 'application/pdf' }]) });
      }
      return reply({ body: 'PDF' });
    });
    const write = vi.fn(async () => 'file://stored/a.pdf');
    const result = await run(readFileAction, { filePath: 'a.pdf' }, { files: { write } });
    expect(result).toMatchObject({ kind: 'file', file: 'file://stored/a.pdf', name: 'a.pdf' });
    expect(write).toHaveBeenCalledWith({ fileName: 'a.pdf', data: Buffer.from('PDF') });
  });

  it('stops reading a binary file of unknown size once it passes 100 MB and refuses it', async () => {
    const chunk = new Uint8Array(4 * 1024 * 1024);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const unknownSize = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:response><d:href>${DAV_ROOT}/a.bin</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontenttype>application/octet-stream</d:getcontenttype><oc:fileid>8</oc:fileid></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
    mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      return request.method === 'PROPFIND' ? reply({ status: 207, body: unknownSize }) : new Response(endless, { status: 200 });
    });
    const write = vi.fn(async () => 'file://never');
    await expect(run(readFileAction, { filePath: 'a.bin' }, { files: { write } })).rejects.toThrow('larger than 100 MB');
    expect(write).not.toHaveBeenCalled();
    expect(pulled).toBeLessThan(30);
  });

  it('says clearly when the file does not exist', async () => {
    mockFetch((request) => (isUser(request) ? userReply() : reply({ status: 404, body: '' })));
    await expect(run(readFileAction, { filePath: 'missing.txt' })).rejects.toThrow('There is no file at /missing.txt');
  });

  it('recognises text by content type or extension', () => {
    expect(filesApi.isTextual({ contentType: 'application/json', name: 'x' })).toBe(true);
    expect(filesApi.isTextual({ contentType: 'application/octet-stream', name: 'notes.CSV' })).toBe(true);
    expect(filesApi.isTextual({ contentType: 'image/png', name: 'a.png' })).toBe(false);
  });
});

describe('upload file', () => {
  it('refuses when the name is taken and Overwrite is off, without uploading', async () => {
    const requests = mockFetch((request) =>
      isUser(request) ? userReply() : reply({ status: 207, body: listing([{ href: `${DAV_ROOT}/Raven-Test/a.txt`, id: 4 }]) }),
    );
    await expect(run(uploadFileAction, { folder: '/Raven-Test', fileName: 'a.txt', text: 'hi' })).rejects.toThrow('already exists. Turn on Overwrite');
    expect(requests.some((request) => request.method === 'PUT')).toBe(false);
  });

  it('uploads small content with one PUT guarded by If-None-Match and returns the file ID', async () => {
    const requests = mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'PROPFIND') {
        return reply({ status: 404, body: '' });
      }
      return reply({ status: 201, headers: { 'OC-FileId': '00000077instance' } });
    });
    const result = await run(uploadFileAction, { folder: '/Raven-Test', subPath: 'Sub', fileName: 'note.txt', text: 'Hallo' });
    expect(result).toEqual({ name: 'note.txt', path: '/Raven-Test/Sub/note.txt', size: 5, fileId: '77', url: `${SERVER}/index.php/f/77`, replaced: false, chunked: false });
    const put = requests.find((request) => request.method === 'PUT');
    expect(put?.url.pathname).toBe(`${DAV_ROOT}/Raven-Test/Sub/note.txt`);
    expect(put?.headers['if-none-match']).toBe('*');
    expect(String(put?.body)).toBe('Hallo');
  });

  it('turns a race-lost 412 into the clear already-exists message', async () => {
    mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      return request.method === 'PROPFIND' ? reply({ status: 404, body: '' }) : reply({ status: 412, body: '' });
    });
    await expect(run(uploadFileAction, { fileName: 'a.txt', text: 'x' })).rejects.toThrow('already exists');
  });

  it('uploads more than 10 MB in numbered chunks and assembles them with MOVE', async () => {
    const size = 21 * 1024 * 1024;
    const requests = mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'PROPFIND') {
        return reply({ status: 404, body: '' });
      }
      if (request.method === 'MOVE') {
        return reply({ status: 201, headers: { 'OC-FileId': '00000088x' } });
      }
      return reply({ status: 201 });
    });
    const file = { filename: 'big.bin', data: Buffer.alloc(size, 1) };
    const result = await run(uploadFileAction, { folder: '/Raven-Test', fileName: 'big.bin', file, overwrite: true });
    expect(result).toMatchObject({ name: 'big.bin', size, fileId: '88', chunked: true });
    const dav = requests.filter((request) => !isUser(request) && request.method !== 'PROPFIND');
    expect(dav.map((request) => request.method)).toEqual(['MKCOL', 'PUT', 'PUT', 'PUT', 'MOVE']);
    const uploadDir = dav[0].url.pathname;
    expect(uploadDir).toMatch(new RegExp(`^/remote.php/dav/uploads/${encodeURIComponent(USER)}/raven-`));
    expect(dav.slice(1, 4).map((request) => request.url.pathname)).toEqual([`${uploadDir}/00001`, `${uploadDir}/00002`, `${uploadDir}/00003`]);
    expect(dav.slice(1, 4).map((request) => Buffer.byteLength(request.body instanceof Uint8Array ? request.body : ''))).toEqual([10485760, 10485760, 1048576]);
    expect(dav[4].url.pathname).toBe(`${uploadDir}/.file`);
    for (const request of dav) {
      expect(request.headers['destination']).toBe(`${SERVER}${DAV_ROOT}/Raven-Test/big.bin`);
    }
    expect(dav[4].headers['oc-total-length']).toBe(String(size));
    expect(dav[4].headers['overwrite']).toBe('T');
  });

  it('cleans up its own upload folder when a chunk fails', async () => {
    const requests = mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'PROPFIND') {
        return reply({ status: 404, body: '' });
      }
      if (request.method === 'PUT') {
        return reply({ status: 507, body: '' });
      }
      return reply({ status: 201 });
    });
    await expect(run(uploadFileAction, { file: { filename: 'big.bin', data: Buffer.alloc(11 * 1024 * 1024) } })).rejects.toThrow('507');
    const deleted = requests.filter((request) => request.method === 'DELETE');
    expect(deleted).toHaveLength(1);
    expect(deleted[0].url.pathname).toMatch(/^\/remote.php\/dav\/uploads\//);
  });

  function assembly({ move, landedSize }: { move: () => Response; landedSize: number | undefined }) {
    let moved = false;
    return mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'PROPFIND') {
        return moved && landedSize !== undefined
          ? reply({ status: 207, body: listing([{ href: `${DAV_ROOT}/big.bin`, id: 91, size: landedSize, type: 'application/octet-stream' }]) })
          : reply({ status: 404, body: '' });
      }
      if (request.method === 'MOVE') {
        moved = true;
        return move();
      }
      return reply({ status: 201 });
    });
  }
  const BIG = 11 * 1024 * 1024;

  it('reports success when MOVE fails but the assembled file is there with the expected size', async () => {
    const requests = assembly({ move: () => reply({ status: 504, body: '' }), landedSize: BIG });
    const result = await run(uploadFileAction, { file: { filename: 'big.bin', data: Buffer.alloc(BIG) } });
    expect(result).toMatchObject({ fileId: '91', chunked: true });
    expect(requests.some((request) => request.method === 'DELETE')).toBe(false);
  });

  it('cleans up and reports the MOVE error when the file did not arrive complete', async () => {
    const requests = assembly({ move: () => reply({ status: 504, body: '' }), landedSize: 1024 });
    await expect(run(uploadFileAction, { file: { filename: 'big.bin', data: Buffer.alloc(BIG) } })).rejects.toThrow('(504)');
    expect(requests.filter((request) => request.method === 'DELETE')).toHaveLength(1);
  });

  it('sends nothing more after the login is refused during MOVE', async () => {
    const requests = assembly({ move: () => reply({ status: 401, body: '' }), landedSize: BIG });
    await expect(run(uploadFileAction, { file: { filename: 'big.bin', data: Buffer.alloc(BIG) } })).rejects.toThrow('(401)');
    expect(requests.map((request) => request.method).slice(-1)).toEqual(['MOVE']);
  });

  it('wants exactly one of file and text, and a single file name', async () => {
    mockFetch(() => userReply());
    await expect(run(uploadFileAction, { fileName: 'a.txt' })).rejects.toThrow('Set File or Text');
    await expect(run(uploadFileAction, { fileName: 'a.txt', text: 'x', file: { filename: 'b', data: Buffer.from('y') } })).rejects.toThrow('not both');
    await expect(run(uploadFileAction, { fileName: 'a/b.txt', text: 'x' })).rejects.toThrow('single name');
  });

  it('wants an explicit file name before it replaces anything, and falls back to the attachment name otherwise', async () => {
    const requests = mockFetch((request) => (isUser(request) ? userReply() : request.method === 'PROPFIND' ? reply({ status: 404, body: '' }) : reply({ status: 201, headers: { 'OC-FileId': '5' } })));
    const attachment = { filename: 'scan.pdf', data: Buffer.from('PDF') };
    await expect(run(uploadFileAction, { folder: '/Raven-Test', file: attachment, overwrite: true })).rejects.toThrow('Overwrite is on, so enter the File Name');
    await expect(run(uploadFileAction, { folder: '/Raven-Test', fileName: '  ', file: attachment, overwrite: true })).rejects.toThrow('Overwrite is on');
    expect(requests).toHaveLength(0);
    await expect(run(uploadFileAction, { folder: '/Raven-Test', file: attachment })).resolves.toMatchObject({ name: 'scan.pdf', path: '/Raven-Test/scan.pdf' });
  });
});

describe('create folder', () => {
  it('creates missing parents one by one and treats 405 as already there', async () => {
    const requests = mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      if (request.method === 'MKCOL') {
        return request.url.pathname.endsWith('/Raven-Test') ? reply({ status: 405, body: '' }) : reply({ status: 201 });
      }
      return reply({ status: 207, body: listing([{ href: `${DAV_ROOT}/Raven-Test/A/B/`, folder: true, id: 12 }]) });
    });
    const result = await run(createFolderAction, { folder: '/Raven-Test', name: 'A/B' });
    expect(result).toMatchObject({ path: '/Raven-Test/A/B', type: 'folder', created: true, fileId: '12', url: `${SERVER}/index.php/f/12` });
    expect(requests.filter((request) => request.method === 'MKCOL').map((request) => request.url.pathname)).toEqual([
      `${DAV_ROOT}/Raven-Test`, `${DAV_ROOT}/Raven-Test/A`, `${DAV_ROOT}/Raven-Test/A/B`,
    ]);
  });

  it('reports an existing folder as not created instead of failing', async () => {
    mockFetch((request) => {
      if (isUser(request)) {
        return userReply();
      }
      return request.method === 'MKCOL' ? reply({ status: 405, body: '' }) : reply({ status: 207, body: listing([{ href: `${DAV_ROOT}/Raven-Test/`, folder: true, id: 1 }]) });
    });
    await expect(run(createFolderAction, { name: 'Raven-Test', createParents: false })).resolves.toMatchObject({ created: false, path: '/Raven-Test' });
  });

  it('explains a missing parent when parents are not created', async () => {
    mockFetch((request) => (isUser(request) ? userReply() : reply({ status: 409, body: '' })));
    await expect(run(createFolderAction, { name: 'X/Y', createParents: false })).rejects.toThrow('Create Missing Parent Folders');
  });
});

describe('create share link', () => {
  it('creates a read-only public link with an expiration in days', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-17T10:00:00Z'), toFake: ['Date'] });
    const requests = mockFetch(() =>
      reply({ body: ocsBody({ id: 501, token: 'AbC123', url: `${SERVER}/index.php/s/AbC123`, expiration: '2026-12-24 00:00:00', path: '/Raven-Test/hallo.txt', permissions: 17 }) }),
    );
    const result = await run(createShareLinkAction, { folder: '/Raven-Test', itemPath: 'hallo.txt', expiresInDays: 7 });
    vi.useRealTimers();
    expect(result).toEqual({
      id: '501', url: `${SERVER}/index.php/s/AbC123`, token: 'AbC123', path: '/Raven-Test/hallo.txt', expiration: '2026-12-24 00:00:00', passwordProtected: false, permissions: 17, readOnly: true,
    });
    expect(requests[0].method).toBe('POST');
    expect(requests[0].url.pathname).toBe('/ocs/v2.php/apps/files_sharing/api/v1/shares');
    expect(JSON.parse(String(requests[0].body))).toEqual({ path: '/Raven-Test/hallo.txt', shareType: 3, permissions: 1, expireDate: '2026-12-24' });
  });

  it.each([
    [15, 'allow changing, adding or deleting files'],
    [31, 'allow changing, adding or deleting files'],
    [16, 'unexpected permissions 16'],
    [undefined, 'unknown permissions'],
  ])('reports a link created with permissions %s, names the share and deletes nothing', async (permissions, reason) => {
    const requests = mockFetch(() => reply({ body: ocsBody({ id: 777, token: 't', url: 'u', permissions }) }));
    const error = await run(createShareLinkAction, { folder: '/Raven-Test', itemPath: 'hallo.txt' }).catch((caught: unknown) => caught);
    expect(String(error)).toContain(reason);
    expect(String(error)).toContain('share 777');
    expect(requests.map((request) => request.method)).toEqual(['POST']);
  });

  it('takes the day of a chosen date and refuses date plus days', () => {
    expect(filesApi.expirationDate({ expireDate: '2027-01-31T00:00:00+01:00', expiresInDays: undefined, now: new Date() })).toBe('2027-01-31');
    expect(() => filesApi.expirationDate({ expireDate: '2027-01-31', expiresInDays: 3, now: new Date() })).toThrow('not both');
    expect(() => filesApi.expirationDate({ expireDate: undefined, expiresInDays: 0, now: new Date() })).toThrow('at least 1');
  });

  it.each([
    ['2027-01-31', '2027-01-31'],
    ['2027-01-30T23:00:00.000Z', '2027-01-31'],
    ['2027-07-31T22:30:00Z', '2027-08-01'],
    ['2027-01-31T23:59:00-05:00', '2027-02-01'],
    ['2027-01-31T10:00', '2027-01-31'],
  ])('reads the expiration %s as the German calendar day %s', (input, day) => {
    expect(filesApi.expirationDate({ expireDate: input, expiresInDays: undefined, now: new Date() })).toBe(day);
  });

  it('rejects an expiration that is not a real day', () => {
    expect(() => filesApi.expirationDate({ expireDate: '2027-02-30', expiresInDays: undefined, now: new Date() })).toThrow('such as 2027-01-31');
    expect(() => filesApi.expirationDate({ expireDate: 'next friday', expiresInDays: undefined, now: new Date() })).toThrow('such as 2027-01-31');
  });

  it('counts days from today in German time, also shortly before midnight UTC', () => {
    expect(filesApi.expirationDate({ expireDate: undefined, expiresInDays: 7, now: new Date('2026-12-17T23:30:00Z') })).toBe('2026-12-25');
  });

  it('refuses to share the whole account', async () => {
    const requests = mockFetch(() => reply({ body: ocsBody({}) }));
    await expect(run(createShareLinkAction, {})).rejects.toThrow('not the whole account');
    expect(requests).toHaveLength(0);
  });
});

describe('new file in folder', () => {
  function folderWith(ids: number[]) {
    return (request: RecordedRequest) =>
      isUser(request)
        ? userReply()
        : reply({
          status: 207,
          body: listing([
            { href: `${DAV_ROOT}/Inbox/`, folder: true, id: 1 },
            { href: `${DAV_ROOT}/Inbox/Sub/`, folder: true, id: 2 },
            ...ids.map((id) => ({ href: `${DAV_ROOT}/Inbox/f${id}.txt`, id, modified: new Date(Date.UTC(2026, 11, 1, 0, id)).toUTCString() })),
          ]),
        });
  }

  it('remembers the current files on enable and then emits only files that newly appear, with id', async () => {
    const store = memoryStore();
    mockFetch(folderWith([10, 11]));
    await newFileInFolderTrigger.onEnable({ auth, propsValue: { folder: '/Inbox' }, store } as never);
    expect(await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never)).toEqual([]);
    mockFetch(folderWith([11, 13, 12]));
    const fresh = await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never);
    expect(fresh).toMatchObject([{ id: '12', name: 'f12.txt' }, { id: '13', name: 'f13.txt' }]);
    expect(await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never)).toEqual([]);
  });

  it('fires for a file moved in with an old file ID while the folder is small enough to remember every file', async () => {
    const store = memoryStore();
    await store.put('nextcloud_user_id', USER);
    await store.put('nextcloud_new_file_in_folder', { known: ['200', '150'], floor: null });
    mockFetch(folderWith([5, 150, 200]));
    expect(await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never)).toMatchObject([{ id: '5' }]);
  });

  it('does not re-fire files below the water mark of a folder with more files than it remembers', async () => {
    const store = memoryStore();
    await store.put('nextcloud_user_id', USER);
    await store.put('nextcloud_new_file_in_folder', { known: ['200', '150'], floor: 150 });
    mockFetch(folderWith([50, 120, 150, 160, 200, 300]));
    const fresh = await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never);
    expect(fresh).toMatchObject([{ id: '160' }, { id: '300' }]);
    expect(store.values.get('nextcloud_new_file_in_folder')).toEqual({ known: ['300', '200', '160', '150', '120', '50'], floor: null });
  });

  it('derives a water mark from a full state written before the mark existed', async () => {
    const store = memoryStore();
    await store.put('nextcloud_user_id', USER);
    await store.put('nextcloud_new_file_in_folder', { known: Array.from({ length: 10000 }, (_, index) => String(20000 - index)) });
    mockFetch(folderWith([7, 20001]));
    expect(await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never)).toMatchObject([{ id: '20001' }]);
  });

  it('only sends PROPFIND requests', async () => {
    const requests = mockFetch(folderWith([1]));
    await newFileInFolderTrigger.test({ auth, propsValue: { folder: '/Inbox' }, store: memoryStore() } as never);
    expect(requests.filter((request) => !isUser(request)).map((request) => request.method)).toEqual(['PROPFIND']);
  });
});
