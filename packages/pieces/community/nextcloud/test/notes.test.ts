import { afterEach, describe, expect, it, vi } from 'vitest';
import { notesActions, notesTriggers } from '../src/lib/notes';
import { appendToNoteAction } from '../src/lib/notes/actions/append-to-note';
import { createNoteAction } from '../src/lib/notes/actions/create-note';
import { listNotesAction } from '../src/lib/notes/actions/list-notes';
import { RecordedRequest, SERVER, mockFetch, ocsBody, reply, run } from './helpers';

const NOTES = '/index.php/apps/notes/api/v1/notes';
const CAPS = ocsBody({ capabilities: { notes: { api_version: ['0.2', '1.3', '1.4'], version: '6.1.2' } } });

function note(id: number, extra: Record<string, unknown> = {}) {
  return { id, title: `Note ${id}`, category: '', favorite: false, readonly: false, modified: 1797465420, etag: `etag-${id}`, content: 'First line', ...extra };
}

function route(handler: (request: RecordedRequest) => Response) {
  return mockFetch((request) => (request.url.pathname === '/ocs/v2.php/cloud/capabilities' ? reply({ body: CAPS }) : handler(request)));
}

function json(value: unknown, headers: Record<string, string> = {}): Response {
  return reply({ body: JSON.stringify(value), headers });
}

function puts(requests: RecordedRequest[]) {
  return requests.filter((request) => request.method === 'PUT');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('notes area', () => {
  it('offers one read and two writes and no trigger', () => {
    expect(Object.fromEntries(notesActions.map((action) => [action.name, action.classification]))).toEqual({
      list_notes: 'READ',
      create_note: 'WRITE',
      append_to_note: 'WRITE',
    });
    expect(notesTriggers).toEqual([]);
    for (const action of notesActions) {
      expect(action.audience).toBe('both');
      expect(action.description.startsWith('Read-only')).toBe(action.classification === 'READ');
    }
  });
});

describe('list_notes', () => {
  it('reads without content, newest first, limited and linked', async () => {
    const requests = route(() => json([note(1, { modified: 100 }), note(2, { modified: 300, category: 'Work' }), note(3, { modified: 200 })]));
    const result = await run(listNotesAction, { category: ' Work ', limit: 2 });
    const list = requests.find((request) => request.url.pathname === NOTES);
    expect(list?.method).toBe('GET');
    expect(list?.url.searchParams.get('exclude')).toBe('content');
    expect(list?.url.searchParams.get('category')).toBe('Work');
    expect(result).toEqual({
      total: 3,
      notes: [
        { id: 2, title: 'Note 2', category: 'Work', favorite: false, readonly: false, modified: '1970-01-01T00:05:00.000Z', url: `${SERVER}/index.php/apps/notes/note/2` },
        { id: 3, title: 'Note 3', category: '', favorite: false, readonly: false, modified: '1970-01-01T00:03:20.000Z', url: `${SERVER}/index.php/apps/notes/note/3` },
      ],
    });
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('names the missing Notes app clearly', async () => {
    mockFetch(() => reply({ body: ocsBody({ capabilities: {} }) }));
    await expect(run(listNotesAction, {})).rejects.toThrow('The Notes app is not installed');
  });
});

describe('create_note', () => {
  it('posts title, content and category and returns the note with a link', async () => {
    const requests = route((request) => json({ ...note(7392), ...JSON.parse(String(request.body)) }));
    const result = await run(createNoteAction, { title: ' Raven-Test ', content: 'Hello', category: 'Ideas' });
    expect(JSON.parse(String(requests.find((request) => request.method === 'POST')?.body))).toEqual({ title: 'Raven-Test', content: 'Hello', category: 'Ideas' });
    expect(result).toMatchObject({ id: 7392, title: 'Raven-Test', content: 'Hello', url: `${SERVER}/index.php/apps/notes/note/7392` });
  });

  it('refuses an empty title', async () => {
    route(() => json({}));
    await expect(run(createNoteAction, { title: '  ' })).rejects.toThrow('needs a title');
  });
});

describe('append_to_note', () => {
  it('writes back with If-Match from the ETag header', async () => {
    const requests = route((request) =>
      request.method === 'GET' ? json(note(5, { content: 'First line\n' }), { ETag: '"abc"' }) : json(note(5, { content: JSON.parse(String(request.body)).content })),
    );
    const result = await run(appendToNoteAction, { note: 5, text: ' Second ' });
    const [put] = puts(requests);
    expect(put?.headers['if-match']).toBe('"abc"');
    expect(JSON.parse(String(put?.body))).toEqual({ content: 'First line\n\nSecond' });
    expect(result).toMatchObject({ id: 5, content: 'First line\n\nSecond', attempts: 1 });
  });

  it('rereads once after a conflict and writes onto the new text', async () => {
    let reads = 0;
    const requests = route((request) => {
      if (request.method === 'GET') {
        reads += 1;
        return json(note(5, { content: reads === 1 ? 'Old' : 'Changed', etag: `v${reads}` }), { ETag: `"v${reads}"` });
      }
      return request.headers['if-match'] === '"v1"' ? reply({ status: 412, body: JSON.stringify(note(5)) }) : json(note(5, { content: JSON.parse(String(request.body)).content }));
    });
    const result = await run(appendToNoteAction, { note: 5, text: 'Added', separator: 'new_line' });
    expect(puts(requests).map((request) => request.headers['if-match'])).toEqual(['"v1"', '"v2"']);
    expect(result).toMatchObject({ content: 'Changed\nAdded', attempts: 2 });
  });

  it('gives up after the second conflict without a third write', async () => {
    const requests = route((request) => (request.method === 'GET' ? json(note(5), { ETag: '"x"' }) : reply({ status: 412, body: '{}' })));
    await expect(run(appendToNoteAction, { note: 5, text: 'Added' })).rejects.toThrow('changed by someone else twice');
    expect(puts(requests)).toHaveLength(2);
  });

  it('refuses to append when Nextcloud leaves out the note text instead of overwriting it', async () => {
    const withoutContent: Record<string, unknown> = { ...note(5) };
    delete withoutContent['content'];
    const requests = route(() => json(withoutContent));
    await expect(run(appendToNoteAction, { note: 5, text: 'Added' })).rejects.toThrow('without the text of the note');
    expect(puts(requests)).toHaveLength(0);
  });

  it('falls back to the etag attribute and refuses read-only notes', async () => {
    const requests = route((request) => (request.method === 'GET' ? json(note(5, { content: '' })) : json(note(5, { content: 'Added' }))));
    await run(appendToNoteAction, { note: 5, text: 'Added' });
    const [put] = puts(requests);
    expect(put?.headers['if-match']).toBe('"etag-5"');
    expect(JSON.parse(String(put?.body))).toEqual({ content: 'Added' });
    vi.unstubAllGlobals();
    route(() => json(note(6, { readonly: true })));
    await expect(run(appendToNoteAction, { note: 6, text: 'x' })).rejects.toThrow('read-only');
  });

  it('does not retry on other errors', async () => {
    const requests = route((request) => (request.method === 'GET' ? json(note(5)) : reply({ status: 423, body: '{}' })));
    await expect(run(appendToNoteAction, { note: 5, text: 'x' })).rejects.toThrow('423');
    expect(puts(requests)).toHaveLength(1);
  });
});
