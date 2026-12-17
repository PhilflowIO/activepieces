import { Store, isNil } from '@activepieces/pieces-framework';
import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from './client';
import { values } from './values';

export const pollingGuard = {
  reset,
  guarded,
  userId,
};

async function reset({ store }: { store: Store }): Promise<void> {
  await store.delete(REFUSED_KEY);
}

async function guarded<T>({ store, request }: { store: Store; request: () => Promise<T> }): Promise<T> {
  const refused = await store.get<unknown>(REFUSED_KEY);
  if (!isNil(refused)) {
    throw refusedError(refused);
  }
  try {
    return await request();
  } catch (error) {
    if (error instanceof NextcloudApiError && error.status === 401) {
      await store.put(REFUSED_KEY, { refusedAt: new Date().toISOString() });
    }
    throw error;
  }
}

async function userId({ auth, store, refresh }: { auth: NextcloudAuthProps; store: Store; refresh: boolean }): Promise<string> {
  const remembered = values.textOf(await store.get<unknown>(USER_KEY));
  if (!refresh && !isNil(remembered) && remembered.length > 0) {
    return remembered;
  }
  const fetched = await nextcloudClient.userId(auth);
  await store.put(USER_KEY, fetched);
  return fetched;
}

function refusedError(marker: unknown): NextcloudApiError {
  const refusedAt = values.isRecord(marker) ? values.textOf(marker['refusedAt']) : undefined;
  const since = isNil(refusedAt) ? 'earlier' : `at ${refusedAt}`;
  return new NextcloudApiError({
    status: 401,
    message: `Nextcloud refused the app password ${since}, so this trigger stopped asking to avoid locking out the server's address. Reconnect with a new app password, then turn the flow off and on again.`,
  });
}

const REFUSED_KEY = 'nextcloud_auth_refused';
const USER_KEY = 'nextcloud_user_id';
