import { DropdownState, Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
import { nextcloudClient } from '../common/client';
import { filesDav } from './dav';

export const filesProps = {
  folder,
  subPath,
  resolvePath,
};

function folder({ displayName, description }: { displayName: string; description: string }) {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName,
    description,
    required: false,
    refreshers: [],
    options: async ({ auth }) => {
      if (!auth) {
        return disabled('Connect your Nextcloud first');
      }
      try {
        const props = nextcloudConnection.toProps(auth);
        const user = await nextcloudClient.userId(props);
        const listing = await filesDav.list({ auth: props, user, path: '/' });
        const folders = listing.entries.filter((entry) => entry.type === 'folder');
        return {
          disabled: false,
          options: [{ label: '/ (all files)', value: '/' }, ...folders.map((entry) => ({ label: entry.path, value: entry.path }))],
        };
      } catch (error) {
        return disabled(error instanceof Error ? error.message : 'Could not load the folders');
      }
    },
  });
}

function subPath({ displayName, description, required }: { displayName: string; description: string; required: boolean }) {
  return Property.ShortText({ displayName, description, required });
}

function resolvePath({ folder: base, subPath: rest }: { folder: string | undefined | null; subPath: string | undefined | null }): string {
  return nextcloudClient.normalizePath(`${base ?? ''}/${rest ?? ''}`);
}

function disabled(placeholder: string): DropdownState<string> {
  return { disabled: true, options: [], placeholder };
}
