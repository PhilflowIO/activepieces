import { ApFile, Property, createAction, isNil } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../../auth';
import { NextcloudApiError, nextcloudClient } from '../../common/client';
import { filesApi } from '../files-api';
import { filesProps } from '../props';

export const uploadFileAction = createAction({
  auth: nextcloudAuth,
  name: 'upload_file',
  classification: 'WRITE',
  displayName: 'Upload File',
  description: 'Uploads a file or a text into a Nextcloud folder.',
  audience: 'both',
  aiMetadata: {
    description:
      'Creates a file in Nextcloud, in the chosen folder, from either a file or a text. The name is File Name; when File Name is empty the name of the uploaded file is used, and a text needs a File Name. With Overwrite off it refuses when the name is already taken; with Overwrite on it replaces that file and File Name must be given explicitly, so a file is never replaced under a name taken from the attachment. Files above 10 MB are sent in parts. Returns path, fileId and a link (url). Repeating it with Overwrite on gives the same result.',
    idempotent: false,
  },
  props: {
    folder: filesProps.folder({ displayName: 'Folder', description: 'Where to put the file. Leave empty for the top level.' }),
    subPath: filesProps.subPath({
      displayName: 'Subfolder',
      description: 'Optional path below the chosen folder, for example Reports/2026. The folder must exist.',
      required: false,
    }),
    fileName: Property.ShortText({
      displayName: 'File Name',
      description: 'For example report.pdf. When empty, the name of the uploaded file is used. Required for Text and when Overwrite is on.',
      required: false,
    }),
    file: Property.File({ displayName: 'File', description: 'The file to upload. Set this or Text.', required: false }),
    text: Property.LongText({ displayName: 'Text', description: 'Text to store as the file content. Set this or File.', required: false }),
    overwrite: Property.Checkbox({
      displayName: 'Overwrite',
      description: 'Replace a file with the same name; needs an explicit File Name. When off, the upload is refused if the name is taken.',
      required: false,
      defaultValue: false,
    }),
  },
  async run({ auth, propsValue }) {
    const content = contentOf({ file: propsValue.file, text: propsValue.text });
    const overwrite = propsValue.overwrite === true;
    const fileName = chooseFileName({ given: propsValue.fileName, attachment: content.name, overwrite });
    const props = nextcloudConnection.toProps(auth);
    const user = await nextcloudClient.userId(props);
    return filesApi.upload({
      auth: props,
      user,
      folder: filesProps.resolvePath({ folder: propsValue.folder, subPath: propsValue.subPath }),
      fileName,
      data: content.data,
      contentType: content.contentType,
      overwrite,
    });
  },
});

function chooseFileName({ given, attachment, overwrite }: { given: string | undefined | null; attachment: string | undefined; overwrite: boolean }): string {
  const explicit = (given ?? '').trim();
  if (explicit.length > 0) {
    return explicit;
  }
  if (overwrite) {
    throw new NextcloudApiError({ status: 0, message: 'Overwrite is on, so enter the File Name of the file to replace. The name of the uploaded file is not used for replacing.' });
  }
  const fallback = (attachment ?? '').trim();
  if (fallback.length === 0) {
    throw new NextcloudApiError({ status: 0, message: 'Enter a file name.' });
  }
  return fallback;
}

function contentOf({ file, text }: { file: ApFile | undefined | null; text: string | undefined | null }): { data: Buffer; name: string | undefined; contentType: string | undefined } {
  const hasText = !isNil(text) && text.length > 0;
  if (!isNil(file) && hasText) {
    throw new NextcloudApiError({ status: 0, message: 'Set either File or Text, not both.' });
  }
  if (!isNil(file)) {
    return { data: file.data, name: file.filename, contentType: undefined };
  }
  if (hasText) {
    return { data: Buffer.from(text, 'utf-8'), name: undefined, contentType: 'text/plain; charset=utf-8' };
  }
  throw new NextcloudApiError({ status: 0, message: 'Set File or Text with the content to upload.' });
}
