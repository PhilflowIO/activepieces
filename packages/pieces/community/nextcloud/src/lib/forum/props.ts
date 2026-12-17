import { DropdownState, Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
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
        return disabled('Connect your Nextcloud account first');
      }
      return loadOptions(async () => {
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
        return disabled('Connect your Nextcloud account first');
      }
      return loadOptions(async () => {
        const threads = await forumApi.listThreads({ auth: nextcloudConnection.toProps(auth), category: undefined, limit: THREAD_OPTIONS });
        return threads.map((entry) => ({ label: entry.categoryName ? `${entry.title} (${entry.categoryName})` : entry.title, value: entry.id }));
      });
    },
  });
}

async function loadOptions<T>(load: () => Promise<{ label: string; value: T }[]>): Promise<DropdownState<T>> {
  try {
    const options = await load();
    return { disabled: false, options, placeholder: options.length === 0 ? 'Nothing found' : undefined };
  } catch (error) {
    return disabled(error instanceof Error ? error.message : 'Could not load the options');
  }
}

function disabled<T>(placeholder: string): DropdownState<T> {
  return { disabled: true, options: [], placeholder };
}

const THREAD_OPTIONS = 200;
