import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { deckApi } from '../api';
import { deckProps } from '../props';

export const getCardAction = createAction({
  auth: nextcloudAuth,
  name: 'get_card',
  classification: 'READ',
  displayName: 'Get Deck Card',
  description: 'Read-only: returns one Deck card with its description, column, dates, assignees and labels.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns one active card of a Deck board in full: title, Markdown description, column, due and done dates, owner, assigned user IDs, label titles, comment count and a link to the card. Changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {
    board: deckProps.board(),
    card: deckProps.card(),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const board = deckApi.boardId(propsValue.board);
    const card = deckApi.cardId(propsValue.card);
    await deckApi.requireDeck(connection);
    const { stack } = await deckApi.locateCard({ auth: connection, board, card });
    const details = await deckApi.getCard({ auth: connection, board, stack: stack.id, card });
    return deckApi.summarizeCard({ auth: connection, board, stack, card: details });
  },
});
