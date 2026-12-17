import { DropdownState, Property } from '@activepieces/pieces-framework';
import { nextcloudAuth, nextcloudConnection } from '../auth';
import { deckApi } from './api';

export const deckProps = {
  board,
  stack,
  card,
  user,
};

function board() {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName: 'Board',
    description: 'A Deck board you have access to.',
    required: true,
    refreshers: [],
    options: async ({ auth }) => {
      if (!auth) {
        return disabled('Connect your Nextcloud account first');
      }
      return loadOptions(async () => {
        const boards = await deckApi.listBoards(nextcloudConnection.toProps(auth));
        return boards.map((entry) => ({ label: entry.title, value: entry.id }));
      });
    },
  });
}

function stack({ required, displayName, description }: { required: boolean; displayName: string; description: string }) {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName,
    description,
    required,
    refreshers: ['board'],
    options: async ({ auth, board }) => {
      if (!auth) {
        return disabled('Connect your Nextcloud account first');
      }
      if (!isSelected(board)) {
        return disabled('Select a board first');
      }
      return loadOptions(async () => {
        const stacks = await deckApi.listStacks({ auth: nextcloudConnection.toProps(auth), board: deckApi.boardId(board) });
        return stacks.map((entry) => ({ label: entry.title, value: entry.id }));
      });
    },
  });
}

function card() {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName: 'Card',
    description: 'A card on the selected board.',
    required: true,
    refreshers: ['board'],
    options: async ({ auth, board }) => {
      if (!auth) {
        return disabled('Connect your Nextcloud account first');
      }
      if (!isSelected(board)) {
        return disabled('Select a board first');
      }
      return loadOptions(async () => {
        const stacks = await deckApi.listStacks({ auth: nextcloudConnection.toProps(auth), board: deckApi.boardId(board) });
        return stacks.flatMap((entry) => entry.cards.map((candidate) => ({ label: `${candidate.title} (${entry.title})`, value: candidate.id })));
      });
    },
  });
}

function user({ required, description }: { required: boolean; description: string }) {
  return Property.Dropdown({
    auth: nextcloudAuth,
    displayName: 'User',
    description,
    required,
    refreshers: ['board'],
    options: async ({ auth, board }) => {
      if (!auth) {
        return disabled('Connect your Nextcloud account first');
      }
      if (!isSelected(board)) {
        return disabled('Select a board first');
      }
      return loadOptions(async () => {
        const details = await deckApi.getBoard({ auth: nextcloudConnection.toProps(auth), board: deckApi.boardId(board) });
        return deckApi.boardMembers(details).map((member) => ({ label: `${member.displayName} (${member.uid})`, value: member.uid }));
      });
    },
  });
}

function isSelected(value: unknown): boolean {
  return (typeof value === 'number' && value > 0) || (typeof value === 'string' && value.trim() !== '');
}

async function loadOptions<T>(load: () => Promise<{ label: string; value: T }[]>): Promise<DropdownState<T>> {
  try {
    const options = await load();
    return { disabled: false, options, placeholder: options.length === 0 ? 'Nothing found' : undefined };
  } catch (error) {
    return disabled(error instanceof Error ? error.message : 'Could not load the options');
  }
}

function disabled<T>(placeholder: string): DropdownState<T> {
  return { disabled: true, options: [], placeholder };
}
