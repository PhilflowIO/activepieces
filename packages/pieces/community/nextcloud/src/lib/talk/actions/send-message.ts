import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { talkApi } from '../api';
import { talkProps } from '../props';

export const sendMessageAction = createAction({
  auth: nextcloudAuth,
  name: 'send_message',
  classification: 'WRITE',
  displayName: 'Send Talk Message',
  description: 'Sends a message to a Talk conversation, optionally as a reply to another message.',
  audience: 'both',
  aiMetadata: {
    description:
      'Posts a new chat message as the connected user into one Talk conversation in Nextcloud; every participant can read it. Optionally it answers an earlier message by its ID, and it can be sent silently so nobody gets a notification. Returns the new message with its ID and link. Each call sends another message, so it is not idempotent.',
    idempotent: false,
  },
  props: {
    conversation: talkProps.conversation(),
    message: Property.LongText({
      displayName: 'Message',
      description: 'The text to send. Markdown is shown formatted in Talk.',
      required: true,
    }),
    replyTo: Property.Number({
      displayName: 'Reply To Message ID',
      description: 'The ID of the message this one answers. Leave empty for a normal message.',
      required: false,
    }),
    silent: Property.Checkbox({
      displayName: 'Send Silently',
      description: 'Nobody is notified, not even people you mention.',
      required: false,
      defaultValue: false,
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const message = propsValue.message.trim();
    if (message.length === 0) {
      throw new NextcloudApiError({ status: 0, message: 'The message must not be empty.' });
    }
    await talkApi.requireTalk(connection);
    return talkApi.sendMessage({
      auth: connection,
      conversation: talkApi.token(propsValue.conversation),
      message,
      replyTo: replyId(propsValue.replyTo),
      silent: propsValue.silent === true,
    });
  },
});

function replyId(value: number | undefined | null): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new NextcloudApiError({ status: 0, message: 'Reply To Message ID must be a whole number of at least 1.' });
  }
  return value;
}
