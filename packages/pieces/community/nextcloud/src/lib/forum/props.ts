import { Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
import { dropdowns } from '../common/dropdowns';
import { forumApi } from './api';

export const forumProps = {
  category,
  thread,
};

function category({ required, description }: { required: boolean; description: string }) {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName: 'Category',
    description,
    required,
    refreshers: [],
    options: async ({ auth }) => {
      if (!auth) {
        return dropdowns.disabled('Connect your Nextcloud account first');
      }
      return dropdowns.loadOptions(async () => {
        const categories = await forumApi.listCategories(nextcloudConnection.toProps(auth));
        return categories.map((entry) => ({ label: entry.group.length > 0 ? `${entry.name} (${entry.group})` : entry.name, value: entry.id }));
      });
    },
  });
}

function thread() {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName: 'Thread',
    description: 'A Forum thread, most recently active first.',
    required: true,
    refreshers: [],
    options: async ({ auth }) => {
      if (!auth) {
        return dropdowns.disabled('Connect your Nextcloud account first');
      }
      return dropdowns.loadOptions(async () => {
        const threads = await forumApi.listThreads({ auth: nextcloudConnection.toProps(auth), category: undefined, limit: THREAD_OPTIONS });
        return threads.map((entry) => ({ label: entry.categoryName ? `${entry.title} (${entry.categoryName})` : entry.title, value: entry.id }));
      });
    },
  });
}



const THREAD_OPTIONS = 200;
