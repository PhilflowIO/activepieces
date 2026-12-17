import { Property, createAction, isNil } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { DeckCard, deckApi } from '../api';
import { deckProps } from '../props';

export const updateCardAction = createAction({
  auth: nextcloudAuth,
  name: 'update_card',
  classification: 'WRITE',
  displayName: 'Update Deck Card',
  description: 'Changes the title, description, due date or done state of a Deck card; fields left empty stay as they are. Use Remove Description or Remove Due Date to clear them.',
  audience: 'both',
  aiMetadata: {
    description:
      'Changes one existing card in Nextcloud Deck: its title, Markdown description (replaced, not appended), due date or done state. The card is read first and every field that is empty or not given keeps its current value, including labels, assignees and the start date; an empty New Description never erases the description, only Remove Description does, and only Remove Due Date erases the due date. Repeating the same call leaves the card unchanged, so it is idempotent.',
    idempotent: true,
  },
  props: {
    board: deckProps.board(),
    card: deckProps.card(),
    title: Property.ShortText({ displayName: 'New Title', required: false }),
    description: Property.LongText({ displayName: 'New Description', description: 'Replaces the whole description. Markdown is supported. Leave empty to keep the current description.', required: false }),
    clearDescription: Property.Checkbox({ displayName: 'Remove Description', description: 'Empties the description. Cannot be combined with New Description.', required: false, defaultValue: false }),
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
    const description = descriptionChange({ value: propsValue.description, clear: propsValue.clearDescription === true });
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
        description,
        duedate,
        done: doneValue({ choice: propsValue.done, card: current }),
      },
    });
    return deckApi.summarizeCard({ auth: connection, board, stack, card: updated });
  },
});

function descriptionChange({ value, clear }: { value: string | undefined; clear: boolean }): string | undefined {
  const given = !isNil(value) && value.trim().length > 0;
  if (clear && given) {
    throw new NextcloudApiError({ status: 0, message: 'Set either New Description or Remove Description, not both.' });
  }
  if (clear) {
    return '';
  }
  return given ? value : undefined;
}

function doneValue({ choice, card }: { choice: string | undefined; card: DeckCard }): string | null | undefined {
  if (choice === 'done') {
    return card.done ?? new Date().toISOString();
  }
  if (choice === 'open') {
    return null;
  }
  return undefined;
}
