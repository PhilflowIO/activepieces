import { isNil } from '@activepieces/pieces-framework';
import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';
import { values } from '../common/values';

export const searchApi = {
  providers,
  search,
};

async function providers(auth: NextcloudAuthProps): Promise<SearchProvider[]> {
  const data = await nextcloudClient.ocs({ auth, method: 'GET', path: '/search/providers' });
  if (!Array.isArray(data)) {
    throw new NextcloudApiError({ status: 0, message: 'Nextcloud did not return a list of search providers.' });
  }
  return data
    .flatMap((candidate) => toProvider(candidate))
    .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));
}

async function search({ auth, term, providerIds, limit }: SearchParams): Promise<SearchOutcome> {
  const trimmed = term.trim();
  if (trimmed.length === 0) {
    throw new NextcloudApiError({ status: 0, message: 'Enter a search term.' });
  }
  const perProvider = nextcloudClient.clampLimit({ value: limit, fallback: DEFAULT_LIMIT, max: MAX_LIMIT });
  const requested = unique(providerIds.map((id) => id.trim()).filter((id) => id.length > 0));
  const known = await providers(auth);
  const unknown = requested.filter((id) => !known.some((provider) => provider.id === id));
  if (unknown.length > 0) {
    throw new NextcloudApiError({
      status: 0,
      message: `Unknown search provider: ${unknown.join(', ')}. Use List Search Providers to see the IDs this Nextcloud offers.`,
    });
  }
  const targets = requested.length > 0 ? known.filter((provider) => requested.includes(provider.id)) : known;
  const outcomes = await mapWithLimit({
    items: targets,
    limit: MAX_PARALLEL,
    worker: (provider) => searchOne({ auth, provider, term: trimmed, limit: perProvider }),
  });
  return {
    term: trimmed,
    results: outcomes.flatMap((outcome) => (outcome.ok ? outcome.results : [])),
    searchedProviders: outcomes.flatMap((outcome) =>
      outcome.ok ? [{ provider: outcome.provider.id, name: outcome.provider.name, count: outcome.results.length, hasMore: outcome.hasMore }] : [],
    ),
    failedProviders: outcomes.flatMap((outcome) => (outcome.ok ? [] : [{ provider: outcome.provider.id, name: outcome.provider.name, error: outcome.error }])),
  };
}

async function searchOne({ auth, provider, term, limit }: { auth: NextcloudAuthProps; provider: SearchProvider; term: string; limit: number }): Promise<ProviderOutcome> {
  try {
    const data = await nextcloudClient.ocs({
      auth,
      method: 'GET',
      path: `/search/providers/${encodeURIComponent(provider.id)}/search`,
      query: { term, limit },
    });
    if (!values.isRecord(data)) {
      return { ok: false, provider, error: 'Nextcloud did not return search results for this provider.' };
    }
    const entries = Array.isArray(data['entries']) ? data['entries'] : [];
    const results = entries.flatMap((entry) => toResult({ auth, provider, entry }));
    const hasMore = data['isPaginated'] === true && !isNil(data['cursor']) && results.length >= limit;
    return { ok: true, provider, results, hasMore };
  } catch (error) {
    if (error instanceof NextcloudApiError && STOP_STATUSES.has(error.status)) {
      throw error;
    }
    return { ok: false, provider, error: error instanceof Error ? error.message : String(error) };
  }
}

function toProvider(candidate: unknown): SearchProvider[] {
  if (!values.isRecord(candidate) || typeof candidate['id'] !== 'string') {
    return [];
  }
  const id = candidate['id'];
  return [{
    id,
    appId: typeof candidate['appId'] === 'string' ? candidate['appId'] : id,
    name: typeof candidate['name'] === 'string' ? candidate['name'] : id,
    order: typeof candidate['order'] === 'number' ? candidate['order'] : 0,
  }];
}

function toResult({ auth, provider, entry }: { auth: NextcloudAuthProps; provider: SearchProvider; entry: unknown }): SearchResult[] {
  if (!values.isRecord(entry)) {
    return [];
  }
  const link = absoluteUrl({ auth, value: entry['resourceUrl'] });
  const url = !isNil(link) && isOwnHost({ auth, link }) ? link : null;
  const externalUrl = !isNil(link) && isNil(url) ? link : null;
  return [{
    provider: provider.id,
    providerName: provider.name,
    title: values.textOf(entry['title']) ?? '',
    subline: values.textOf(entry['subline']) ?? '',
    url,
    externalUrl,
    thumbnailUrl: absoluteUrl({ auth, value: entry['thumbnailUrl'] }),
    attributes: values.isRecord(entry['attributes']) ? entry['attributes'] : {},
  }];
}

function absoluteUrl({ auth, value }: { auth: NextcloudAuthProps; value: unknown }): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return nextcloudClient.webUrl({ auth, path: trimmed });
}

function isOwnHost({ auth, link }: { auth: NextcloudAuthProps; link: string }): boolean {
  try {
    const target = new URL(link);
    const own = new URL(nextcloudClient.serverUrl(auth));
    return target.protocol === own.protocol && target.host === own.host;
  } catch {
    return false;
  }
}

async function mapWithLimit<T, R>({ items, limit, worker }: { items: T[]; limit: number; worker: (item: T) => Promise<R> }): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let aborted = false;
  const lane = async (): Promise<void> => {
    while (!aborted && next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await worker(items[index]);
      } catch (error) {
        aborted = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => lane()));
  return results;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}



const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 25;
const MAX_PARALLEL = 5;
const STOP_STATUSES = new Set([401, 429]);

export type SearchProvider = {
  id: string;
  appId: string;
  name: string;
  order: number;
};

export type SearchResult = {
  provider: string;
  providerName: string;
  title: string;
  subline: string;
  url: string | null;
  externalUrl: string | null;
  thumbnailUrl: string | undefined;
  attributes: Record<string, unknown>;
};

export type SearchOutcome = {
  term: string;
  results: SearchResult[];
  searchedProviders: { provider: string; name: string; count: number; hasMore: boolean }[];
  failedProviders: { provider: string; name: string; error: string }[];
};

type SearchParams = {
  auth: NextcloudAuthProps;
  term: string;
  providerIds: string[];
  limit: number | undefined;
};

type ProviderOutcome =
  | { ok: true; provider: SearchProvider; results: SearchResult[]; hasMore: boolean }
  | { ok: false; provider: SearchProvider; error: string };
