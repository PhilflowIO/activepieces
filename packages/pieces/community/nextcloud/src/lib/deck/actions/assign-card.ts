import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { deckApi } from '../api';
import { deckProps } from '../props';

export const assignCardAction = createAction({
  auth: nextcloudAuth,
  name: 'assign_card',
  classification: 'WRITE',
  displayName: 'Assign Deck Card',
  description: 'Assigns a board member to a Deck card; other assignees stay.',
  audience: 'both',
  aiMetadata: {
    description:
      'Assigns one user, by Nextcloud user ID, to one existing card in Nextcloud Deck. The user must be a member of the board; existing assignees stay. A user who is already assigned is reported with alreadyAssigned true and nothing changes, so it is idempotent.',
    idempotent: true,
  },
  props: {
    board: deckProps.board(),
    card: deckProps.card(),
    user: deckProps.user({ required: true, description: 'The board member to assign.' }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const board = deckApi.boardId(propsValue.board);
    const card = deckApi.cardId(propsValue.card);
    const user = typeof propsValue.user === 'string' ? propsValue.user.trim() : '';
    if (user.length === 0) {
      throw new NextcloudApiError({ status: 0, message: 'Select the user to assign.' });
    }
    await deckApi.requireDeck(connection);
    const { stack } = await deckApi.locateCard({ auth: connection, board, card });
    const current = await deckApi.getCard({ auth: connection, board, stack: stack.id, card });
    const alreadyAssigned = current.assignedUsers.includes(user);
    if (!alreadyAssigned) {
      await deckApi.assignUser({ auth: connection, board, stack: stack.id, card, user });
    }
    const assignedUsers = alreadyAssigned ? current.assignedUsers : [...current.assignedUsers, user];
    return {
      ...deckApi.summarizeCard({ auth: connection, board, stack, card: { ...current, assignedUsers } }),
      assignedUser: user,
      alreadyAssigned,
    };
  },
});
