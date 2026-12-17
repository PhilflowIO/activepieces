import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { searchApi } from '../search-api';

export const listSearchProvidersAction = createAction({
  auth: nextcloudAuth,
  name: 'list_search_providers',
  classification: 'READ',
  displayName: 'List Search Providers',
  description: 'Read-only: lists the sources the Nextcloud search can look in, such as files, Talk messages or calendar events.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns the search providers this Nextcloud offers to the connected user (id, name, order), for example files, talk-message, calendar or search-deck-card-board. Use the ids to narrow Unified Search. Changes nothing.',
    idempotent: true,
  },
  props: {},
  async run({ auth }) {
    const providers = await searchApi.providers(nextcloudConnection.toProps(auth));
    return { providers };
  },
});
