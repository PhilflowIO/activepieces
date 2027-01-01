import { AppConnectionValueForAuthProperty, PieceAuth, Property } from '@activepieces/pieces-framework';
import { NextcloudAuthProps, nextcloudClient } from './common/client';

export const nextcloudAuth = PieceAuth.CustomAuth({
  displayName: 'Connection',
  description: `
Works with any Nextcloud you can sign in to as a normal user, no admin rights needed.

1. In Nextcloud, open your avatar → **Personal settings** → **Security**.
2. Under **Devices & sessions**, enter a name such as "Raven" and click **Create new app password**.
3. Paste the address of your Nextcloud, your user name and the app password below. Never use your account password.
`,
  required: true,
  props: {
    serverUrl: Property.ShortText({
      displayName: 'Nextcloud Address',
      description: 'The https address you open Nextcloud at, for example https://cloud.example.com',
      required: true,
    }),
    username: Property.ShortText({
      displayName: 'User Name',
      description: 'The login name shown next to the app password in Nextcloud.',
      required: true,
    }),
    appPassword: PieceAuth.SecretText({
      displayName: 'App Password',
      description: 'An app password created under Personal settings → Security. It can be revoked there at any time.',
      required: true,
    }),
  },
  validate: async ({ auth }) => {
    try {
      nextcloudClient.serverUrl(auth);
    } catch (error) {
      return { valid: false, error: error instanceof Error ? error.message : 'Invalid Nextcloud address.' };
    }
    // Only an answer of this Nextcloud judges the sign-in: a server that is down, throttles or answers with
    // something else throws with its status (0 when none came), so the caller never takes it for a refused password.
    await nextcloudClient.ocs({ auth, method: 'GET', path: '/cloud/user' });
    return { valid: true };
  },
  getConnectionIdentifier: async ({ auth }) => {
    const host = hostOf(auth.serverUrl);
    try {
      const user = await nextcloudClient.userId(auth);
      return host ? `${user} (${host})` : user;
    } catch {
      return host;
    }
  },
});

export const nextcloudConnection = {
  toProps,
};

function toProps(auth: NextcloudAuthValue): NextcloudAuthProps {
  return { serverUrl: auth.props.serverUrl, username: auth.props.username, appPassword: auth.props.appPassword };
}

function hostOf(value: string): string | undefined {
  try {
    return new URL(value.trim()).host || undefined;
  } catch {
    return undefined;
  }
}

export type NextcloudAuthValue = AppConnectionValueForAuthProperty<typeof nextcloudAuth>;
