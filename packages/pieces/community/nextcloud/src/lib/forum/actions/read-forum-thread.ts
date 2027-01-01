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
  description: 'Read-only: reads a Forum thread, oldest post first. Of a long thread, the opening post and the newest posts.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns one Forum thread with its title, category and link, and its posts in the order they were written, the opening post first: post ID, author, time, the post it answers and the content as plain text without formatting codes. Deleted posts are left out. A thread with more posts than Limit gives its opening post and its newest posts; olderPostsOmitted then says how many posts between them are missing and total how many the thread has. Without these fields the thread is complete. The field incomplete appears only when Nextcloud did not hand out every post and says how many could be read; the newest posts can then be missing, so never call the thread complete or its last shown post the newest. A Limit of 1 gives the newest post alone. In a thread with more than 1000 direct replies, recent answers to older replies can be missing, never the newest post. Does not count as a view, does not mark the thread as read and changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {
    thread: forumProps.thread(),
    limit: Property.Number({
      displayName: 'Limit',
      description: 'How many posts to return, at most 200. Of a longer thread you get the opening post and the newest posts.',
      required: false,
      defaultValue: 50,
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const thread = forumApi.threadId(propsValue.thread);
    const details = await forumApi.getThread({ auth: connection, thread });
    const { posts, total, omitted, incomplete } = await forumApi.newestPosts({
      auth: connection,
      thread: details,
      limit: nextcloudClient.clampLimit({ value: propsValue.limit, fallback: 50, max: 200 }),
    });
    return {
      thread: forumApi.summarizeThread({ auth: connection, thread: details }),
      order: 'oldest first',
      ...(total > posts.length ? { total } : {}),
      ...(omitted > 0 ? { olderPostsOmitted: omitted } : {}),
      ...(incomplete === undefined ? {} : { incomplete }),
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
