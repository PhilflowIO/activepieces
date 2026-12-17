import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { searchApi } from '../search-api';

export const unifiedSearchAction = createAction({
  auth: nextcloudAuth,
  name: 'unified_search',
  classification: 'SEARCH',
  displayName: 'Unified Search',
  description: 'Read-only: searches Nextcloud for a term across files, Talk, calendar, Deck and the other installed apps.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Runs the Nextcloud unified search for one term, in all providers or only in the chosen ones, and returns the hits with provider, title, subline and a link (url) into this Nextcloud; a hit that points to another site has url empty and its address in externalUrl instead, so it is never mistaken for a Nextcloud link. Provider IDs must come from List Search Providers; an unknown ID fails before anything is searched. Providers that fail are listed in failedProviders instead of failing the whole search, except a refused login or rate limit, which stops the search. Changes nothing.',
    idempotent: true,
  },
  props: {
    term: Property.ShortText({ displayName: 'Search Term', required: true }),
    providers: Property.MultiSelectDropdown({
      auth: nextcloudAuth,
      displayName: 'Providers',
      description: 'Where to search. Leave empty to search everywhere.',
      required: false,
      refreshers: [],
      options: async ({ auth }) => {
        if (!auth) {
          return { disabled: true, options: [], placeholder: 'Connect your Nextcloud first' };
        }
        try {
          const providers = await searchApi.providers(nextcloudConnection.toProps(auth));
          return { disabled: false, options: providers.map((provider) => ({ label: provider.name, value: provider.id })) };
        } catch (error) {
          return { disabled: true, options: [], placeholder: error instanceof Error ? error.message : 'Could not load the search providers' };
        }
      },
    }),
    limit: Property.Number({
      displayName: 'Results per Provider',
      description: 'At most this many hits from each provider (1 to 25). Default 5.',
      required: false,
      defaultValue: 5,
    }),
  },
  async run({ auth, propsValue }) {
    return searchApi.search({
      auth: nextcloudConnection.toProps(auth),
      term: propsValue.term,
      providerIds: (propsValue.providers ?? []).filter((value): value is string => typeof value === 'string'),
      limit: propsValue.limit ?? undefined,
    });
  },
});
