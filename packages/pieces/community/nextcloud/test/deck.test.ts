import { afterEach, describe, expect, it, vi } from 'vitest';
import { addCardCommentAction } from '../src/lib/deck/actions/add-card-comment';
import { assignCardAction } from '../src/lib/deck/actions/assign-card';
import { createCardAction } from '../src/lib/deck/actions/create-card';
import { getCardAction } from '../src/lib/deck/actions/get-card';
import { listBoardsAction } from '../src/lib/deck/actions/list-boards';
import { listStacksAction } from '../src/lib/deck/actions/list-stacks';
import { moveCardAction } from '../src/lib/deck/actions/move-card';
import { updateCardAction } from '../src/lib/deck/actions/update-card';
import { deckActions, deckTriggers } from '../src/lib/deck';
import { newDeckCardTrigger } from '../src/lib/deck/triggers/new-deck-card';
import { RecordedRequest, SERVER, auth, mockFetch, ocsBody, reply, run } from './helpers';

const DECK = '/index.php/apps/deck/api/v1.0';
const CAPS = ocsBody({ capabilities: { deck: { version: '1.19.3', apiVersions: ['1.0', '1.1'] } } });

function card(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `Card ${id}`,
    description: `Text ${id}`,
    stackId: 99,
    type: 'plain',
    owner: { primaryKey: 'anna', uid: 'anna', displayname: 'Anna', type: 0 },
    order: id,
    archived: false,
    deletedAt: 0,
    duedate: '2026-12-31T10:00:00+00:00',
    startdate: '2026-12-18T08:00:00+00:00',
    done: null,
    createdAt: 1797465362,
    lastModified: 1797465362,
    commentsCount: 0,
    labels: [{ id: 1, title: 'Later' }],
    assignedUsers: [{ id: 5, participant: { primaryKey: 'anna', uid: 'anna', displayname: 'Anna', type: 0 }, cardId: id, type: 0 }],
    ...extra,
  };
}

function stacks(cards: { stack: number; cards: unknown[] }[]) {
  const titles: Record<number, string> = { 99: 'Open', 100: 'Doing', 101: 'Done' };
  return JSON.stringify(
    [99, 100, 101].map((id, index) => ({ id, title: titles[id], order: index, deletedAt: 0, cards: cards.find((entry) => entry.stack === id)?.cards ?? [] })),
  );
}

function board(extra: Record<string, unknown> = {}) {
  return {
    id: 27,
    title: 'Raven-Test',
    color: '0082c9',
    archived: false,
    deletedAt: 0,
    owner: { primaryKey: 'anna', uid: 'anna', displayname: 'Anna', type: 0 },
    users: [{ primaryKey: 'anna', uid: 'anna', displayname: 'Anna', type: 0 }],
    acl: [
      { participant: { primaryKey: 'ben', uid: 'ben', displayname: 'Ben', type: 0 }, type: 0 },
      { participant: { primaryKey: 'team', uid: 'team', displayname: 'Team', type: 1 }, type: 1 },
    ],
    permissions: { PERMISSION_READ: true, PERMISSION_EDIT: true, PERMISSION_MANAGE: false, PERMISSION_SHARE: false },
    ...extra,
  };
}

function route(routes: Record<string, (request: RecordedRequest) => Response>) {
  return mockFetch((request) => {
    if (request.url.pathname === '/ocs/v2.php/cloud/capabilities') {
      return reply({ body: CAPS });
    }
    const handler = routes[`${request.method} ${request.url.pathname}`];
    return handler ? handler(request) : reply({ status: 404, body: '{"message":"no route"}' });
  });
}

function json(value: unknown): Response {
  return reply({ body: JSON.stringify(value) });
}

function bodyOf(request: RecordedRequest | undefined): Record<string, unknown> {
  return JSON.parse(String(request?.body));
}

function memoryStore() {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (key: string) => data.get(key) ?? null,
    put: async (key: string, value: unknown) => {
      data.set(key, value);
      return value;
    },
    delete: async (key: string) => {
      data.delete(key);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deck area', () => {
  it('offers the eight actions and the polling trigger with the right classes', () => {
    expect(Object.fromEntries(deckActions.map((action) => [action.name, action.classification]))).toEqual({
      list_boards: 'READ',
      list_stacks: 'READ',
      get_card: 'READ',
      create_card: 'WRITE',
      update_card: 'WRITE',
      move_card: 'WRITE',
      assign_card: 'WRITE',
      add_card_comment: 'WRITE',
    });
    expect(deckTriggers.map((trigger) => [trigger.name, trigger.classification])).toEqual([['new_deck_card', 'READ']]);
  });

  it('says read-only in every reading description and shows the audience', () => {
    for (const action of deckActions) {
      expect(action.audience).toBe('both');
      const readOnly = action.description.startsWith('Read-only') && action.aiMetadata?.description.startsWith('Read-only');
      expect(readOnly).toBe(action.classification === 'READ');
    }
  });

  it('gives the trigger sample data and an output schema with a top-level id', () => {
    expect(newDeckCardTrigger.sampleData).toHaveProperty('id');
    expect(newDeckCardTrigger.outputSchema?.fields[0]?.key).toBe('id');
  });
});

describe('list_boards', () => {
  it('drops archived and deleted boards and links each board', async () => {
    const requests = route({
      [`GET ${DECK}/boards`]: () => json([board(), board({ id: 3, archived: true }), board({ id: 4, deletedAt: 1797000000 })]),
    });
    const result = await run(listBoardsAction, {});
    expect(result).toEqual({
      boards: [
        {
          id: 27,
          title: 'Raven-Test',
          color: '0082c9',
          owner: 'anna',
          permissions: { read: true, edit: true, manage: false, share: false },
          url: `${SERVER}/index.php/apps/deck/board/27`,
        },
      ],
    });
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
    expect(requests[1]?.headers['ocs-apirequest']).toBe('true');
  });

  it('names the missing Deck app clearly', async () => {
    mockFetch(() => reply({ body: ocsBody({ capabilities: {} }) }));
    await expect(run(listBoardsAction, {})).rejects.toThrow('The Deck app is not installed');
  });
});

describe('list_stacks', () => {
  it('returns columns in order with active cards and card links', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(132), card(131), card(133, { archived: true })] }]))),
    });
    const result = await run(listStacksAction, { board: 27 });
    expect(result).toMatchObject({
      boardId: 27,
      url: `${SERVER}/index.php/apps/deck/board/27`,
      stacks: [
        {
          id: 99,
          title: 'Open',
          cards: [
            { id: 131, title: 'Card 131', assignedUsers: ['anna'], labels: ['Later'], url: `${SERVER}/index.php/apps/deck/board/27/card/131` },
            { id: 132 },
          ],
        },
        { id: 100, cards: [] },
        { id: 101, cards: [] },
      ],
    });
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('refuses a board that is not an ID', async () => {
    route({});
    await expect(run(listStacksAction, { board: 'abc' })).rejects.toThrow('Select a board');
  });
});

describe('get_card', () => {
  it('finds the column of the card and returns it in full', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 100, cards: [card(131, { stackId: 100 })] }]))),
      [`GET ${DECK}/boards/27/stacks/100/cards/131`]: () => json(card(131, { stackId: 100 })),
    });
    const result = await run(getCardAction, { board: 27, card: 131 });
    expect(result).toMatchObject({ id: 131, stackId: 100, stackTitle: 'Doing', description: 'Text 131', createdAt: '2026-12-16T23:56:02.000Z' });
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('says so when the card is not on the board', async () => {
    route({ [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([]))) });
    await expect(run(getCardAction, { board: 27, card: 5 })).rejects.toThrow('Card 5 was not found on board 27');
  });
});

describe('create_card', () => {
  it('creates a plain card with an ISO due date and assigns the user', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(3, { order: 7 }), card(4, { order: 3 })] }]))),
      [`POST ${DECK}/boards/27/stacks/99/cards`]: () => json(card(140, { assignedUsers: [] })),
      [`PUT ${DECK}/boards/27/stacks/99/cards/140/assignUser`]: () => json({ id: 1, cardId: 140 }),
    });
    const result = await run(createCardAction, {
      board: 27,
      stack: 99,
      title: ' Prepare ',
      description: '**bold**',
      duedate: '2026-12-31T10:00:00+01:00',
      assignee: 'anna',
    });
    const create = requests.find((request) => request.method === 'POST');
    expect(bodyOf(create)).toEqual({ title: 'Prepare', type: 'plain', order: 8, description: '**bold**', duedate: '2026-12-31T09:00:00.000Z' });
    expect(bodyOf(requests.find((request) => request.url.pathname.endsWith('/assignUser')))).toEqual({ userId: 'anna' });
    expect(result).toMatchObject({ id: 140, assignedUsers: ['anna'], url: `${SERVER}/index.php/apps/deck/board/27/card/140` });
  });

  it('skips the assignment when no user is chosen and rejects a bad date before writing', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([]))),
      [`POST ${DECK}/boards/27/stacks/99/cards`]: () => json(card(141, { assignedUsers: [] })),
    });
    await run(createCardAction, { board: 27, stack: 99, title: 'Plain' });
    expect(requests.filter((request) => request.url.pathname.endsWith('/assignUser'))).toHaveLength(0);
    expect(bodyOf(requests.find((request) => request.method === 'POST'))).toMatchObject({ description: '', duedate: null, order: 0 });
    await expect(run(createCardAction, { board: 27, stack: 99, title: 'X', duedate: 'tomorrow-ish' })).rejects.toThrow('not a valid date');
  });

  it('refuses a column of another board before writing anything', async () => {
    const requests = route({ [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([]))) });
    await expect(run(createCardAction, { board: 27, stack: 555, title: 'Elsewhere' })).rejects.toThrow('Column 555 does not belong to board 27');
    expect(requests.filter((request) => request.method !== 'GET')).toHaveLength(0);
  });
});

describe('update_card', () => {
  it('reads the card and sends every field so Deck does not reset the rest', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 100, cards: [card(131, { stackId: 100 })] }]))),
      [`GET ${DECK}/boards/27/stacks/100/cards/131`]: () => json(card(131, { stackId: 100 })),
      [`PUT ${DECK}/boards/27/stacks/100/cards/131`]: (request) => json({ ...card(131, { stackId: 100 }), ...bodyOf(request), owner: 'anna' }),
    });
    await run(updateCardAction, { board: 27, card: 131, title: 'Renamed', done: 'done' });
    const put = requests.find((request) => request.method === 'PUT');
    const sent = bodyOf(put);
    expect(sent).toMatchObject({
      title: 'Renamed',
      type: 'plain',
      owner: 'anna',
      order: 131,
      description: 'Text 131',
      duedate: '2026-12-31T10:00:00+00:00',
      startdate: '2026-12-18T08:00:00+00:00',
      archived: false,
    });
    expect(typeof sent['done']).toBe('string');
  });

  it('clears the due date and reopens the card on request', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }]))),
      [`GET ${DECK}/boards/27/stacks/99/cards/131`]: () => json(card(131, { done: '2026-12-17T10:00:00+00:00' })),
      [`PUT ${DECK}/boards/27/stacks/99/cards/131`]: (request) => json({ ...card(131), ...bodyOf(request) }),
    });
    await run(updateCardAction, { board: 27, card: 131, clearDuedate: true, done: 'open' });
    expect(bodyOf(requests.find((request) => request.method === 'PUT'))).toMatchObject({ duedate: null, done: null, title: 'Card 131' });
  });

  it('keeps the description for an empty or blank value and empties it only on Remove Description', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }]))),
      [`GET ${DECK}/boards/27/stacks/99/cards/131`]: () => json(card(131)),
      [`PUT ${DECK}/boards/27/stacks/99/cards/131`]: (request) => json({ ...card(131), ...bodyOf(request) }),
    });
    await run(updateCardAction, { board: 27, card: 131, description: '' });
    await run(updateCardAction, { board: 27, card: 131, description: '  \n ' });
    await run(updateCardAction, { board: 27, card: 131, clearDescription: true });
    const sent = requests.filter((request) => request.method === 'PUT').map((request) => bodyOf(request)['description']);
    expect(sent).toEqual(['Text 131', 'Text 131', '']);
    await expect(run(updateCardAction, { board: 27, card: 131, description: 'New', clearDescription: true })).rejects.toThrow('not both');
  });

  it('keeps an existing done date when marking done again', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }]))),
      [`GET ${DECK}/boards/27/stacks/99/cards/131`]: () => json(card(131, { done: '2026-12-17T10:00:00+00:00' })),
      [`PUT ${DECK}/boards/27/stacks/99/cards/131`]: (request) => json({ ...card(131), ...bodyOf(request) }),
    });
    await run(updateCardAction, { board: 27, card: 131, done: 'done' });
    expect(bodyOf(requests.find((request) => request.method === 'PUT'))['done']).toBe('2026-12-17T10:00:00+00:00');
  });
});

describe('move_card', () => {
  it('names the target column in the path and the body and appends at the bottom', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }, { stack: 100, cards: [card(7, { stackId: 100, order: 4 })] }]))),
      [`PUT ${DECK}/boards/27/stacks/100/cards/131/reorder`]: () => json([]),
      [`GET ${DECK}/boards/27/stacks/100/cards/131`]: () => json(card(131, { stackId: 100, order: 5 })),
    });
    const result = await run(moveCardAction, { board: 27, card: 131, stack: 100 });
    expect(bodyOf(requests.find((request) => request.url.pathname.endsWith('/reorder')))).toEqual({ stackId: 100, order: 5 });
    expect(result).toMatchObject({ id: 131, stackId: 100, stackTitle: 'Doing', previousStackId: 99, previousStackTitle: 'Open' });
  });

  it('reports a move Deck did not carry out', async () => {
    route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }]))),
      [`PUT ${DECK}/boards/27/stacks/101/cards/131/reorder`]: () => json([]),
      [`GET ${DECK}/boards/27/stacks/101/cards/131`]: () => json(card(131)),
    });
    await expect(run(moveCardAction, { board: 27, card: 131, stack: 101, position: 0 })).rejects.toThrow('did not move card 131');
  });

  it('refuses a column of another board', async () => {
    route({ [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }]))) });
    await expect(run(moveCardAction, { board: 27, card: 131, stack: 555 })).rejects.toThrow('does not belong to board 27');
  });
});

describe('assign_card', () => {
  it('assigns a new user and leaves an assigned user alone', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }]))),
      [`GET ${DECK}/boards/27/stacks/99/cards/131`]: () => json(card(131)),
      [`PUT ${DECK}/boards/27/stacks/99/cards/131/assignUser`]: () => json({ id: 9 }),
    });
    const fresh = await run(assignCardAction, { board: 27, card: 131, user: 'ben' });
    expect(fresh).toMatchObject({ alreadyAssigned: false, assignedUsers: ['anna', 'ben'] });
    const again = await run(assignCardAction, { board: 27, card: 131, user: 'anna' });
    expect(again).toMatchObject({ alreadyAssigned: true, assignedUsers: ['anna'] });
    expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
  });
});

describe('add_card_comment', () => {
  it('posts the message through OCS after checking the card is on the board', async () => {
    const requests = route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(131)] }]))),
      'POST /ocs/v2.php/apps/deck/api/v1.0/cards/131/comments': () =>
        reply({ body: ocsBody({ id: 6491, objectId: 131, message: 'Hello', actorId: 'anna', creationDateTime: '2026-12-16T23:56:44+00:00' }) }),
    });
    const result = await run(addCardCommentAction, { board: 27, card: 131, message: ' Hello ' });
    const post = requests.find((request) => request.method === 'POST');
    expect(bodyOf(post)).toEqual({ message: 'Hello' });
    expect(post?.url.searchParams.get('format')).toBe('json');
    expect(result).toEqual({
      id: 6491,
      message: 'Hello',
      actorId: 'anna',
      creationDateTime: '2026-12-16T23:56:44+00:00',
      cardId: 131,
      boardId: 27,
      url: `${SERVER}/index.php/apps/deck/board/27/card/131`,
    });
  });

  it('refuses an empty or overlong comment before calling Nextcloud', async () => {
    const requests = route({});
    await expect(run(addCardCommentAction, { board: 27, card: 131, message: '  ' })).rejects.toThrow('cannot be empty');
    await expect(run(addCardCommentAction, { board: 27, card: 131, message: 'x'.repeat(1001) })).rejects.toThrow('at most 1000');
    expect(requests).toHaveLength(0);
  });
});

describe('dropdowns', () => {
  it('lists board members from owner, users and user shares without groups', async () => {
    route({ [`GET ${DECK}/boards/27`]: () => json(board()) });
    const state = await createCardAction.props.assignee.options({ auth, board: 27 }, { searchValue: undefined } as never);
    expect(state.options).toEqual([
      { label: 'Anna (anna)', value: 'anna' },
      { label: 'Ben (ben)', value: 'ben' },
    ]);
  });

  it('waits for a board before loading columns', async () => {
    const requests = route({});
    const state = await createCardAction.props.stack.options({ auth, board: undefined }, {} as never);
    expect(state).toMatchObject({ disabled: true, placeholder: 'Select a board first' });
    expect(requests).toHaveLength(0);
  });
});

describe('new_deck_card trigger', () => {
  it('remembers the newest card on enable and then emits only newer cards, oldest first', async () => {
    let current = [card(131)];
    route({ [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: current }]))) });
    const store = memoryStore();
    const context = { auth, propsValue: { board: 27 }, store };
    await newDeckCardTrigger.onEnable(context as never);
    expect(store.data.get('new_deck_card_state')).toEqual({ highestId: 131 });
    expect(await newDeckCardTrigger.run(context as never)).toEqual([]);
    current = [card(131), card(135), card(133)];
    const fresh = await newDeckCardTrigger.run(context as never);
    expect(fresh).toMatchObject([{ id: 133, url: `${SERVER}/index.php/apps/deck/board/27/card/133` }, { id: 135 }]);
    expect(await newDeckCardTrigger.run(context as never)).toEqual([]);
  });

  it('filters by column but counts cards of the whole board as seen', async () => {
    route({
      [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(140)] }, { stack: 100, cards: [card(141, { stackId: 100 })] }]))),
    });
    const store = memoryStore();
    await store.put('new_deck_card_state', { highestId: 131 });
    const fresh = await newDeckCardTrigger.run({ auth, propsValue: { board: 27, stack: 100 }, store } as never);
    expect(fresh).toMatchObject([{ id: 141, stackTitle: 'Doing' }]);
    expect(store.data.get('new_deck_card_state')).toEqual({ highestId: 141 });
  });

  it('starts quietly when no state exists yet', async () => {
    route({ [`GET ${DECK}/boards/27/stacks`]: () => json(JSON.parse(stacks([{ stack: 99, cards: [card(150)] }]))) });
    const store = memoryStore();
    expect(await newDeckCardTrigger.run({ auth, propsValue: { board: 27 }, store } as never)).toEqual([]);
    expect(store.data.get('new_deck_card_state')).toEqual({ highestId: 150 });
  });
});
