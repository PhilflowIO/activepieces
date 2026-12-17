import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { deckApi } from '../api';
import { deckProps } from '../props';

export const createCardAction = createAction({
  auth: nextcloudAuth,
  name: 'create_card',
  classification: 'WRITE',
  displayName: 'Create Deck Card',
  description: 'Creates a card in a column of a Deck board, optionally with a due date and an assignee.',
  audience: 'both',
  aiMetadata: {
    description:
      'Creates a new card in Nextcloud Deck, at the bottom of the chosen column of the chosen board, with a title, an optional Markdown description and due date, and optionally assigns one board member to it. Returns the card with a link. Each call creates another card, so it is not idempotent.',
    idempotent: false,
  },
  props: {
    board: deckProps.board(),
    stack: deckProps.stack({ required: true, displayName: 'Column', description: 'The column the card is created in.' }),
    title: Property.ShortText({ displayName: 'Title', required: true }),
    description: Property.LongText({ displayName: 'Description', description: 'Markdown is supported.', required: false }),
    duedate: Property.DateTime({ displayName: 'Due Date', required: false }),
    assignee: deckProps.user({ required: false, description: 'A board member to assign the card to.' }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const board = deckApi.boardId(propsValue.board);
    const stack = deckApi.stackId(propsValue.stack);
    const title = propsValue.title.trim();
    if (title.length === 0) {
      throw new NextcloudApiError({ status: 0, message: 'The card needs a title.' });
    }
    const assignee = typeof propsValue.assignee === 'string' ? propsValue.assignee.trim() : '';
    const duedate = deckApi.toIsoDate(propsValue.duedate);
    await deckApi.requireDeck(connection);
    const column = await deckApi.requireStack({ auth: connection, board, stack });
    const created = await deckApi.createCard({ auth: connection, board, stack: column.id, title, description: propsValue.description, duedate });
    if (assignee.length > 0) {
      await deckApi.assignUser({ auth: connection, board, stack, card: created.id, user: assignee });
    }
    const card = assignee.length > 0 ? { ...created, assignedUsers: [assignee] } : created;
    return deckApi.summarizeCard({ auth: connection, board, stack: column, card });
  },
});
