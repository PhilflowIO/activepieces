import { Property, createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { filesApi } from '../files-api';
import { filesProps } from '../props';

export const createFolderAction = createAction({
  auth: nextcloudAuth,
  name: 'create_folder',
  classification: 'WRITE',
  displayName: 'Create Folder',
  description: 'Creates a folder, optionally with missing parent folders.',
  audience: 'both',
  aiMetadata: {
    description:
      'Creates a folder in Nextcloud. A folder that already exists is not an error: created is false and the existing folder is returned. With Create Missing Parent Folders on, every missing folder on the path is created too. Returns path, fileId and a link (url). Safe to repeat.',
    idempotent: true,
  },
  props: {
    folder: filesProps.folder({ displayName: 'Parent Folder', description: 'Where to create the new folder. Leave empty for the top level.' }),
    name: filesProps.subPath({
      displayName: 'New Folder',
      description: 'The name of the new folder, or a path such as Projects/2027/Q1.',
      required: true,
    }),
    createParents: Property.Checkbox({
      displayName: 'Create Missing Parent Folders',
      description: 'Also create the folders on the path that do not exist yet.',
      required: false,
      defaultValue: true,
    }),
  },
  async run({ auth, propsValue }) {
    const props = nextcloudConnection.toProps(auth);
    const user = await nextcloudClient.userId(props);
    return filesApi.createFolder({
      auth: props,
      user,
      path: filesProps.resolvePath({ folder: propsValue.folder, subPath: propsValue.name }),
      createParents: propsValue.createParents !== false,
    });
  },
});
