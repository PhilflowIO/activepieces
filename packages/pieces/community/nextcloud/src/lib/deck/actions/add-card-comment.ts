import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { deckApi } from '../api';
import { deckProps } from '../props';

export const addCardCommentAction = createAction({
  auth: nextcloudAuth,
  name: 'add_card_comment',
  classification: 'WRITE',
  displayName: 'Comment on Deck Card',
  description: 'Adds a comment to a Deck card.',
  audience: 'both',
  aiMetadata: {
    description:
      'Posts a comment, as the connected user, on one existing card in Nextcloud Deck; board members see it and may be notified. At most 1000 characters. Each call adds another comment, so it is not idempotent.',
    idempotent: false,
  },
  props: {
    board: deckProps.board(),
    card: deckProps.card(),
    message: Property.LongText({ displayName: 'Comment', description: 'Plain text, at most 1000 characters.', required: true }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const board = deckApi.boardId(propsValue.board);
    const card = deckApi.cardId(propsValue.card);
    const message = propsValue.message.trim();
    if (message.length === 0) {
      throw new NextcloudApiError({ status: 0, message: 'The comment cannot be empty.' });
    }
    if (message.length > MAX_COMMENT_LENGTH) {
      throw new NextcloudApiError({ status: 0, message: `Deck comments can have at most ${MAX_COMMENT_LENGTH} characters; this one has ${message.length}.` });
    }
    await deckApi.requireDeck(connection);
    await deckApi.locateCard({ auth: connection, board, card });
    const comment = await deckApi.addComment({ auth: connection, card, message });
    return { ...comment, cardId: card, boardId: board, url: deckApi.cardUrl({ auth: connection, board, card }) };
  },
});

const MAX_COMMENT_LENGTH = 1000;
