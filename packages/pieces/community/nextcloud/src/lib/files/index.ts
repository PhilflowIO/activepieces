import { createFolderAction } from './actions/create-folder';
import { createShareLinkAction } from './actions/create-share-link';
import { listFolderAction } from './actions/list-folder';
import { readFileAction } from './actions/read-file';
import { uploadFileAction } from './actions/upload-file';
import { newFileInFolderTrigger } from './triggers/new-file-in-folder';

export const filesActions = [listFolderAction, readFileAction, uploadFileAction, createFolderAction, createShareLinkAction];
export const filesTriggers = [newFileInFolderTrigger];
