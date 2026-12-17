import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { deckApi } from '../api';

export const listBoardsAction = createAction({
  auth: nextcloudAuth,
  name: 'list_boards',
  classification: 'READ',
  displayName: 'List Deck Boards',
  description: 'Read-only: lists the Deck boards you can see, without archived or deleted ones.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns every active Deck board the connected user can see, with its ID, title, color, owner, what the user may do on it and a link to open it in Nextcloud. Changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {},
  async run({ auth }) {
    const connection = nextcloudConnection.toProps(auth);
    await deckApi.requireDeck(connection);
    const boards = await deckApi.listBoards(connection);
    return {
      boards: boards.map((board) => ({
        id: board.id,
        title: board.title,
        color: board.color,
        owner: board.owner.uid,
        permissions: board.permissions,
        url: deckApi.boardUrl({ auth: connection, board: board.id }),
      })),
    };
  },
});
