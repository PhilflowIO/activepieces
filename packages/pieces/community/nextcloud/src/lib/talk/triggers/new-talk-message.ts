import { Store, TriggerStrategy, createTrigger, isNil } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudAuthProps } from '../../common/client';
import { pollingGuard } from '../../common/polling-guard';
import { values } from '../../common/values';
import { TalkMessage, talkApi } from '../api';
import { talkProps } from '../props';

export const newTalkMessageTrigger = createTrigger({
  auth: nextcloudAuth,
  name: 'new_talk_message',
  classification: 'READ',
  displayName: 'New Talk Message',
  description: 'Triggers when someone writes a new message in a Talk conversation.',
  aiMetadata: {
    description:
      'Read-only polling. Fires once for each chat message written in the chosen Talk conversation since the last poll, oldest first, including the connected user\'s own messages. System messages such as joins and calls do not fire it. Polling does not move the read marker and does not clear notifications. Each event carries the message ID as id.',
  },
  type: TriggerStrategy.POLLING,
  props: {
    conversation: talkProps.conversation(),
  },
  sampleData: {
    id: 6490,
    conversation: 'a1b2c3d4',
    actorType: 'users',
    actorId: 'anna',
    actorDisplayName: 'Anna Example',
    timestamp: '2026-12-17T09:15:00.000Z',
    messageType: 'comment',
    systemMessage: '',
    isSystemMessage: false,
    message: 'Hi @Ben Example, the agenda is in Agenda.pdf',
    parent: null,
    url: 'https://cloud.example.com/index.php/call/a1b2c3d4#message_6490',
  },
  outputSchema: {
    fields: [
      { key: 'id', label: 'Message ID' },
      { key: 'conversation', label: 'Conversation Token' },
      { key: 'actorId', label: 'Author ID' },
      { key: 'actorDisplayName', label: 'Author' },
      { key: 'timestamp', label: 'Sent At', format: 'datetime' },
      { key: 'message', label: 'Message' },
      { key: 'parent', label: 'Reply To' },
      { key: 'url', label: 'Link', format: 'url' },
    ],
  },
  async onEnable({ auth, propsValue, store, isRepublish }) {
    await pollingGuard.reset({ store });
    if (isRepublish && !isNil(await store.get<unknown>(STATE_KEY))) {
      return;
    }
    const connection = nextcloudConnection.toProps(auth);
    const conversation = talkApi.token(propsValue.conversation);
    await pollingGuard.guarded({
      store,
      request: async () => {
        await talkApi.requireTalk(connection);
        const highestId = await talkApi.latestMessageId({ auth: connection, conversation });
        await store.put(STATE_KEY, { highestId });
      },
    });
  },
  async onDisable({ store }) {
    await store.delete(STATE_KEY);
  },
  async run({ auth, propsValue, store }) {
    const conversation = talkApi.token(propsValue.conversation);
    return pollingGuard.guarded({ store, request: () => poll({ auth: nextcloudConnection.toProps(auth), conversation, store }) });
  },
  async test({ auth, propsValue }) {
    const messages = await talkApi.history({ auth: nextcloudConnection.toProps(auth), conversation: talkApi.token(propsValue.conversation), limit: TEST_WINDOW });
    return messages
      .filter((message) => !message.isSystemMessage)
      .sort((left, right) => right.id - left.id)
      .slice(0, TEST_ITEMS);
  },
});

async function poll({ auth, conversation, store }: { auth: NextcloudAuthProps; conversation: string; store: Store }): Promise<TalkMessage[]> {
  const known = highestIdOf(await store.get<unknown>(STATE_KEY));
  if (isNil(known)) {
    await store.put(STATE_KEY, { highestId: await talkApi.latestMessageId({ auth, conversation }) });
    return [];
  }
  const messages = await talkApi.messagesAfter({ auth, conversation, lastKnownMessageId: known, limit: POLL_LIMIT });
  const highestId = messages.reduce((highest, message) => Math.max(highest, message.id), known);
  await store.put(STATE_KEY, { highestId });
  return messages.filter((message) => !message.isSystemMessage && message.id > known);
}

function highestIdOf(state: unknown): number | undefined {
  return values.isRecord(state) ? values.numberOf(state['highestId']) : undefined;
}

const STATE_KEY = 'new_talk_message_state';
const POLL_LIMIT = 100;
const TEST_WINDOW = 50;
const TEST_ITEMS = 5;
