import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { filesApi } from '../files-api';
import { filesProps } from '../props';

export const createShareLinkAction = createAction({
  auth: nextcloudAuth,
  name: 'create_share_link',
  classification: 'WRITE',
  displayName: 'Create Share Link',
  description: 'Creates a public view-only link to a file or folder.',
  audience: 'both',
  aiMetadata: {
    description:
      'Creates a new public share link in Nextcloud for one file or folder. Anyone with the link can view and download it, nobody can change it. Optional expiration (date or days from today), password and label. The permissions Nextcloud actually granted are checked: if the link allows changing, adding or deleting, the action fails and names the share ID instead of reporting success. Each call creates another link, so it is not idempotent. Returns url, token, expiration, id, permissions and readOnly.',
    idempotent: false,
  },
  props: {
    folder: filesProps.folder({ displayName: 'Folder', description: 'The folder the item is in. Leave empty for the top level.' }),
    itemPath: filesProps.subPath({
      displayName: 'File or Subfolder',
      description: 'The name inside the chosen folder, or a longer path such as Reports/2026/summary.pdf. Leave empty to share the chosen folder itself.',
      required: false,
    }),
    expireDate: Property.DateTime({ displayName: 'Expiration Date', description: 'The link stops working after this day. A date with a time is read as that calendar day in German time (Europe/Berlin).', required: false }),
    expiresInDays: Property.Number({ displayName: 'Expires in Days', description: 'Alternative to Expiration Date: number of days from today, counted in German time (Europe/Berlin).', required: false }),
    password: Property.ShortText({ displayName: 'Password', description: 'Optional password visitors must enter.', required: false }),
    label: Property.ShortText({ displayName: 'Label', description: 'Optional name for the link, shown in Nextcloud.', required: false }),
  },
  async run({ auth, propsValue }) {
    return filesApi.createShareLink({
      auth: nextcloudConnection.toProps(auth),
      path: filesProps.resolvePath({ folder: propsValue.folder, subPath: propsValue.itemPath }),
      expireDate: propsValue.expireDate ?? undefined,
      expiresInDays: propsValue.expiresInDays ?? undefined,
      password: propsValue.password ?? undefined,
      label: propsValue.label ?? undefined,
    });
  },
});
