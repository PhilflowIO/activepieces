import { Property, createAction, isNil } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { forumApi } from '../api';
import { forumProps } from '../props';

export const listForumThreadsAction = createAction({
  auth: nextcloudAuth,
  name: 'list_forum_threads',
  classification: 'READ',
  displayName: 'List Forum Threads',
  description: 'Read-only: lists Forum threads, most recently active first, optionally in one category.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns Forum threads the connected user may view, sorted by last activity with the newest first, optionally only from one category: ID, title, category, author, reply and view counts, pinned and locked flags, creation time, last activity and a link to open the thread. Does not count as a view and changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {
    category: forumProps.category({ required: false, description: 'Only threads in this category. Leave empty for all categories.' }),
    limit: Property.Number({
      displayName: 'Limit',
      description: 'How many threads to return, at most 100.',
      required: false,
      defaultValue: 30,
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const threads = await forumApi.listThreads({
      auth: connection,
      category: isNil(propsValue.category) || propsValue.category === '' ? undefined : forumApi.categoryId(propsValue.category),
      limit: nextcloudClient.clampLimit({ value: propsValue.limit, fallback: 30, max: 100 }),
    });
    return {
      order: 'newest activity first',
      threads: threads.map((thread) => forumApi.summarizeThread({ auth: connection, thread })),
    };
  },
});
