import { Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
import { notesApi } from './api';

export const notesProps = {
  note,
};

function note() {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName: 'Note',
    description: 'One of your notes in the Notes app.',
    required: true,
    refreshers: [],
    options: async ({ auth }) => {
      if (!auth) {
        return { disabled: true, options: [], placeholder: 'Connect your Nextcloud account first' };
      }
      try {
        const notes = await notesApi.list({ auth: nextcloudConnection.toProps(auth) });
        return {
          disabled: false,
          options: notes.map((entry) => ({ label: entry.category === '' ? entry.title : `${entry.title} (${entry.category})`, value: entry.id })),
          placeholder: notes.length === 0 ? 'No notes found' : undefined,
        };
      } catch (error) {
        return { disabled: true, options: [], placeholder: error instanceof Error ? error.message : 'Could not load the notes' };
      }
    },
  });
}
