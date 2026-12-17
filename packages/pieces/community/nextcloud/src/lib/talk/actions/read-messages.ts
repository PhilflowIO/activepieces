import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { talkApi } from '../api';
import { talkProps } from '../props';

export const readMessagesAction = createAction({
  auth: nextcloudAuth,
  name: 'read_messages',
  classification: 'READ',
  displayName: 'Read Talk Messages',
  description: 'Read-only: reads the latest messages of a Talk conversation, oldest first, without marking them as read.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns the most recent messages of one Talk conversation (at most 100), sorted chronologically with the oldest first and the newest last. Each message has its ID, author, time, the text with mentions and file placeholders resolved, the message it replies to and a link to it in Nextcloud. System messages are left out unless asked for. Does not move the read marker, does not clear notifications and changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {
    conversation: talkProps.conversation(),
    limit: Property.Number({
      displayName: 'Limit',
      description: 'How many of the latest messages to read, at most 100.',
      required: false,
      defaultValue: 30,
    }),
    includeSystemMessages: Property.Checkbox({
      displayName: 'Include System Messages',
      description: 'Also return entries such as "Anna joined the call".',
      required: false,
      defaultValue: false,
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    await talkApi.requireTalk(connection);
    const messages = await talkApi.history({
      auth: connection,
      conversation: talkApi.token(propsValue.conversation),
      limit: nextcloudClient.clampLimit({ value: propsValue.limit, fallback: 30, max: 100 }),
    });
    const visible = messages.filter((message) => propsValue.includeSystemMessages === true || !message.isSystemMessage);
    return {
      order: 'oldest first',
      messages: [...visible].sort((left, right) => left.id - right.id),
    };
  },
});
