import { TriggerStrategy, createTrigger } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { newFilePolling } from '../new-file-polling';
import { filesProps } from '../props';

export const newFileInFolderTrigger = createTrigger({
  auth: nextcloudAuth,
  name: 'new_file_in_folder',
  classification: 'READ',
  displayName: 'New File in Folder',
  description: 'Triggers when a file appears directly in a folder.',
  aiMetadata: {
    description:
      'Read-only. Fires once for each file that newly appears directly in the chosen Nextcloud folder (uploaded, copied or moved in), with name, path, size, content type, fileId as id and a link (url). Subfolders are not watched and edits to existing files do not fire it. In a folder with more than 10,000 files, a file moved in from elsewhere with an older file ID may not fire. Polling-based, so a file arrives on the next poll.',
  },
  type: TriggerStrategy.POLLING,
  props: {
    folder: filesProps.folder({ displayName: 'Folder', description: 'The folder to watch. Leave empty for the top level.' }),
    subPath: filesProps.subPath({
      displayName: 'Subfolder',
      description: 'Optional path below the chosen folder, for example Inbox/Scans.',
      required: false,
    }),
  },
  sampleData: {
    id: '7391',
    name: 'invoice-2026-12.pdf',
    path: '/Inbox/invoice-2026-12.pdf',
    type: 'file',
    size: 48213,
    contentType: 'application/pdf',
    lastModified: '2026-12-16T23:55:50.000Z',
    etag: '031f1c506ced998a7dbcc77b6459ab23',
    fileId: '7391',
    favorite: false,
    url: 'https://cloud.example.com/index.php/f/7391',
  },
  outputSchema: {
    fields: [
      { key: 'id', label: 'ID', description: 'The Nextcloud file ID, unique per file.' },
      { key: 'name', label: 'Name' },
      { key: 'path', label: 'Path' },
      { key: 'size', label: 'Size', format: 'filesize' },
      { key: 'contentType', label: 'Content Type' },
      { key: 'lastModified', label: 'Last Modified', format: 'datetime' },
      { key: 'etag', label: 'ETag' },
      { key: 'url', label: 'Link', format: 'url' },
    ],
  },
  async onEnable(context) {
    await newFilePolling.onEnable({
      auth: nextcloudConnection.toProps(context.auth),
      path: filesProps.resolvePath({ folder: context.propsValue.folder, subPath: context.propsValue.subPath }),
      store: context.store,
      isRepublish: context.isRepublish,
    });
  },
  async onDisable() {
    return;
  },
  async run(context) {
    return newFilePolling.poll({
      auth: nextcloudConnection.toProps(context.auth),
      path: filesProps.resolvePath({ folder: context.propsValue.folder, subPath: context.propsValue.subPath }),
      store: context.store,
    });
  },
  async test(context) {
    return newFilePolling.test({
      auth: nextcloudConnection.toProps(context.auth),
      path: filesProps.resolvePath({ folder: context.propsValue.folder, subPath: context.propsValue.subPath }),
    });
  },
});
