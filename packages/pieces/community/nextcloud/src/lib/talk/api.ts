import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';

export const talkApi = {
  requireTalk,
  listRooms,
  history,
  messagesAfter,
  latestMessageId,
  sendMessage,
  roomSummary,
  roomTypeLabel,
  token,
};

async function requireTalk(auth: NextcloudAuthProps): Promise<void> {
  await nextcloudClient.requireApp({ auth, capability: 'spreed', appName: 'Talk' });
}

async function listRooms(auth: NextcloudAuthProps): Promise<TalkRoom[]> {
  const data = await nextcloudClient.ocs<unknown>({ auth, method: 'GET', path: `${ROOM_BASE}/room`, query: { noStatusUpdate: 1 } });
  return (Array.isArray(data) ? data : []).filter(isRecord).map((entry) => toRoom(entry));
}

async function history({ auth, conversation, limit }: { auth: NextcloudAuthProps; conversation: string; limit: number }): Promise<TalkMessage[]> {
  const raw = await receive({ auth, conversation, query: { lookIntoFuture: 0, limit } });
  return raw.map((entry) => toMessage({ auth, entry }));
}

async function messagesAfter({ auth, conversation, lastKnownMessageId, limit }: { auth: NextcloudAuthProps; conversation: string; lastKnownMessageId: number; limit: number }): Promise<TalkMessage[]> {
  const raw = await receive({ auth, conversation, query: { lookIntoFuture: 1, timeout: 0, lastKnownMessageId, limit } });
  return raw.map((entry) => toMessage({ auth, entry })).sort((left, right) => left.id - right.id);
}

async function latestMessageId({ auth, conversation }: { auth: NextcloudAuthProps; conversation: string }): Promise<number> {
  const raw = await receive({ auth, conversation, query: { lookIntoFuture: 0, limit: 1 } });
  return raw.reduce((highest, entry) => Math.max(highest, numberOf(entry['id']) ?? 0), 0);
}

async function sendMessage({ auth, conversation, message, replyTo, silent }: SendMessageParams): Promise<TalkMessage> {
  const data = await nextcloudClient.ocs<unknown>({
    auth,
    method: 'POST',
    path: `${CHAT_BASE}/chat/${encodeURIComponent(conversation)}`,
    body: { message, ...(replyTo === undefined ? {} : { replyTo }), ...(silent ? { silent: true } : {}) },
  });
  if (!isRecord(data)) {
    throw new NextcloudApiError({ status: 0, message: 'Talk did not return the sent message.' });
  }
  return toMessage({ auth, entry: data });
}

function roomSummary({ auth, room }: { auth: NextcloudAuthProps; room: TalkRoom }): TalkRoomSummary {
  const last = room.lastMessage;
  return {
    token: room.token,
    name: room.name,
    displayName: room.displayName,
    type: room.type,
    typeLabel: roomTypeLabel(room.type),
    unreadMessages: room.unreadMessages,
    unreadMention: room.unreadMention,
    lastActivity: isoFromSeconds(room.lastActivity),
    lastMessage: last === null ? null : shorten(resolvePlaceholders(last)),
    lastMessageAuthor: last === null ? null : (textOf(last['actorDisplayName']) ?? null),
    url: nextcloudClient.webUrl(auth, `/index.php/call/${encodeURIComponent(room.token)}`),
  };
}

function roomTypeLabel(type: number): string {
  return ROOM_TYPES[type] ?? 'unknown';
}

function token(value: unknown): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-z0-9]+$/i.test(trimmed)) {
    throw new NextcloudApiError({ status: 0, message: 'Select a Talk conversation.' });
  }
  return trimmed;
}

async function receive({ auth, conversation, query }: { auth: NextcloudAuthProps; conversation: string; query: Record<string, number> }): Promise<Record<string, unknown>[]> {
  try {
    const data = await nextcloudClient.ocs<unknown>({
      auth,
      method: 'GET',
      path: `${CHAT_BASE}/chat/${encodeURIComponent(conversation)}`,
      query: { ...query, setReadMarker: 0, markNotificationsAsRead: 0, noStatusUpdate: 1, includeLastKnown: 0 },
    });
    return (Array.isArray(data) ? data : []).filter(isRecord);
  } catch (error) {
    if (error instanceof NextcloudApiError && error.status === 304) {
      return [];
    }
    if (error instanceof NextcloudApiError && error.status === 404) {
      throw new NextcloudApiError({ status: 404, message: 'This Talk conversation was not found, or you are not a participant of it.' });
    }
    throw error;
  }
}

function toRoom(entry: Record<string, unknown>): TalkRoom {
  return {
    token: textOf(entry['token']) ?? '',
    name: textOf(entry['name']) ?? '',
    displayName: textOf(entry['displayName']) ?? textOf(entry['name']) ?? '',
    type: numberOf(entry['type']) ?? 0,
    unreadMessages: numberOf(entry['unreadMessages']) ?? 0,
    unreadMention: entry['unreadMention'] === true,
    lastActivity: numberOf(entry['lastActivity']) ?? 0,
    lastMessage: isRecord(entry['lastMessage']) ? entry['lastMessage'] : null,
  };
}

function toMessage({ auth, entry }: { auth: NextcloudAuthProps; entry: Record<string, unknown> }): TalkMessage {
  const id = numberOf(entry['id']) ?? 0;
  const conversation = textOf(entry['token']) ?? '';
  const systemMessage = textOf(entry['systemMessage']) ?? '';
  const parent = entry['parent'];
  return {
    id,
    conversation,
    actorType: textOf(entry['actorType']) ?? '',
    actorId: textOf(entry['actorId']) ?? '',
    actorDisplayName: textOf(entry['actorDisplayName']) ?? '',
    timestamp: isoFromSeconds(numberOf(entry['timestamp']) ?? 0),
    messageType: textOf(entry['messageType']) ?? '',
    systemMessage,
    isSystemMessage: systemMessage.length > 0,
    message: resolvePlaceholders(entry),
    parent: isRecord(parent) ? toParent(parent) : null,
    url: nextcloudClient.webUrl(auth, `/index.php/call/${encodeURIComponent(conversation)}#message_${id}`),
  };
}

function toParent(parent: Record<string, unknown>): TalkParent {
  return {
    id: numberOf(parent['id']) ?? 0,
    deleted: parent['deleted'] === true,
    actorDisplayName: textOf(parent['actorDisplayName']) ?? null,
    message: parent['deleted'] === true ? null : shorten(resolvePlaceholders(parent)),
  };
}

function resolvePlaceholders(entry: Record<string, unknown>): string {
  const message = textOf(entry['message']) ?? '';
  const parameters = isRecord(entry['messageParameters']) ? entry['messageParameters'] : {};
  return message.replace(/\{([A-Za-z0-9_-]+)\}/g, (placeholder: string, key: string) => {
    const parameter = parameters[key];
    const name = isRecord(parameter) ? textOf(parameter['name']) : undefined;
    if (name === undefined) {
      return placeholder;
    }
    return key.startsWith('mention-') ? `@${name}` : name;
  });
}

function shorten(text: string): string {
  return text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH - 1)}…` : text;
}

function isoFromSeconds(seconds: number): string | null {
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const ROOM_BASE = '/apps/spreed/api/v4';
const CHAT_BASE = '/apps/spreed/api/v1';
const PREVIEW_LENGTH = 200;
const ROOM_TYPES: Record<number, string> = {
  1: 'one-to-one',
  2: 'group',
  3: 'public',
  4: 'changelog',
  5: 'former one-to-one',
  6: 'note-to-self',
};

type SendMessageParams = {
  auth: NextcloudAuthProps;
  conversation: string;
  message: string;
  replyTo?: number;
  silent: boolean;
};

export type TalkRoom = {
  token: string;
  name: string;
  displayName: string;
  type: number;
  unreadMessages: number;
  unreadMention: boolean;
  lastActivity: number;
  lastMessage: Record<string, unknown> | null;
};

export type TalkRoomSummary = {
  token: string;
  name: string;
  displayName: string;
  type: number;
  typeLabel: string;
  unreadMessages: number;
  unreadMention: boolean;
  lastActivity: string | null;
  lastMessage: string | null;
  lastMessageAuthor: string | null;
  url: string;
};

export type TalkParent = {
  id: number;
  deleted: boolean;
  actorDisplayName: string | null;
  message: string | null;
};

export type TalkMessage = {
  id: number;
  conversation: string;
  actorType: string;
  actorId: string;
  actorDisplayName: string;
  timestamp: string | null;
  messageType: string;
  systemMessage: string;
  isSystemMessage: boolean;
  message: string;
  parent: TalkParent | null;
  url: string;
};
