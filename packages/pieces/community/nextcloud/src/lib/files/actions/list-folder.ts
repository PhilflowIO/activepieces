import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { filesDav } from '../dav';
import { filesProps } from '../props';

export const listFolderAction = createAction({
  auth: nextcloudAuth,
  name: 'list_folder',
  classification: 'READ',
  displayName: 'List Folder',
  description: 'Read-only: lists the files and subfolders directly inside a folder.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Lists what is directly inside one Nextcloud folder (not recursive): name, path, type file or folder, size, content type, last modified, etag, fileId and a link (url) into Nextcloud. Empty Folder and Subfolder means the top level. Changes nothing.',
    idempotent: true,
  },
  props: {
    folder: filesProps.folder({ displayName: 'Folder', description: 'Leave empty for the top level of your files.' }),
    subPath: filesProps.subPath({
      displayName: 'Subfolder',
      description: 'Optional path below the chosen folder, for example Reports/2026. Use it for folders deeper than the list shows.',
      required: false,
    }),
  },
  async run({ auth, propsValue }) {
    const props = nextcloudConnection.toProps(auth);
    const path = filesProps.resolvePath({ folder: propsValue.folder, subPath: propsValue.subPath });
    const user = await nextcloudClient.userId(props);
    const listing = await filesDav.list({ auth: props, user, path });
    return {
      path,
      url: listing.folder?.url ?? nextcloudClient.webUrl({ auth: props, path: `/index.php/apps/files/?dir=${encodeURIComponent(path)}` }),
      count: listing.entries.length,
      entries: listing.entries,
    };
  },
});
