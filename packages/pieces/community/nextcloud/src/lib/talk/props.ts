import { Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
import { dropdowns } from '../common/dropdowns';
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
        return dropdowns.disabled('Connect your Nextcloud account first');
      }
      return dropdowns.loadOptions(async () => {
        const rooms = await talkApi.listRooms(nextcloudConnection.toProps(auth));
        return rooms
          .filter((room) => room.token.length > 0)
          .map((room) => ({ label: `${room.displayName} (${talkApi.roomTypeLabel(room.type)})`, value: room.token }));
      });
    },
  });
}


