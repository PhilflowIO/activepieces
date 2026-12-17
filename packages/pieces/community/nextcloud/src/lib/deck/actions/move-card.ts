import { Property, createAction, isNil } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { deckApi } from '../api';
import { deckProps } from '../props';

export const moveCardAction = createAction({
  auth: nextcloudAuth,
  name: 'move_card',
  classification: 'WRITE',
  displayName: 'Move Deck Card',
  description: 'Moves a Deck card to another column of the same board.',
  audience: 'both',
  aiMetadata: {
    description:
      'Moves one existing card in Nextcloud Deck to a column of the same board, at the bottom unless a position is given (0 is the top). Moving a card to the column it is already in at the same position changes nothing, so it is idempotent.',
    idempotent: true,
  },
  props: {
    board: deckProps.board(),
    card: deckProps.card(),
    stack: deckProps.stack({ required: true, displayName: 'Target Column', description: 'The column the card is moved to.' }),
    position: Property.Number({ displayName: 'Position', description: '0 puts the card at the top. Leave empty for the bottom.', required: false }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const board = deckApi.boardId(propsValue.board);
    const card = deckApi.cardId(propsValue.card);
    const target = deckApi.stackId(propsValue.stack);
    await deckApi.requireDeck(connection);
    const { stack: from, stacks } = await deckApi.locateCard({ auth: connection, board, card });
    const destination = stacks.find((candidate) => candidate.id === target);
    if (isNil(destination)) {
      throw new NextcloudApiError({ status: 404, message: `Column ${target} does not belong to board ${board}.` });
    }
    const others = destination.cards.filter((entry) => entry.id !== card);
    const order = isNil(propsValue.position)
      ? others.reduce((highest, entry) => Math.max(highest, entry.order + 1), 0)
      : Math.max(0, Math.floor(propsValue.position));
    await deckApi.moveCard({ auth: connection, board, card, target, order });
    const moved = await deckApi.getCard({ auth: connection, board, stack: target, card });
    if (moved.stackId !== target) {
      throw new NextcloudApiError({ status: 0, message: `Deck did not move card ${card} to column "${destination.title}".` });
    }
    return { ...deckApi.summarizeCard({ auth: connection, board, stack: destination, card: moved }), previousStackId: from.id, previousStackTitle: from.title };
  },
});
