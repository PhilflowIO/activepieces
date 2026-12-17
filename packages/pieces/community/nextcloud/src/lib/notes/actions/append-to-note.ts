import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError } from '../../common/client';
import { notesApi } from '../api';
import { notesProps } from '../props';

export const appendToNoteAction = createAction({
  auth: nextcloudAuth,
  name: 'append_to_note',
  classification: 'WRITE',
  displayName: 'Append to Note',
  description: 'Adds text to the end of a note without overwriting changes made in the meantime.',
  audience: 'both',
  aiMetadata: {
    description:
      'Adds text to the end of one existing note in the Nextcloud Notes app, separated by a blank line by default. The note is read and written back only if nobody changed it in between; on a conflict it is read again and retried once, otherwise nothing is written and an error is returned. Each call adds the text again, so it is not idempotent.',
    idempotent: false,
  },
  props: {
    note: notesProps.note(),
    text: Property.LongText({ displayName: 'Text', description: 'Markdown is supported.', required: true }),
    separator: Property.StaticDropdown({
      displayName: 'Separator',
      required: false,
      defaultValue: 'blank_line',
      options: {
        options: [
          { label: 'Blank line', value: 'blank_line' },
          { label: 'New line', value: 'new_line' },
        ],
      },
    }),
  },
  async run({ auth, propsValue }) {
    const connection = nextcloudConnection.toProps(auth);
    const id = notesApi.noteId(propsValue.note);
    const text = propsValue.text.trim();
    if (text.length === 0) {
      throw new NextcloudApiError({ status: 0, message: 'There is no text to add.' });
    }
    await notesApi.requireNotes(connection);
    const { note, attempts } = await notesApi.appendText({
      auth: connection,
      id,
      text,
      separator: propsValue.separator === 'new_line' ? '\n' : '\n\n',
    });
    return { ...notesApi.summarize({ auth: connection, note, withContent: true }), attempts };
  },
});
