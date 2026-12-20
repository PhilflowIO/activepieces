import { HttpMethod } from '@activepieces/pieces-common';
import { Property, createAction } from '@activepieces/pieces-framework';
import { forgejoAuth, forgejoConnection } from '../auth';
import { ForgejoIssue, forgejoClient } from '../common/client';
import { forgejoProps, issueIndex } from '../common/props';

export const updateIssueAction = createAction({
  auth: forgejoAuth,
  name: 'update_issue',
  classification: 'WRITE',
  displayName: 'Update Issue',
  description: 'Replaces the title or the text of an issue. Labels, state and everything else stay.',
  audience: 'both',
  aiMetadata: {
    description:
      'Replace the title, the text, or both of one issue, identified by its number. Only what is given changes; labels, state, assignees and comments stay. Sending the same values again changes nothing more.',
    idempotent: true,
  },
  props: {
    owner: forgejoProps.owner(),
    repo: forgejoProps.repo(),
    number: forgejoProps.issueNumber(),
    title: Property.ShortText({ displayName: 'Title', description: 'The new title. Leave empty to keep it.', required: false }),
    body: Property.LongText({ displayName: 'Text', description: 'The new text. Leave empty to keep it.', required: false }),
  },
  async run({ auth, propsValue }) {
    const changes: Record<string, string> = {};
    if (typeof propsValue.title === 'string') {
      const title = propsValue.title.trim();
      if (title.length === 0) {
        throw new Error('Title must not be empty.');
      }
      changes['title'] = title;
    }
    if (typeof propsValue.body === 'string') {
      changes['body'] = propsValue.body;
    }
    if (Object.keys(changes).length === 0) {
      throw new Error('Give a new title or a new text.');
    }
    return forgejoClient.call<ForgejoIssue>({
      auth: forgejoConnection.toProps(auth),
      method: HttpMethod.PATCH,
      path: `${forgejoClient.repoPath(propsValue)}/issues/${issueIndex(propsValue.number)}`,
      body: changes,
    });
  },
});
