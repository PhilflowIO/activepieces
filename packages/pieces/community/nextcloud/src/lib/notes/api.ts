import { isNil } from '@activepieces/pieces-framework';
import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';

export const notesApi = {
  requireNotes,
  list,
  get,
  create,
  appendText,
  noteId,
  summarize,
  noteUrl,
};

async function requireNotes(auth: NextcloudAuthProps): Promise<void> {
  await nextcloudClient.requireApp({ auth, capability: 'notes', appName: 'Notes' });
}

async function list({ auth, category }: { auth: NextcloudAuthProps; category?: string }): Promise<Note[]> {
  const response = await nextcloudClient.rest({
    auth,
    method: 'GET',
    path: API,
    query: { exclude: 'content', category: isNil(category) || category === '' ? undefined : category },
  });
  return (Array.isArray(response.body) ? response.body : [])
    .map((entry) => parseNote(entry))
    .filter((note): note is Note => !isNil(note))
    .sort((a, b) => b.modified - a.modified);
}

async function get({ auth, id }: { auth: NextcloudAuthProps; id: number }): Promise<{ note: LoadedNote; etag: string }> {
  const response = await nextcloudClient.rest({ auth, method: 'GET', path: `${API}/${id}` });
  const note = requireNote(response.body);
  const header = response.headers['etag'];
  const etag = !isNil(header) && header.length > 0 ? header : `"${note.etag}"`;
  return { note, etag };
}

async function create({ auth, title, content, category }: { auth: NextcloudAuthProps; title: string; content: string; category: string }): Promise<Note> {
  const response = await nextcloudClient.rest({ auth, method: 'POST', path: API, body: { title, content, category } });
  return requireNote(response.body);
}

async function appendText({ auth, id, text, separator }: { auth: NextcloudAuthProps; id: number; text: string; separator: string }): Promise<{ note: Note; attempts: number }> {
  const first = await tryAppend({ auth, id, text, separator });
  if (!isNil(first)) {
    return { note: first, attempts: 1 };
  }
  const second = await tryAppend({ auth, id, text, separator });
  if (!isNil(second)) {
    return { note: second, attempts: 2 };
  }
  throw new NextcloudApiError({ status: 412, message: 'The note was changed by someone else twice while the text was being added. Nothing was added; try again.' });
}

function noteId(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new NextcloudApiError({ status: 0, message: 'Select a note; the note ID must be a positive whole number.' });
  }
  return parsed;
}

function summarize({ auth, note, withContent }: { auth: NextcloudAuthProps; note: Note; withContent: boolean }): NoteSummary {
  return {
    id: note.id,
    title: note.title,
    category: note.category,
    favorite: note.favorite,
    readonly: note.readonly,
    modified: note.modified > 0 ? new Date(note.modified * 1000).toISOString() : null,
    ...(withContent && !isNil(note.content) ? { content: note.content } : {}),
    url: noteUrl({ auth, id: note.id }),
  };
}

function noteUrl({ auth, id }: { auth: NextcloudAuthProps; id: number }): string {
  return nextcloudClient.webUrl({ auth, path: `/index.php/apps/notes/note/${id}` });
}

async function tryAppend({ auth, id, text, separator }: { auth: NextcloudAuthProps; id: number; text: string; separator: string }): Promise<Note | undefined> {
  const { note, etag } = await get({ auth, id });
  if (note.readonly) {
    throw new NextcloudApiError({ status: 403, message: `The note "${note.title}" is read-only for you.` });
  }
  const content = note.content.length === 0 ? text : `${note.content.replace(/\n+$/, '')}${separator}${text}`;
  try {
    const response = await nextcloudClient.rest({ auth, method: 'PUT', path: `${API}/${id}`, body: { content }, headers: { 'If-Match': etag } });
    return requireNote(response.body);
  } catch (error) {
    if (error instanceof NextcloudApiError && error.status === 412) {
      return undefined;
    }
    throw error;
  }
}

function requireNote(value: unknown): LoadedNote {
  const note = parseNote(value);
  if (isNil(note)) {
    throw new NextcloudApiError({ status: 0, message: 'Notes answered with something that is not a note. Check that the Notes app is up to date.' });
  }
  if (isNil(note.content)) {
    throw new NextcloudApiError({ status: 0, message: 'Notes answered without the text of the note, so nothing was changed. Check that the Notes app is up to date.' });
  }
  return { ...note, content: note.content };
}

function parseNote(value: unknown): Note | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = Object.fromEntries(Object.entries(value));
  if (typeof record['id'] !== 'number') {
    return undefined;
  }
  return {
    id: record['id'],
    title: typeof record['title'] === 'string' ? record['title'] : '',
    category: typeof record['category'] === 'string' ? record['category'] : '',
    content: typeof record['content'] === 'string' ? record['content'] : undefined,
    favorite: record['favorite'] === true,
    readonly: record['readonly'] === true,
    modified: typeof record['modified'] === 'number' ? record['modified'] : 0,
    etag: typeof record['etag'] === 'string' ? record['etag'] : '',
  };
}

const API = '/index.php/apps/notes/api/v1/notes';

export type Note = {
  id: number;
  title: string;
  category: string;
  content: string | undefined;
  favorite: boolean;
  readonly: boolean;
  modified: number;
  etag: string;
};

export type LoadedNote = Note & { content: string };

export type NoteSummary = {
  id: number;
  title: string;
  category: string;
  favorite: boolean;
  readonly: boolean;
  modified: string | null;
  content?: string;
  url: string;
};
