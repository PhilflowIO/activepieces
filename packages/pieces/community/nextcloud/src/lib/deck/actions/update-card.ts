import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { DeckCard, deckApi } from '../api';
import { deckProps } from '../props';

export const updateCardAction = createAction({
  auth: nextcloudAuth,
  name: 'update_card',
  classification: 'WRITE',
  displayName: 'Update Deck Card',
  description: 'Changes the title, description, due date or done state of a Deck card; fields left empty stay as they are.',
  audience: 'both',
  aiMetadata: {
    description:
      'Changes one existing card in Nextcloud Deck: its title, Markdown description (replaced, not appended), due date or done state. The card is read first and every field that is not given keeps its current value, including labels, assignees and the start date. Repeating the same call leaves the card unchanged, so it is idempotent.',
    idempotent: true,
  },
  props: {
    board: deckProps.board(),
    card: deckProps.card(),
    title: Property.ShortText({ displayName: 'New Title', required: false }),
    description: Property.LongText({ displayName: 'New Description', description: 'Replaces the whole description. Markdown is supported.', required: false }),
    duedate: Property.DateTime({ displayName: 'New Due Date', required: false }),
    clearDuedate: Property.Checkbox({ displayName: 'Remove Due Date', required: false, defaultValue: false }),
    done: Property.StaticDropdown({
      displayName: 'Done',
      required: false,
      defaultValue: 'unchanged',
      options: {
        options: [
          { label: 'Leave as it is', value: 'unchanged' },
          { label: 'Mark as done', value: 'done' },
          { label: 'Mark as not done', value: 'open' },
        ],
      },
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const board = deckApi.boardId(propsValue.board);
    const cardId = deckApi.cardId(propsValue.card);
    const title = propsValue.title?.trim();
    if (title === '') {
      throw new NextcloudApiError({ status: 0, message: 'A card title cannot be empty.' });
    }
    const duedate = propsValue.clearDuedate === true ? null : deckApi.toIsoDate(propsValue.duedate);
    await deckApi.requireDeck(connection);
    const { stack } = await deckApi.locateCard({ auth: connection, board, card: cardId });
    const current = await deckApi.getCard({ auth: connection, board, stack: stack.id, card: cardId });
    const updated = await deckApi.updateCard({
      auth: connection,
      board,
      stack: stack.id,
      card: current,
      changes: {
        title,
        description: propsValue.description,
        duedate,
        done: doneValue({ choice: propsValue.done, card: current }),
      },
    });
    return deckApi.summarizeCard({ auth: connection, board, stack, card: updated });
  },
});

function doneValue({ choice, card }: { choice: string | undefined; card: DeckCard }): string | null | undefined {
  if (choice === 'done') {
    return card.done ?? new Date().toISOString();
  }
  if (choice === 'open') {
    return null;
  }
  return undefined;
}
