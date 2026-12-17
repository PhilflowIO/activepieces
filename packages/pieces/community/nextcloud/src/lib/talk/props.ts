import { DropdownState, Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
import { talkApi } from './api';

export const talkProps = {
  conversation,
};

function conversation() {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName: 'Conversation',
    description: 'A Talk conversation you take part in.',
    required: true,
    refreshers: [],
    options: async ({ auth }) => {
      if (!auth) {
        return disabled('Connect your Nextcloud account first');
      }
      return loadOptions(async () => {
        const rooms = await talkApi.listRooms(nextcloudConnection.toProps(auth));
        return rooms
          .filter((room) => room.token.length > 0)
          .map((room) => ({ label: `${room.displayName} (${talkApi.roomTypeLabel(room.type)})`, value: room.token }));
      });
    },
  });
}

async function loadOptions<T>(load: () => Promise<{ label: string; value: T }[]>): Promise<DropdownState<T>> {
  try {
    const options = await load();
    return { disabled: false, options, placeholder: options.length === 0 ? 'Nothing found' : undefined };
  } catch (error) {
    return disabled(error instanceof Error ? error.message : 'Could not load the options');
  }
}

function disabled<T>(placeholder: string): DropdownState<T> {
  return { disabled: true, options: [], placeholder };
}
