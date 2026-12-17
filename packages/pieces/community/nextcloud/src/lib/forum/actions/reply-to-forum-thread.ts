import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { forumApi } from '../api';
import { forumProps } from '../props';

export const replyToForumThreadAction = createAction({
  auth: nextcloudAuth,
  name: 'reply_to_forum_thread',
  classification: 'WRITE',
  displayName: 'Reply to Forum Thread',
  description: 'Posts a reply in a Forum thread.',
  audience: 'both',
  aiMetadata: {
    description:
      'Creates a new post as the connected user in one Forum thread in Nextcloud, visible to everyone who can read the thread; subscribers and mentioned users are notified. Optionally it answers a specific post by its ID; that post is read first and must belong to the same thread. Returns the new post with its ID and link. Each call adds another post, so it is not idempotent.',
    idempotent: false,
  },
  props: {
    thread: forumProps.thread(),
    content: Property.LongText({
      displayName: 'Reply',
      description: 'The text of the reply. BBCode such as [b]bold[/b] is shown formatted.',
      required: true,
    }),
    parentPostId: Property.Number({
      displayName: 'Answer Post ID',
      description: 'The ID of the post this reply answers. Leave empty to reply to the thread.',
      required: false,
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const content = propsValue.content.trim();
    if (content.length === 0) {
      throw new NextcloudApiError({ status: 0, message: 'The reply must not be empty.' });
    }
    const thread = forumApi.threadId(propsValue.thread);
    const post = await forumApi.createReply({ auth: connection, thread, content, parentPostId: parentId(propsValue.parentPostId) });
    return {
      id: post.id,
      threadId: thread,
      author: post.author,
      createdAt: post.createdAt > 0 ? new Date(post.createdAt * 1000).toISOString() : null,
      parentPostId: post.parentPostId,
      content: post.content,
      url: forumApi.threadUrl({ auth: connection, thread, post: post.id }),
    };
  },
});

function parentId(value: number | undefined | null): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new NextcloudApiError({ status: 0, message: 'Answer Post ID must be a whole number of at least 1.' });
  }
  return value;
}
