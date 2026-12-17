import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { notesApi } from '../api';

export const listNotesAction = createAction({
  auth: nextcloudAuth,
  name: 'list_notes',
  classification: 'READ',
  displayName: 'List Notes',
  description: 'Read-only: lists your notes, newest change first, without their text.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Returns the notes of the connected user in the Notes app, most recently changed first, optionally only one category: ID, title, category, favorite flag, last change and a link. The note text is not included. Changes nothing in Nextcloud.',
    idempotent: true,
  },
  props: {
    category: Property.ShortText({ displayName: 'Category', description: 'Only notes of this category. Leave empty for all notes.', required: false }),
    limit: Property.Number({ displayName: 'Limit', description: 'At most this many notes, 1 to 500. Default 50.', required: false, defaultValue: 50 }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const limit = nextcloudClient.clampLimit({ value: propsValue.limit, fallback: 50, max: 500 });
    await notesApi.requireNotes(connection);
    const notes = await notesApi.list({ auth: connection, category: propsValue.category?.trim() });
    return {
      total: notes.length,
      notes: notes.slice(0, limit).map((note) => notesApi.summarize({ auth: connection, note, withContent: false })),
    };
  },
});
