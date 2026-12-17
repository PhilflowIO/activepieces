import { isNil } from '@activepieces/pieces-framework';
import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';
import { values } from '../common/values';

export const deckApi = {
  requireDeck,
  listBoards,
  getBoard,
  listStacks,
  requireStack,
  locateCard,
  getCard,
  createCard,
  updateCard,
  moveCard,
  assignUser,
  addComment,
  boardMembers,
  boardUrl,
  cardUrl,
  summarizeCard,
  boardId,
  cardId,
  stackId,
  toIsoDate,
};

async function requireDeck(auth: NextcloudAuthProps): Promise<void> {
  await nextcloudClient.requireApp({ auth, capability: 'deck', appName: 'Deck' });
}

async function listBoards(auth: NextcloudAuthProps): Promise<DeckBoard[]> {
  const response = await nextcloudClient.rest({ auth, method: 'GET', path: `${API}/boards` });
  return asArray(response.body)
    .map((entry) => parseBoard(entry))
    .filter((board): board is DeckBoard => !isNil(board) && !board.archived && board.deletedAt === 0);
}

async function getBoard({ auth, board }: { auth: NextcloudAuthProps; board: number }): Promise<DeckBoard> {
  const response = await nextcloudClient.rest({ auth, method: 'GET', path: `${API}/boards/${board}` });
  const parsed = parseBoard(response.body);
  if (isNil(parsed)) {
    throw unexpected('board');
  }
  return parsed;
}

async function listStacks({ auth, board }: { auth: NextcloudAuthProps; board: number }): Promise<DeckStack[]> {
  const response = await nextcloudClient.rest({ auth, method: 'GET', path: `${API}/boards/${board}/stacks` });
  return asArray(response.body)
    .map((entry) => parseStack(entry))
    .filter((stack): stack is DeckStack => !isNil(stack) && stack.deletedAt === 0)
    .sort((a, b) => a.order - b.order);
}

async function requireStack({ auth, board, stack }: { auth: NextcloudAuthProps; board: number; stack: number }): Promise<DeckStack> {
  const stacks = await listStacks({ auth, board });
  const found = stacks.find((candidate) => candidate.id === stack);
  if (isNil(found)) {
    throw new NextcloudApiError({ status: 404, message: `Column ${stack} does not belong to board ${board}.` });
  }
  return found;
}

async function locateCard({ auth, board, card }: { auth: NextcloudAuthProps; board: number; card: number }): Promise<{ stack: DeckStack; stacks: DeckStack[] }> {
  const stacks = await listStacks({ auth, board });
  const stack = stacks.find((candidate) => candidate.cards.some((entry) => entry.id === card));
  if (isNil(stack)) {
    throw new NextcloudApiError({ status: 404, message: `Card ${card} was not found on board ${board}. It may be archived, deleted or on another board.` });
  }
  return { stack, stacks };
}

async function getCard({ auth, board, stack, card }: CardLocation & { auth: NextcloudAuthProps }): Promise<DeckCard> {
  const response = await nextcloudClient.rest({ auth, method: 'GET', path: cardPath({ board, stack, card }) });
  return requireCard(response.body);
}

async function createCard({ auth, board, column, title, description, duedate }: CreateCardParams): Promise<DeckCard> {
  const order = column.cards.reduce((highest, entry) => Math.max(highest, entry.order + 1), 0);
  const response = await nextcloudClient.rest({
    auth,
    method: 'POST',
    path: `${API}/boards/${board}/stacks/${column.id}/cards`,
    body: { title, type: 'plain', order, description: description ?? '', duedate: duedate ?? null },
  });
  return requireCard(response.body);
}

async function updateCard({ auth, board, stack, card, changes }: UpdateCardParams): Promise<DeckCard> {
  const response = await nextcloudClient.rest({
    auth,
    method: 'PUT',
    path: cardPath({ board, stack, card: card.id }),
    body: {
      title: changes.title ?? card.title,
      type: card.type,
      owner: card.owner,
      order: card.order,
      description: changes.description ?? card.description,
      duedate: changes.duedate === undefined ? card.duedate : changes.duedate,
      startdate: card.startdate,
      done: changes.done === undefined ? card.done : changes.done,
      archived: card.archived,
    },
  });
  return requireCard(response.body);
}

async function moveCard({ auth, board, card, target, order }: { auth: NextcloudAuthProps; board: number; card: number; target: number; order: number }): Promise<void> {
  await nextcloudClient.rest({
    auth,
    method: 'PUT',
    path: `${cardPath({ board, stack: target, card })}/reorder`,
    body: { stackId: target, order },
  });
}

async function assignUser({ auth, board, stack, card, user }: CardLocation & { auth: NextcloudAuthProps; user: string }): Promise<void> {
  await nextcloudClient.rest({ auth, method: 'PUT', path: `${cardPath({ board, stack, card })}/assignUser`, body: { userId: user } });
}

async function addComment({ auth, card, message }: { auth: NextcloudAuthProps; card: number; message: string }): Promise<DeckComment> {
  const data = await nextcloudClient.ocs({ auth, method: 'POST', path: `/apps/deck/api/v1.0/cards/${card}/comments`, body: { message } });
  const record = asRecord(data);
  if (isNil(record) || typeof record['id'] !== 'number') {
    throw unexpected('comment');
  }
  return {
    id: record['id'],
    message: values.textOf(record['message']) ?? message,
    actorId: values.textOf(record['actorId']) ?? '',
    creationDateTime: values.textOf(record['creationDateTime']) ?? '',
  };
}

function boardMembers(board: DeckBoard): DeckUser[] {
  const candidates = [board.owner, ...board.users, ...board.aclUsers];
  return candidates.filter((user, index) => user.uid.length > 0 && candidates.findIndex((other) => other.uid === user.uid) === index);
}

function boardUrl({ auth, board }: { auth: NextcloudAuthProps; board: number }): string {
  return nextcloudClient.webUrl({ auth, path: `/index.php/apps/deck/board/${board}` });
}

function cardUrl({ auth, board, card }: { auth: NextcloudAuthProps; board: number; card: number }): string {
  return nextcloudClient.webUrl({ auth, path: `/index.php/apps/deck/board/${board}/card/${card}` });
}

function summarizeCard({ auth, board, stack, card }: { auth: NextcloudAuthProps; board: number; stack: DeckStack | undefined; card: DeckCard }): DeckCardSummary {
  return {
    id: card.id,
    title: card.title,
    description: card.description,
    boardId: board,
    stackId: card.stackId,
    stackTitle: stack?.title ?? null,
    order: card.order,
    duedate: card.duedate,
    done: card.done,
    owner: card.owner,
    assignedUsers: card.assignedUsers,
    labels: card.labels,
    createdAt: card.createdAt > 0 ? new Date(card.createdAt * 1000).toISOString() : null,
    lastModified: card.lastModified > 0 ? new Date(card.lastModified * 1000).toISOString() : null,
    commentsCount: card.commentsCount,
    url: cardUrl({ auth, board, card: card.id }),
  };
}

function boardId(value: unknown): number {
  return positiveId({ value, what: 'board' });
}

function cardId(value: unknown): number {
  return positiveId({ value, what: 'card' });
}

function stackId(value: unknown): number {
  return positiveId({ value, what: 'column' });
}

function toIsoDate(value: string | undefined): string | undefined {
  if (isNil(value) || value.trim() === '') {
    return undefined;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new NextcloudApiError({ status: 0, message: `"${value}" is not a valid date and time.` });
  }
  return parsed.toISOString();
}

function positiveId({ value, what }: { value: unknown; what: string }): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new NextcloudApiError({ status: 0, message: `Select a ${what}; the ${what} ID must be a positive whole number.` });
  }
  return parsed;
}

function cardPath({ board, stack, card }: CardLocation): string {
  return `${API}/boards/${board}/stacks/${stack}/cards/${card}`;
}

function requireCard(value: unknown): DeckCard {
  const parsed = parseCard(value);
  if (isNil(parsed)) {
    throw unexpected('card');
  }
  return parsed;
}

function parseBoard(value: unknown): DeckBoard | undefined {
  const record = asRecord(value);
  if (isNil(record) || typeof record['id'] !== 'number' || typeof record['title'] !== 'string') {
    return undefined;
  }
  const permissions = asRecord(record['permissions']) ?? {};
  return {
    id: record['id'],
    title: record['title'],
    color: values.textOf(record['color']) ?? '',
    archived: record['archived'] === true,
    deletedAt: values.numberOf(record['deletedAt']) ?? 0,
    owner: parseUser(record['owner']) ?? { uid: '', displayName: '' },
    users: asArray(record['users']).map((entry) => parseUser(entry)).filter((user): user is DeckUser => !isNil(user)),
    aclUsers: asArray(record['acl']).flatMap((entry) => {
      const acl = asRecord(entry);
      const participant = parseUser(acl?.['participant']);
      return !isNil(acl) && acl['type'] === USER_PARTICIPANT && !isNil(participant) ? [participant] : [];
    }),
    permissions: {
      read: permissions['PERMISSION_READ'] === true,
      edit: permissions['PERMISSION_EDIT'] === true,
      manage: permissions['PERMISSION_MANAGE'] === true,
      share: permissions['PERMISSION_SHARE'] === true,
    },
  };
}

function parseStack(value: unknown): DeckStack | undefined {
  const record = asRecord(value);
  if (isNil(record) || typeof record['id'] !== 'number' || typeof record['title'] !== 'string') {
    return undefined;
  }
  return {
    id: record['id'],
    title: record['title'],
    order: values.numberOf(record['order']) ?? 0,
    deletedAt: values.numberOf(record['deletedAt']) ?? 0,
    cards: asArray(record['cards'])
      .map((entry) => parseCard(entry))
      .filter((card): card is DeckCard => !isNil(card) && !card.archived && card.deletedAt === 0)
      .sort((a, b) => a.order - b.order),
  };
}

function parseCard(value: unknown): DeckCard | undefined {
  const record = asRecord(value);
  if (isNil(record) || typeof record['id'] !== 'number' || typeof record['title'] !== 'string') {
    return undefined;
  }
  const owner = record['owner'];
  return {
    id: record['id'],
    title: record['title'],
    description: values.textOf(record['description']) ?? '',
    stackId: values.numberOf(record['stackId']) ?? 0,
    type: values.textOf(record['type']) ?? 'plain',
    owner: typeof owner === 'string' ? owner : parseUser(owner)?.uid ?? '',
    order: values.numberOf(record['order']) ?? 0,
    archived: record['archived'] === true,
    deletedAt: values.numberOf(record['deletedAt']) ?? 0,
    duedate: nullableString(record['duedate']),
    startdate: nullableString(record['startdate']),
    done: nullableString(record['done']),
    createdAt: values.numberOf(record['createdAt']) ?? 0,
    lastModified: values.numberOf(record['lastModified']) ?? 0,
    commentsCount: values.numberOf(record['commentsCount']) ?? 0,
    assignedUsers: asArray(record['assignedUsers']).flatMap((entry) => {
      const participant = parseUser(asRecord(entry)?.['participant']);
      return isNil(participant) ? [] : [participant.uid];
    }),
    labels: asArray(record['labels']).flatMap((entry) => {
      const label = asRecord(entry);
      return !isNil(label) && typeof label['title'] === 'string' ? [label['title']] : [];
    }),
  };
}

function parseUser(value: unknown): DeckUser | undefined {
  const record = asRecord(value);
  if (isNil(record) || typeof record['uid'] !== 'string') {
    return undefined;
  }
  return { uid: record['uid'], displayName: values.textOf(record['displayname']) ?? record['uid'] };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return values.isRecord(value) ? value : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}



function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function unexpected(what: string): NextcloudApiError {
  return new NextcloudApiError({ status: 0, message: `Deck answered with something that is not a ${what}. Check that the Deck app is up to date.` });
}

const API = '/index.php/apps/deck/api/v1.0';
const USER_PARTICIPANT = 0;

export type DeckUser = {
  uid: string;
  displayName: string;
};

export type DeckBoard = {
  id: number;
  title: string;
  color: string;
  archived: boolean;
  deletedAt: number;
  owner: DeckUser;
  users: DeckUser[];
  aclUsers: DeckUser[];
  permissions: { read: boolean; edit: boolean; manage: boolean; share: boolean };
};

export type DeckCard = {
  id: number;
  title: string;
  description: string;
  stackId: number;
  type: string;
  owner: string;
  order: number;
  archived: boolean;
  deletedAt: number;
  duedate: string | null;
  startdate: string | null;
  done: string | null;
  createdAt: number;
  lastModified: number;
  commentsCount: number;
  assignedUsers: string[];
  labels: string[];
};

export type DeckStack = {
  id: number;
  title: string;
  order: number;
  deletedAt: number;
  cards: DeckCard[];
};

export type DeckComment = {
  id: number;
  message: string;
  actorId: string;
  creationDateTime: string;
};

export type DeckCardSummary = {
  id: number;
  title: string;
  description: string;
  boardId: number;
  stackId: number;
  stackTitle: string | null;
  order: number;
  duedate: string | null;
  done: string | null;
  owner: string;
  assignedUsers: string[];
  labels: string[];
  createdAt: string | null;
  lastModified: string | null;
  commentsCount: number;
  url: string;
};

type CardLocation = {
  board: number;
  stack: number;
  card: number;
};

type CreateCardParams = {
  auth: NextcloudAuthProps;
  board: number;
  column: DeckStack;
  title: string;
  description?: string;
  duedate?: string;
};

type UpdateCardParams = {
  auth: NextcloudAuthProps;
  board: number;
  stack: number;
  card: DeckCard;
  changes: {
    title?: string;
    description?: string;
    duedate?: string | null;
    done?: string | null;
  };
};
