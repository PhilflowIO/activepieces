import { HttpMethod } from '@activepieces/pieces-common';
import { Property, createAction } from '@activepieces/pieces-framework';
import { forgejoAuth, forgejoConnection } from '../auth';
import { ForgejoIssue, forgejoClient } from '../common/client';
import { forgejoProps } from '../common/props';

export const listRepoIssuesAction = createAction({
  auth: forgejoAuth,
  name: 'list_repo_issues',
  classification: 'READ',
  displayName: 'List Repository Issues',
  description: 'Lists one page of the issues of one repository, newest first, optionally only those updated since a point in time.',
  audience: 'both',
  aiMetadata: {
    description:
      'List one page of the issues of one repository, open ones by default, newest first, at most 50 per page. Since keeps only issues updated at or after that time. The answer has items, page, limit and full: a full page means the next page may hold more, so call again with page + 1 until a page is not full. Unlike the search, this reads every issue. Read-only, safe to retry.',
    idempotent: true,
  },
  props: {
    owner: forgejoProps.owner(),
    repo: forgejoProps.repo(),
    state: forgejoProps.state(),
    limit: forgejoProps.limit(),
    since: Property.DateTime({
      displayName: 'Since',
      description: 'Only issues updated at or after this time, for example 2026-12-09T21:00:00Z.',
      required: false,
    }),
    page: Property.Number({
      displayName: 'Page',
      description: 'Which page to return, starting at 1.',
      required: false,
      defaultValue: 1,
    }),
  },
  async run({ auth, propsValue }) {
    const page = pageNumber(propsValue.page);
    const since = sinceInstant(propsValue.since);
    const limit = forgejoClient.clampLimit(propsValue.limit);
    const items = await forgejoClient.call<ForgejoIssue[]>({
      auth: forgejoConnection.toProps(auth),
      method: HttpMethod.GET,
      path: `${forgejoClient.repoPath(propsValue)}/issues`,
      query: {
        type: 'issues',
        state: propsValue.state ?? 'open',
        limit: String(limit),
        page: String(page),
        ...(since === undefined ? {} : { since }),
      },
    });
    return { items, page, limit, full: items.length >= limit };
  },
});

function pageNumber(value: number | undefined): number {
  const page = value ?? 1;
  if (!Number.isInteger(page) || page < 1) {
    throw new Error('Page must be a whole number of at least 1.');
  }
  return page;
}

function sinceInstant(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const time = Date.parse(trimmed);
  if (Number.isNaN(time)) {
    throw new Error('Since must be a point in time, for example 2026-12-09T21:00:00Z.');
  }
  return new Date(time).toISOString();
}
