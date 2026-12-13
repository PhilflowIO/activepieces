import { HttpMethod } from '@activepieces/pieces-common';
import { createAction } from '@activepieces/pieces-framework';
import { forgejoAuth, forgejoConnection } from '../auth';
import { ForgejoIssue, forgejoClient } from '../common/client';
import { forgejoProps, issueIndex } from '../common/props';

export const getIssueAction = createAction({
  auth: forgejoAuth,
  name: 'get_issue',
  classification: 'READ',
  displayName: 'Get Issue',
  description: 'Reads one issue by its number, in any state, with its current title, state and closing time.',
  audience: 'both',
  aiMetadata: {
    description:
      'Read one issue of one repository by its number, whatever its state or current title. The answer is the issue with state (open or closed) and closed_at (empty while open). Fails with 404 when the repository has no issue with that number. Read-only, safe to retry.',
    idempotent: true,
  },
  props: {
    owner: forgejoProps.owner(),
    repo: forgejoProps.repo(),
    number: forgejoProps.issueNumber(),
  },
  async run({ auth, propsValue }) {
    return forgejoClient.call<ForgejoIssue>({
      auth: forgejoConnection.toProps(auth),
      method: HttpMethod.GET,
      path: `${forgejoClient.repoPath(propsValue)}/issues/${issueIndex(propsValue.number)}`,
    });
  },
});
