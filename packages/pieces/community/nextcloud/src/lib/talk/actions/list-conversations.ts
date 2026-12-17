import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { talkApi } from '../api';

export const listConversationsAction = createAction({
  auth: nextcloudAuth,
  name: 'list_conversations',
  classification: 'READ',
  displayName: 'List Talk Conversations',
  description: 'Read-only: lists the Talk conversations you take part in, most recently active first.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns every Talk conversation the connected user takes part in, most recently active first: token, name, display name, type (one-to-one, group, public, changelog, former one-to-one, note-to-self), unread message count, last activity, a shortened last message and a link to open it in Nextcloud. Does not mark anything as read and changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {},
  async run({ auth }) {
    const connection = nextcloudConnection.toProps(auth);
    await talkApi.requireTalk(connection);
    const rooms = await talkApi.listRooms(connection);
    return {
      conversations: [...rooms]
        .sort((left, right) => right.lastActivity - left.lastActivity)
        .map((room) => talkApi.roomSummary({ auth: connection, room })),
    };
  },
});
