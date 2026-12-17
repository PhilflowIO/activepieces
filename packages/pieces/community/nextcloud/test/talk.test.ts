import { afterEach, describe, expect, it, vi } from 'vitest';
import { listConversationsAction } from '../src/lib/talk/actions/list-conversations';
import { readMessagesAction } from '../src/lib/talk/actions/read-messages';
import { sendMessageAction } from '../src/lib/talk/actions/send-message';
import { talkProps } from '../src/lib/talk/props';
import { newTalkMessageTrigger } from '../src/lib/talk/triggers/new-talk-message';
import { RecordedRequest, SERVER, auth, mockFetch, ocsBody, reply, run } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CAPABILITIES = ocsBody({ capabilities: { spreed: { features: ['chat-v2'] } } });

function room(overrides: Record<string, unknown>) {
  return {
    token: 'abc123',
    name: 'team',
    displayName: 'Team',
    type: 2,
    unreadMessages: 3,
    unreadMention: false,
    lastActivity: 1797450469,
    lastMessage: { id: 9, actorDisplayName: 'Anna', message: 'Hello {mention-user1}', messageParameters: { 'mention-user1': { type: 'user', id: 'ben', name: 'Ben' } } },
    ...overrides,
  };
}

function message(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    token: 'abc123',
    actorType: 'users',
    actorId: 'anna',
    actorDisplayName: 'Anna',
    timestamp: 1797450000 + id,
    message: `Message ${id}`,
    messageParameters: [],
    systemMessage: '',
    messageType: 'comment',
    ...overrides,
  };
}

function asUser({ id, handler }: { id: string; handler: (request: RecordedRequest) => Response }): (request: RecordedRequest) => Response {
  return (request) => (request.url.pathname.endsWith('/cloud/user') ? reply({ body: ocsBody({ id }) }) : handler(request));
}

function chatRequests(recorded: RecordedRequest[]) {
  return recorded.filter((request) => request.url.pathname.includes('/apps/spreed/api/v1/chat/'));
}

function memoryStore(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    store: {
      get: async (key: string) => data[key] ?? null,
      put: async (key: string, value: unknown) => {
        data[key] = value;
        return value;
      },
      delete: async (key: string) => {
        delete data[key];
      },
    },
  };
}

describe('list_conversations', () => {
  it('lists rooms newest first with a plain-text type, resolved last message and a call link', async () => {
    const recorded = mockFetch((request) => {
      if (request.url.pathname.endsWith('/cloud/capabilities')) {
        return reply({ body: CAPABILITIES });
      }
      return reply({ body: ocsBody([room({ token: 'old1', type: 6, displayName: 'Note to self', lastActivity: 100 }), room({})]) });
    });
    const result = await run(listConversationsAction, {});
    expect(recorded.every((request) => request.method === 'GET')).toBe(true);
    expect(recorded[1].url.pathname).toBe('/ocs/v2.php/apps/spreed/api/v4/room');
    expect(result).toEqual({
      conversations: [
        expect.objectContaining({ token: 'abc123', typeLabel: 'group', unreadMessages: 3, lastMessage: 'Hello @Ben', lastMessageAuthor: 'Anna', lastActivity: '2026-12-16T19:47:49.000Z', url: `${SERVER}/index.php/call/abc123` }),
        expect.objectContaining({ token: 'old1', typeLabel: 'note-to-self' }),
      ],
    });
  });

  it('says clearly when Talk is not installed', async () => {
    mockFetch(() => reply({ body: ocsBody({ capabilities: {} }) }));
    await expect(run(listConversationsAction, {})).rejects.toThrow('The Talk app is not installed');
  });
});

describe('read_messages', () => {
  it('reads history without moving the read marker and returns comments oldest first', async () => {
    const recorded = mockFetch((request) => {
      if (request.url.pathname.endsWith('/cloud/capabilities')) {
        return reply({ body: CAPABILITIES });
      }
      return reply({
        body: ocsBody([
          message(12, { message: 'See {file}', messageParameters: { file: { type: 'file', id: '5', name: 'Agenda.pdf' } }, parent: message(10) }),
          message(11, { systemMessage: 'call_started', messageType: 'system' }),
          message(10),
        ]),
      });
    });
    const result = await run(readMessagesAction, { conversation: 'abc123', limit: 500 });
    const [chat] = chatRequests(recorded);
    expect(chat.method).toBe('GET');
    expect(chat.url.pathname).toBe('/ocs/v2.php/apps/spreed/api/v1/chat/abc123');
    expect(Object.fromEntries(chat.url.searchParams)).toMatchObject({ lookIntoFuture: '0', limit: '100', setReadMarker: '0', markNotificationsAsRead: '0' });
    expect(result).toEqual({
      order: 'oldest first',
      messages: [
        expect.objectContaining({ id: 10, message: 'Message 10', parent: null }),
        expect.objectContaining({
          id: 12,
          message: 'See Agenda.pdf',
          timestamp: new Date((1797450000 + 12) * 1000).toISOString(),
          parent: { id: 10, deleted: false, actorDisplayName: 'Anna', message: 'Message 10' },
          url: `${SERVER}/index.php/call/abc123#message_12`,
        }),
      ],
    });
  });

  it('includes system messages on request and treats 304 as no messages', async () => {
    mockFetch((request) => (request.url.pathname.endsWith('/cloud/capabilities') ? reply({ body: CAPABILITIES }) : new Response(null, { status: 304 })));
    await expect(run(readMessagesAction, { conversation: 'abc123', includeSystemMessages: true })).resolves.toEqual({ order: 'oldest first', messages: [] });
  });

  it('refuses a conversation token that is not a token', async () => {
    mockFetch(() => reply({ body: CAPABILITIES }));
    await expect(run(readMessagesAction, { conversation: '../room' })).rejects.toThrow('Select a Talk conversation');
  });
});

describe('send_message', () => {
  it('posts the text with replyTo and silent and returns the new message with its link', async () => {
    const recorded = mockFetch((request) => {
      if (request.url.pathname.endsWith('/cloud/capabilities')) {
        return reply({ body: CAPABILITIES });
      }
      return reply({ status: 201, body: ocsBody(message(20, { message: 'Done', parent: message(19) })) });
    });
    const result = await run(sendMessageAction, { conversation: 'abc123', message: '  Done  ', replyTo: 19, silent: true });
    const [chat] = chatRequests(recorded);
    expect(chat.method).toBe('POST');
    expect(JSON.parse(String(chat.body))).toEqual({ message: 'Done', replyTo: 19, silent: true });
    expect(result).toEqual(expect.objectContaining({ id: 20, message: 'Done', url: `${SERVER}/index.php/call/abc123#message_20` }));
  });

  it('sends a plain message without optional fields and refuses empty text before calling Nextcloud', async () => {
    const recorded = mockFetch((request) => (request.url.pathname.endsWith('/cloud/capabilities') ? reply({ body: CAPABILITIES }) : reply({ status: 201, body: ocsBody(message(21)) })));
    await run(sendMessageAction, { conversation: 'abc123', message: 'Hi' });
    expect(JSON.parse(String(chatRequests(recorded)[0].body))).toEqual({ message: 'Hi' });
    await expect(run(sendMessageAction, { conversation: 'abc123', message: '   ' })).rejects.toThrow('must not be empty');
    await expect(run(sendMessageAction, { conversation: 'abc123', message: 'x', replyTo: 0 })).rejects.toThrow('whole number');
  });
});

describe('conversation dropdown', () => {
  it('labels every room with its display name and type', async () => {
    mockFetch(() => reply({ body: ocsBody([room({}), room({ token: 'n1', type: 6, displayName: 'Note to self' })]) }));
    const options = await talkProps.conversation().options({ auth } as never, {} as never);
    expect(options).toEqual({
      disabled: false,
      options: [
        { label: 'Team (group)', value: 'abc123' },
        { label: 'Note to self (note-to-self)', value: 'n1' },
      ],
      placeholder: undefined,
    });
  });
});

describe('new_talk_message', () => {
  it('remembers the latest message on enable without reading new ones', async () => {
    const recorded = mockFetch(asUser({ id: 'anna', handler: (request) => (request.url.pathname.endsWith('/cloud/capabilities') ? reply({ body: CAPABILITIES }) : reply({ body: ocsBody([message(50)]) })) }));
    const { data, store } = memoryStore();
    await newTalkMessageTrigger.onEnable({ auth, propsValue: { conversation: 'abc123' }, store } as never);
    expect(data['new_talk_message_state']).toEqual({ highestId: 50 });
    expect(data['nextcloud_user_id']).toBe('anna');
    expect(Object.fromEntries(chatRequests(recorded)[0].url.searchParams)).toMatchObject({ lookIntoFuture: '0', limit: '1', setReadMarker: '0' });
  });

  it('emits only new comments since the last known ID, oldest first, and moves past system messages', async () => {
    const recorded = mockFetch(() => reply({ body: ocsBody([message(53), message(52, { systemMessage: 'user_added', messageType: 'system' }), message(51)]) }));
    const { data, store } = memoryStore({ new_talk_message_state: { highestId: 50 }, nextcloud_user_id: 'ben' });
    const events = await newTalkMessageTrigger.run({ auth, propsValue: { conversation: 'abc123' }, store } as never);
    const [chat] = chatRequests(recorded);
    expect(chat.method).toBe('GET');
    expect(Object.fromEntries(chat.url.searchParams)).toMatchObject({ lookIntoFuture: '1', lastKnownMessageId: '50', timeout: '0', setReadMarker: '0', markNotificationsAsRead: '0' });
    expect(events).toEqual([expect.objectContaining({ id: 51 }), expect.objectContaining({ id: 53 })]);
    expect(data['new_talk_message_state']).toEqual({ highestId: 53 });
  });

  it('keeps its position when nothing new arrived', async () => {
    mockFetch(() => new Response(null, { status: 304 }));
    const { data, store } = memoryStore({ new_talk_message_state: { highestId: 50 } });
    await expect(newTalkMessageTrigger.run({ auth, propsValue: { conversation: 'abc123' }, store } as never)).resolves.toEqual([]);
    expect(data['new_talk_message_state']).toEqual({ highestId: 50 });
  });

  it('starts from the latest message when the state is missing', async () => {
    mockFetch(() => reply({ body: ocsBody([message(70)]) }));
    const { data, store } = memoryStore();
    await expect(newTalkMessageTrigger.run({ auth, propsValue: { conversation: 'abc123' }, store } as never)).resolves.toEqual([]);
    expect(data['new_talk_message_state']).toEqual({ highestId: 70 });
  });

  it('tests with the latest comments, newest first', async () => {
    mockFetch(asUser({ id: 'ben', handler: () => reply({ body: ocsBody([message(3), message(2, { systemMessage: 'call_ended' }), message(1)]) }) }));
    const items = await newTalkMessageTrigger.test({ auth, propsValue: { conversation: 'abc123' } } as never);
    expect(items.map((item) => (item as { id: number }).id)).toEqual([3, 1]);
  });

  it('skips the connected user\'s own messages so a replying flow does not trigger itself', async () => {
    mockFetch(() => reply({ body: ocsBody([message(51), message(52, { actorId: 'ben', actorDisplayName: 'Ben' }), message(53, { actorType: 'guests', actorId: 'ben' })]) }));
    const { data, store } = memoryStore({ new_talk_message_state: { highestId: 50 }, nextcloud_user_id: 'anna' });
    const events = await newTalkMessageTrigger.run({ auth, propsValue: { conversation: 'abc123' }, store } as never);
    expect(events).toEqual([expect.objectContaining({ id: 52 }), expect.objectContaining({ id: 53 })]);
    expect(data['new_talk_message_state']).toEqual({ highestId: 53 });
  });

  it('fires for own messages when Ignore My Own Messages is off, without asking for the user', async () => {
    const recorded = mockFetch(() => reply({ body: ocsBody([message(51)]) }));
    const { store } = memoryStore({ new_talk_message_state: { highestId: 50 } });
    const events = await newTalkMessageTrigger.run({ auth, propsValue: { conversation: 'abc123', ignoreOwnMessages: false }, store } as never);
    expect(events).toEqual([expect.objectContaining({ id: 51, actorId: 'anna' })]);
    expect(recorded.filter((request) => request.url.pathname.endsWith('/cloud/user'))).toHaveLength(0);
  });
});
