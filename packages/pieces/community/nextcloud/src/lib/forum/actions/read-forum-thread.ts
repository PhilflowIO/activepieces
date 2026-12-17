import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { forumApi } from '../api';
import { forumProps } from '../props';

export const readForumThreadAction = createAction({
  auth: nextcloudAuth,
  name: 'read_forum_thread',
  classification: 'READ',
  displayName: 'Read Forum Thread',
  description: 'Read-only: reads the posts of a Forum thread, oldest first.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns one Forum thread with its title, category and link, and its posts in the order they were written, the opening post first: post ID, author, time, the post it answers and the content as plain text without formatting codes. Deleted posts are left out. Does not count as a view, does not mark the thread as read and changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {
    thread: forumProps.thread(),
    limit: Property.Number({
      displayName: 'Limit',
      description: 'How many posts to return from the start of the thread, at most 200.',
      required: false,
      defaultValue: 50,
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const thread = forumApi.threadId(propsValue.thread);
    const details = await forumApi.getThread({ auth: connection, thread });
    const posts = await forumApi.listPosts({
      auth: connection,
      thread,
      limit: nextcloudClient.clampLimit({ value: propsValue.limit, fallback: 50, max: 200 }),
    });
    return {
      thread: forumApi.summarizeThread({ auth: connection, thread: details }),
      order: 'oldest first',
      posts: posts.map((post) => ({
        id: post.id,
        author: post.author,
        authorId: post.authorId,
        createdAt: post.createdAt > 0 ? new Date(post.createdAt * 1000).toISOString() : null,
        isFirstPost: post.isFirstPost,
        isEdited: post.isEdited,
        parentPostId: post.parentPostId,
        content: post.content,
        url: forumApi.threadUrl({ auth: connection, thread, post: post.id }),
      })),
    };
  },
});
