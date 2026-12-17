import { appendToNoteAction } from './actions/append-to-note';
import { createNoteAction } from './actions/create-note';
import { listNotesAction } from './actions/list-notes';

export const notesActions = [listNotesAction, createNoteAction, appendToNoteAction];
export const notesTriggers = [];
