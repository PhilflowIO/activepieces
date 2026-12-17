import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { deckApi } from '../api';
import { deckProps } from '../props';

export const listStacksAction = createAction({
  auth: nextcloudAuth,
  name: 'list_stacks',
  classification: 'READ',
  displayName: 'List Deck Columns and Cards',
  description: 'Read-only: lists the columns of a Deck board with the cards in each column.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns the columns (stacks) of one Deck board in their order, each with its active cards: ID, title, due date, done date, assigned user IDs, label titles and a link to the card. Archived cards are left out. Changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {
    board: deckProps.board(),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const board = deckApi.boardId(propsValue.board);
    await deckApi.requireDeck(connection);
    const stacks = await deckApi.listStacks({ auth: connection, board });
    return {
      boardId: board,
      url: deckApi.boardUrl({ auth: connection, board }),
      stacks: stacks.map((stack) => ({
        id: stack.id,
        title: stack.title,
        order: stack.order,
        cards: stack.cards.map((card) => ({
          id: card.id,
          title: card.title,
          order: card.order,
          duedate: card.duedate,
          done: card.done,
          assignedUsers: card.assignedUsers,
          labels: card.labels,
          url: deckApi.cardUrl({ auth: connection, board, card: card.id }),
        })),
      })),
    };
  },
});
