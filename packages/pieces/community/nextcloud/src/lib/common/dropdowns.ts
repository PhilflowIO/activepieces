import { DropdownState } from '@activepieces/pieces-framework';

export const dropdowns = {
  loadOptions,
  disabled,
};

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
