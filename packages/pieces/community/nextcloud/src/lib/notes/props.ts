import { Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
import { dropdowns } from '../common/dropdowns';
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
        return dropdowns.disabled<number>('Connect your Nextcloud account first');
      }
      return dropdowns.loadOptions(async () => {
        const notes = await notesApi.list({ auth: nextcloudConnection.toProps(auth) });
        return notes.map((entry) => ({ label: entry.category === '' ? entry.title : `${entry.title} (${entry.category})`, value: entry.id }));
      });
    },
  });
}
