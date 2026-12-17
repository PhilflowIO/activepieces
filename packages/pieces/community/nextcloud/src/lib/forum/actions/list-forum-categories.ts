import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { forumApi } from '../api';

export const listForumCategoriesAction = createAction({
  auth: nextcloudAuth,
  name: 'list_forum_categories',
  classification: 'READ',
  displayName: 'List Forum Categories',
  description: 'Read-only: lists the Forum categories you can see.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns every category of the Nextcloud Forum app the connected user may view, with its ID, name, description, group heading, parent category, number of threads and posts and a link to open it. Fails with "Forum app not installed" when the app is missing. Changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {},
  async run({ auth }) {
    const connection = nextcloudConnection.toProps(auth);
    const categories = await forumApi.listCategories(connection);
    return {
      categories: categories.map((entry) => ({
        ...entry,
        url: nextcloudClient.webUrl({ auth: connection, path: `/index.php/apps/forum/category/${entry.id}` }),
      })),
    };
  },
});
