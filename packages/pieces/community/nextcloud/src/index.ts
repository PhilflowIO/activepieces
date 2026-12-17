import { PieceCategory, createPiece } from '@activepieces/pieces-framework';
import { nextcloudAuth } from './lib/auth';
import { deckActions, deckTriggers } from './lib/deck';
import { filesActions, filesTriggers } from './lib/files';
import { forumActions, forumTriggers } from './lib/forum';
import { notesActions, notesTriggers } from './lib/notes';
import { searchActions, searchTriggers } from './lib/search';
import { talkActions, talkTriggers } from './lib/talk';

export const nextcloud = createPiece({
  displayName: 'Nextcloud',
  description: 'Self-hosted collaboration platform: search, files, share links, Deck, Talk, Forum and Notes, with the rights of the connected user.',
  minimumSupportedRelease: '0.88.2',
  logoUrl: 'https://raw.githubusercontent.com/nextcloud/server/master/core/img/logo/logo.png',
  categories: [PieceCategory.PRODUCTIVITY, PieceCategory.COMMUNICATION],
  auth: nextcloudAuth,
  authors: ['PhilflowIO'],
  actions: [...searchActions, ...filesActions, ...deckActions, ...talkActions, ...forumActions, ...notesActions],
  triggers: [...filesTriggers, ...deckTriggers, ...talkTriggers, ...searchTriggers, ...forumTriggers, ...notesTriggers],
});
