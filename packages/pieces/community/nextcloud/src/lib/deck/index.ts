import { addCardCommentAction } from './actions/add-card-comment';
import { assignCardAction } from './actions/assign-card';
import { createCardAction } from './actions/create-card';
import { getCardAction } from './actions/get-card';
import { listBoardsAction } from './actions/list-boards';
import { listStacksAction } from './actions/list-stacks';
import { moveCardAction } from './actions/move-card';
import { updateCardAction } from './actions/update-card';
import { newDeckCardTrigger } from './triggers/new-deck-card';

export const deckActions = [
  listBoardsAction,
  listStacksAction,
  getCardAction,
  createCardAction,
  updateCardAction,
  moveCardAction,
  assignCardAction,
  addCardCommentAction,
];
export const deckTriggers = [newDeckCardTrigger];
