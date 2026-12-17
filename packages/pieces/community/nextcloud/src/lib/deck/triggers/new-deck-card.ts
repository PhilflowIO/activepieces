import { Store, TriggerStrategy, createTrigger, isNil } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudAuthProps } from '../../common/client';
import { pollingGuard } from '../../common/polling-guard';
import { values } from '../../common/values';
import { DeckCardSummary, deckApi } from '../api';
import { deckProps } from '../props';

export const newDeckCardTrigger = createTrigger({
  auth: nextcloudAuth,
  name: 'new_deck_card',
  classification: 'READ',
  displayName: 'New Deck Card',
  description: 'Triggers when a card is created on a Deck board, optionally only in one column.',
  aiMetadata: {
    description:
      'Read-only polling. Fires once for each card created on the chosen Deck board since the last poll, optionally only for cards that are in the chosen column when polled. Cards that already existed and are only moved or edited do not fire it. Each event carries the card ID as id.',
  },
  type: TriggerStrategy.POLLING,
  props: {
    board: deckProps.board(),
    stack: deckProps.stack({ required: false, displayName: 'Column', description: 'Only cards in this column. Leave empty for the whole board.' }),
  },
  sampleData: {
    id: 131,
    title: 'Prepare the workshop',
    description: 'Agenda and **materials**',
    boardId: 27,
    stackId: 99,
    stackTitle: 'Open',
    order: 999,
    duedate: '2026-12-31T10:00:00+00:00',
    done: null,
    owner: 'anna',
    assignedUsers: ['anna'],
    labels: ['Action needed'],
    createdAt: '2026-12-17T09:15:00.000Z',
    lastModified: '2026-12-17T09:15:00.000Z',
    commentsCount: 0,
    url: 'https://cloud.example.com/index.php/apps/deck/board/27/card/131',
  },
  outputSchema: {
    fields: [
      { key: 'id', label: 'Card ID' },
      { key: 'title', label: 'Title' },
      { key: 'description', label: 'Description' },
      { key: 'boardId', label: 'Board ID' },
      { key: 'stackId', label: 'Column ID' },
      { key: 'stackTitle', label: 'Column' },
      { key: 'duedate', label: 'Due Date', format: 'datetime' },
      { key: 'done', label: 'Done At', format: 'datetime' },
      { key: 'owner', label: 'Created By' },
      { key: 'assignedUsers', label: 'Assigned Users' },
      { key: 'labels', label: 'Labels' },
      { key: 'createdAt', label: 'Created At', format: 'datetime' },
      { key: 'url', label: 'Link', format: 'url' },
    ],
  },
  async onEnable({ auth, propsValue, store, isRepublish }) {
    await pollingGuard.reset({ store });
    if (isRepublish && !isNil(await store.get<unknown>(STATE_KEY))) {
      return;
    }
    const connection = nextcloudConnection.toProps(auth);
    await pollingGuard.guarded({
      store,
      request: async () => {
        await deckApi.requireDeck(connection);
        const snapshot = await loadCards({ auth: connection, board: deckApi.boardId(propsValue.board), stack: optionalStack(propsValue.stack) });
        await store.put(STATE_KEY, { highestId: snapshot.highestId });
      },
    });
  },
  async onDisable({ store }) {
    await store.delete(STATE_KEY);
  },
  async run({ auth, propsValue, store }) {
    const board = deckApi.boardId(propsValue.board);
    const stack = optionalStack(propsValue.stack);
    return pollingGuard.guarded({ store, request: () => poll({ auth: nextcloudConnection.toProps(auth), board, stack, store }) });
  },
  async test({ auth, propsValue }) {
    const snapshot = await loadCards({ auth: nextcloudConnection.toProps(auth), board: deckApi.boardId(propsValue.board), stack: optionalStack(propsValue.stack) });
    return [...snapshot.cards].sort((a, b) => b.id - a.id).slice(0, TEST_ITEMS);
  },
});

async function poll({ auth, board, stack, store }: { auth: NextcloudAuthProps; board: number; stack: number | undefined; store: Store }): Promise<DeckCardSummary[]> {
  const known = highestIdOf(await store.get<unknown>(STATE_KEY));
  const snapshot = await loadCards({ auth, board, stack });
  if (isNil(known)) {
    await store.put(STATE_KEY, { highestId: snapshot.highestId });
    return [];
  }
  const fresh = snapshot.cards.filter((card) => card.id > known).sort((a, b) => a.id - b.id);
  await store.put(STATE_KEY, { highestId: Math.max(known, snapshot.highestId) });
  return fresh;
}

function highestIdOf(state: unknown): number | undefined {
  return values.isRecord(state) ? values.numberOf(state['highestId']) : undefined;
}

async function loadCards({ auth, board, stack }: { auth: NextcloudAuthProps; board: number; stack: number | undefined }): Promise<{ cards: DeckCardSummary[]; highestId: number }> {
  const stacks = await deckApi.listStacks({ auth, board });
  const highestId = stacks.flatMap((entry) => entry.cards).reduce((highest, card) => Math.max(highest, card.id), 0);
  const cards = stacks
    .filter((entry) => isNil(stack) || entry.id === stack)
    .flatMap((entry) => entry.cards.map((card) => deckApi.summarizeCard({ auth, board, stack: entry, card })));
  return { cards, highestId };
}

function optionalStack(value: unknown): number | undefined {
  return isNil(value) || value === '' ? undefined : deckApi.stackId(value);
}

const STATE_KEY = 'new_deck_card_state';
const TEST_ITEMS = 5;
