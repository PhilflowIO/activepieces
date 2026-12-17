import { Store, isNil } from '@activepieces/pieces-framework';
import { NextcloudAuthProps, nextcloudClient } from '../common/client';
import { pollingGuard } from '../common/polling-guard';
import { values } from '../common/values';
import { FileEntry, filesDav } from './dav';

export const newFilePolling = {
  onEnable,
  poll,
  test,
};

async function onEnable({ auth, path, store, isRepublish }: { auth: NextcloudAuthProps; path: string; store: Store; isRepublish: boolean | undefined }): Promise<void> {
  await pollingGuard.reset({ store });
  await pollingGuard.guarded({
    store,
    request: async () => {
      const user = await pollingGuard.userId({ auth, store, refresh: true });
      if (isRepublish && !isNil(await store.get<unknown>(STATE_KEY))) {
        return;
      }
      const current = await currentFiles({ auth, user, path });
      await store.put(STATE_KEY, snapshot(current));
    },
  });
}

async function poll({ auth, path, store }: { auth: NextcloudAuthProps; path: string; store: Store }): Promise<NewFile[]> {
  return pollingGuard.guarded({
    store,
    request: async () => {
      const user = await pollingGuard.userId({ auth, store, refresh: false });
      const current = await currentFiles({ auth, user, path });
      const state = parseState(await store.get<unknown>(STATE_KEY));
      await store.put(STATE_KEY, snapshot(current));
      if (isNil(state)) {
        return [];
      }
      const known = new Set(state.known);
      return current
        .filter((entry) => isNew({ id: entry.id, known, floor: state.floor }))
        .sort((left, right) => (left.lastModified ?? '').localeCompare(right.lastModified ?? ''));
    },
  });
}

async function test({ auth, path }: { auth: NextcloudAuthProps; path: string }): Promise<NewFile[]> {
  const user = await nextcloudClient.userId(auth);
  const current = await currentFiles({ auth, user, path });
  return current
    .sort((left, right) => (right.lastModified ?? '').localeCompare(left.lastModified ?? ''))
    .slice(0, TEST_ITEMS);
}

async function currentFiles({ auth, user, path }: { auth: NextcloudAuthProps; user: string; path: string }): Promise<NewFile[]> {
  const listing = await filesDav.list({ auth, user, path });
  return listing.entries.flatMap((entry) => (entry.type === 'file' && !isNil(entry.fileId) ? [{ id: entry.fileId, ...entry }] : []));
}

function snapshot(files: NewFile[]): PollingState {
  const ids = files.map((file) => file.id).sort((left, right) => Number(right) - Number(left));
  const known = ids.slice(0, MAX_KNOWN);
  return { known, floor: ids.length > MAX_KNOWN ? Number(known[known.length - 1]) : null };
}

function isNew({ id, known, floor }: { id: string; known: Set<string>; floor: number | null }): boolean {
  return !known.has(id) && (isNil(floor) || Number(id) > floor);
}

function parseState(value: unknown): PollingState | undefined {
  if (!values.isRecord(value) || !Array.isArray(value['known'])) {
    return undefined;
  }
  const known = value['known'].filter((id): id is string => typeof id === 'string');
  const stored = values.numberOf(value['floor']);
  const floor = isNil(stored) && known.length >= MAX_KNOWN ? Math.min(...known.map((id) => Number(id))) : stored ?? null;
  return { known, floor };
}

const STATE_KEY = 'nextcloud_new_file_in_folder';
const MAX_KNOWN = 10000;
const TEST_ITEMS = 5;

export type NewFile = FileEntry & { id: string };

type PollingState = {
  known: string[];
  floor: number | null;
};
