import { createAction } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { nextcloudClient } from '../../common/client';
import { filesApi } from '../files-api';
import { filesProps } from '../props';

export const readFileAction = createAction({
  auth: nextcloudAuth,
  name: 'read_file',
  classification: 'READ',
  displayName: 'Read File',
  description: 'Read-only: reads a file. Text files come back as text, other files as a file you can pass to later steps.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read-only. Downloads one Nextcloud file by path. Text-like files (text, Markdown, CSV, JSON, XML and similar) are returned as content, cut after 1 MB with truncated true; other files are returned as a file reference plus metadata and a link (url) into Nextcloud. Changes nothing.',
    idempotent: true,
  },
  props: {
    folder: filesProps.folder({ displayName: 'Folder', description: 'The folder the file is in. Leave empty for the top level.' }),
    filePath: filesProps.subPath({
      displayName: 'File',
      description: 'The file name inside the chosen folder, or a longer path such as Reports/2026/summary.md.',
      required: true,
    }),
  },
  async run({ auth, propsValue, files }) {
    const props = nextcloudConnection.toProps(auth);
    const user = await nextcloudClient.userId(props);
    return filesApi.readFile({
      auth: props,
      user,
      path: filesProps.resolvePath({ folder: propsValue.folder, subPath: propsValue.filePath }),
      files,
    });
  },
});
