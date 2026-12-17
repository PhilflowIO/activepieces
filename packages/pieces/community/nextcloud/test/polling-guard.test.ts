import { afterEach, describe, expect, it, vi } from 'vitest';
import { newDeckCardTrigger } from '../src/lib/deck/triggers/new-deck-card';
import { newFileInFolderTrigger } from '../src/lib/files/triggers/new-file-in-folder';
import { newTalkMessageTrigger } from '../src/lib/talk/triggers/new-talk-message';
import { auth, mockFetch, ocsBody, reply } from './helpers';

const USER = 'tech@philflow.io';
const DAV_ROOT = `/remote.php/dav/files/${encodeURIComponent(USER)}`;
const EMPTY_FOLDER = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:response><d:href>${DAV_ROOT}/Inbox/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><oc:fileid>1</oc:fileid></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;

afterEach(() => {
  vi.unstubAllGlobals();
});

function memoryStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    data,
    get: async (key: string) => data.get(key) ?? null,
    put: async (key: string, value: unknown) => {
      data.set(key, value);
      return value;
    },
    delete: async (key: string) => {
      data.delete(key);
    },
  };
}

function healthy(request: { url: URL }): Response {
  const path = request.url.pathname;
  if (path.endsWith('/cloud/user')) {
    return reply({ body: ocsBody({ id: USER }) });
  }
  if (path.endsWith('/cloud/capabilities')) {
    return reply({ body: ocsBody({ capabilities: { deck: {}, spreed: {} } }) });
  }
  if (path.includes('/apps/deck/')) {
    return reply({ body: '[]' });
  }
  if (path.includes('/remote.php/dav/')) {
    return reply({ status: 207, body: EMPTY_FOLDER });
  }
  return reply({ body: ocsBody([]) });
}

const CASES = [
  { name: 'new_deck_card', trigger: newDeckCardTrigger, propsValue: { board: 27 }, state: { new_deck_card_state: { highestId: 1 } } },
  { name: 'new_talk_message', trigger: newTalkMessageTrigger, propsValue: { conversation: 'abc123', ignoreOwnMessages: false }, state: { new_talk_message_state: { highestId: 1 } } },
  { name: 'new_file_in_folder', trigger: newFileInFolderTrigger, propsValue: { folder: '/Inbox' }, state: { nextcloud_new_file_in_folder: { known: [] } } },
];

describe.each(CASES)('$name after a refused app password', ({ trigger, propsValue, state }) => {
  it('sends no request on the next poll and says how to recover', async () => {
    const store = memoryStore(state);
    const refused = mockFetch(() => reply({ status: 401, body: '' }));
    await expect(trigger.run({ auth, propsValue, store } as never)).rejects.toThrow('(401)');
    expect(refused).toHaveLength(1);
    expect(store.data.get('nextcloud_auth_refused')).toEqual({ refusedAt: expect.any(String) });

    const next = mockFetch(() => reply({ status: 401, body: '' }));
    await expect(trigger.run({ auth, propsValue, store } as never)).rejects.toThrow('Nextcloud refused the app password at');
    await expect(trigger.run({ auth, propsValue, store } as never)).rejects.toThrow('turn the flow off and on again');
    expect(next).toHaveLength(0);
  });

  it('polls again once the trigger is enabled again', async () => {
    const store = memoryStore({ ...state, nextcloud_auth_refused: { refusedAt: '2026-12-17T08:00:00.000Z' } });
    const requests = mockFetch(healthy);
    await trigger.onEnable({ auth, propsValue, store, isRepublish: false } as never);
    expect(store.data.has('nextcloud_auth_refused')).toBe(false);
    await expect(trigger.run({ auth, propsValue, store } as never)).resolves.toEqual([]);
    expect(requests.length).toBeGreaterThan(0);
  });
});

describe('user ID of a polling trigger', () => {
  it('is fetched on enable and reused by every poll', async () => {
    const store = memoryStore();
    const requests = mockFetch(healthy);
    await newFileInFolderTrigger.onEnable({ auth, propsValue: { folder: '/Inbox' }, store, isRepublish: false } as never);
    expect(store.data.get('nextcloud_user_id')).toBe(USER);
    const afterEnable = requests.length;
    await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never);
    await newFileInFolderTrigger.run({ auth, propsValue: { folder: '/Inbox' }, store } as never);
    expect(requests.slice(afterEnable).map((request) => request.method)).toEqual(['PROPFIND', 'PROPFIND']);
  });
});

describe.each(CASES.filter((entry) => entry.name !== 'new_file_in_folder'))('$name on republish', ({ trigger, propsValue, state }) => {
  it('keeps the stored position instead of skipping messages or cards that arrived meanwhile', async () => {
    const store = memoryStore(state);
    const requests = mockFetch(healthy);
    await trigger.onEnable({ auth, propsValue, store, isRepublish: true } as never);
    expect(Object.fromEntries(store.data)).toEqual(state);
    expect(requests.filter((request) => !request.url.pathname.endsWith('/cloud/user'))).toHaveLength(0);
  });
});
