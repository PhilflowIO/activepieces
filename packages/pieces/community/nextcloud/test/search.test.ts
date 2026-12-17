import { afterEach, describe, expect, it, vi } from 'vitest';
import { listSearchProvidersAction } from '../src/lib/search/actions/list-search-providers';
import { unifiedSearchAction } from '../src/lib/search/actions/unified-search';
import { SERVER, mockFetch, ocsBody, reply, run } from './helpers';

const PROVIDERS = [
  { id: 'talk-message', appId: 'spreed', name: 'Messages', order: 15 },
  { id: 'files', appId: 'files', name: 'Files', order: 5 },
  { id: 'calendar', appId: 'calendar', name: 'Events', order: 30 },
];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('list search providers', () => {
  it('reads the providers with GET only, sorted by order', async () => {
    const requests = mockFetch(() => reply({ body: ocsBody(PROVIDERS) }));
    const result = await run(listSearchProvidersAction, {});
    expect(result).toEqual({
      providers: [
        { id: 'files', appId: 'files', name: 'Files', order: 5 },
        { id: 'talk-message', appId: 'spreed', name: 'Messages', order: 15 },
        { id: 'calendar', appId: 'calendar', name: 'Events', order: 30 },
      ],
    });
    expect(requests.map((request) => request.method)).toEqual(['GET']);
    expect(requests[0].url.pathname).toBe('/ocs/v2.php/search/providers');
    expect(requests[0].headers['ocs-apirequest']).toBe('true');
  });

  it('is classified as a read with a read-only description', () => {
    expect(listSearchProvidersAction.classification).toBe('READ');
    expect(listSearchProvidersAction.aiMetadata?.description).toMatch(/^Read-only\./);
  });
});

describe('unified search', () => {
  it('searches every provider, makes relative links absolute and reports failing providers', async () => {
    const requests = mockFetch((request) => {
      const path = request.url.pathname;
      if (path === '/ocs/v2.php/search/providers') {
        return reply({ body: ocsBody(PROVIDERS) });
      }
      if (path.endsWith('/talk-message/search')) {
        return reply({
          body: ocsBody({
            name: 'Messages',
            isPaginated: true,
            cursor: 1,
            entries: [{ title: 'Thorsten in KI', subline: 'Der Stammtisch beginnt!', resourceUrl: '/index.php/call/abc#message_1', thumbnailUrl: 'https://cdn.acme.test/a.png', attributes: { conversation: 'abc' } }],
          }),
        });
      }
      if (path.endsWith('/calendar/search')) {
        return reply({ status: 500, body: ocsBody(null, 500) });
      }
      return reply({ body: ocsBody({ name: 'Files', isPaginated: false, cursor: null, entries: [] }) });
    });
    const result = await run(unifiedSearchAction, { term: ' Stammtisch ', limit: 1 });
    expect(result).toEqual({
      term: 'Stammtisch',
      results: [{
        provider: 'talk-message',
        providerName: 'Messages',
        title: 'Thorsten in KI',
        subline: 'Der Stammtisch beginnt!',
        url: `${SERVER}/index.php/call/abc#message_1`,
        externalUrl: null,
        thumbnailUrl: 'https://cdn.acme.test/a.png',
        attributes: { conversation: 'abc' },
      }],
      searchedProviders: [
        { provider: 'files', name: 'Files', count: 0, hasMore: false },
        { provider: 'talk-message', name: 'Messages', count: 1, hasMore: true },
      ],
      failedProviders: [{ provider: 'calendar', name: 'Events', error: expect.stringContaining('500') }],
    });
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
    const talk = requests.find((request) => request.url.pathname.endsWith('/talk-message/search'));
    expect(talk?.url.searchParams.get('term')).toBe('Stammtisch');
    expect(talk?.url.searchParams.get('limit')).toBe('1');
  });

  it('searches only the chosen providers', async () => {
    const requests = mockFetch((request) =>
      request.url.pathname === '/ocs/v2.php/search/providers'
        ? reply({ body: ocsBody(PROVIDERS) })
        : reply({ body: ocsBody({ name: 'Files', entries: [] }) }),
    );
    await run(unifiedSearchAction, { term: 'x', providers: ['files'] });
    expect(requests.map((request) => request.url.pathname)).toEqual(['/ocs/v2.php/search/providers', '/ocs/v2.php/search/providers/files/search']);
  });

  it('never runs more than five provider searches at once', async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ id: `p${index}`, name: `P${index}`, order: index }));
    let active = 0;
    let peak = 0;
    mockFetch(async (request) => {
      if (request.url.pathname === '/ocs/v2.php/search/providers') {
        return reply({ body: ocsBody(many) });
      }
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return reply({ body: ocsBody({ entries: [] }) });
    });
    const result = await run(unifiedSearchAction, { term: 'x' });
    expect(peak).toBeLessThanOrEqual(5);
    expect(result).toMatchObject({ failedProviders: [] });
  });

  it('stops at once on a refused login instead of hiding it as a failed provider', async () => {
    mockFetch((request) =>
      request.url.pathname === '/ocs/v2.php/search/providers' ? reply({ body: ocsBody(PROVIDERS) }) : reply({ status: 401, body: '' }),
    );
    await expect(run(unifiedSearchAction, { term: 'x' })).rejects.toThrow('refused the login');
  });

  it('refuses an empty term before any call', async () => {
    const requests = mockFetch(() => reply({ body: ocsBody(PROVIDERS) }));
    await expect(run(unifiedSearchAction, { term: '   ' })).rejects.toThrow('search term');
    expect(requests).toHaveLength(0);
  });
});

describe('unified search on a refused or throttled login', () => {
  const MANY = Array.from({ length: 12 }, (_, index) => ({ id: `provider-${index}`, appId: 'app', name: `P${index}`, order: index }));

  it.each([401, 429])('stops starting new provider searches after a %i', async (status) => {
    const requests = mockFetch((request) =>
      request.url.pathname === '/ocs/v2.php/search/providers' ? reply({ body: ocsBody(MANY) }) : reply({ status, body: ocsBody(null, status) }),
    );
    await expect(run(unifiedSearchAction, { term: 'x' })).rejects.toThrow(`(${status})`);
    const searches = requests.filter((request) => request.url.pathname.endsWith('/search'));
    expect(searches.length).toBeLessThanOrEqual(5);
  });
});

describe('unified search with chosen providers', () => {
  it.each(['..', 'nope'])('rejects the provider ID %s that this Nextcloud does not offer, before searching', async (id) => {
    const requests = mockFetch(() => reply({ body: ocsBody(PROVIDERS) }));
    await expect(run(unifiedSearchAction, { term: 'x', providers: ['files', id] })).rejects.toThrow('Unknown search provider');
    expect(requests.map((request) => request.url.pathname)).toEqual(['/ocs/v2.php/search/providers']);
  });

  it('searches only the chosen known providers', async () => {
    const requests = mockFetch((request) =>
      request.url.pathname === '/ocs/v2.php/search/providers' ? reply({ body: ocsBody(PROVIDERS) }) : reply({ body: ocsBody({ entries: [] }) }),
    );
    await run(unifiedSearchAction, { term: 'x', providers: ['files'] });
    expect(requests.map((request) => request.url.pathname)).toEqual(['/ocs/v2.php/search/providers', '/ocs/v2.php/search/providers/files/search']);
  });

  it('keeps links to this Nextcloud in url and moves links to other sites to externalUrl', async () => {
    const entries = ['https://evil.test/login', `${SERVER}/index.php/f/7`, 'http://cloud.acme.test/index.php/f/8', 'https://cloud.acme.test.evil.test/x'].map((resourceUrl) => ({ title: 't', resourceUrl }));
    mockFetch((request) =>
      request.url.pathname === '/ocs/v2.php/search/providers' ? reply({ body: ocsBody(PROVIDERS) }) : reply({ body: ocsBody({ entries }) }),
    );
    const outcome = await run(unifiedSearchAction, { term: 'x', providers: ['files'], limit: 10 });
    const results = typeof outcome === 'object' && outcome !== null && 'results' in outcome && Array.isArray(outcome.results) ? outcome.results : [];
    expect(results.map((entry: { url: string | null; externalUrl: string | null }) => [entry.url, entry.externalUrl])).toEqual([
      [null, 'https://evil.test/login'],
      [`${SERVER}/index.php/f/7`, null],
      [null, 'http://cloud.acme.test/index.php/f/8'],
      [null, 'https://cloud.acme.test.evil.test/x'],
    ]);
  });
});
