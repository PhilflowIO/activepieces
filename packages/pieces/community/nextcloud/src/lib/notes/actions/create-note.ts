import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { notesApi } from '../api';

export const createNoteAction = createAction({
  auth: nextcloudAuth,
  name: 'create_note',
  classification: 'WRITE',
  displayName: 'Create Note',
  description: 'Creates a note in the Notes app.',
  audience: 'both',
  aiMetadata: {
    description:
      'Creates a new note in the Nextcloud Notes app of the connected user, with a title, Markdown text and an optional category (a folder; use "/" for subfolders). If a note with the same title exists in that category, Nextcloud adds a number to the new title. Each call creates another note, so it is not idempotent.',
    idempotent: false,
  },
  props: {
    title: Property.ShortText({ displayName: 'Title', required: true }),
    content: Property.LongText({ displayName: 'Text', description: 'Markdown is supported.', required: false }),
    category: Property.ShortText({ displayName: 'Category', description: 'Leave empty for no category. Use "/" for subcategories.', required: false }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const title = propsValue.title.trim();
    if (title.length === 0) {
      throw new NextcloudApiError({ status: 0, message: 'The note needs a title.' });
    }
    await notesApi.requireNotes(connection);
    const note = await notesApi.create({ auth: connection, title, content: propsValue.content ?? '', category: propsValue.category?.trim() ?? '' });
    return notesApi.summarize({ auth: connection, note, withContent: true });
  },
});
