import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError, HttpMethod, httpClient } from '@activepieces/pieces-common';
import { forgejo } from '../src/index';
import { addDependencyAction } from '../src/lib/actions/add-dependency';
import { addLabelAction } from '../src/lib/actions/add-label';
import { createCommentAction } from '../src/lib/actions/create-comment';
import { createEpicAction } from '../src/lib/actions/create-epic';
import { createIssueAction } from '../src/lib/actions/create-issue';
import { findIssueAction } from '../src/lib/actions/find-issue';
import { getIssueAction } from '../src/lib/actions/get-issue';
import { listOrgIssuesAction } from '../src/lib/actions/list-org-issues';
import { listRepoIssuesAction } from '../src/lib/actions/list-repo-issues';
import { updateIssueAction } from '../src/lib/actions/update-issue';
import { forgejoAuth } from '../src/lib/auth';
import { forgejoClient } from '../src/lib/common/client';

const props = { baseUrl: 'https://git.acme.test/', token: ' t0k3n \n' };
const auth = { type: 'CUSTOM_AUTH', props };
const API = 'https://git.acme.test/api/v1';

function ok(body: unknown) {
  return { status: 200, headers: {}, body };
}

function issue(number: number, title = `Issue ${number}`) {
  return { id: number * 10, number, title, body: '', state: 'open', html_url: `https://git.acme.test/acme/web/issues/${number}`, labels: [] };
}

function run(action: { run: (ctx: never) => Promise<unknown> }, propsValue: Record<string, unknown>) {
  return action.run({ auth, propsValue } as never);
}

function requests(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.map(([request]) => request as { method: HttpMethod; url: string; body?: unknown; queryParams?: unknown; headers?: unknown });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the piece', () => {
  it('offers exactly the ten actions and no trigger', () => {
    expect(Object.keys(forgejo.actions()).sort()).toEqual(
      ['add_dependency', 'add_label', 'create_comment', 'create_epic', 'create_issue', 'find_issue', 'get_issue', 'list_org_issues', 'list_repo_issues', 'update_issue'],
    );
    expect(Object.keys(forgejo.triggers())).toEqual([]);
  });

  it('classifies reads as reads and every other action as a write', () => {
    const classes = Object.fromEntries(Object.values(forgejo.actions()).map((action) => [action.name, action.classification]));
    expect(classes).toEqual({
      find_issue: 'SEARCH',
      get_issue: 'READ',
      list_repo_issues: 'READ',
      list_org_issues: 'READ',
      create_issue: 'WRITE',
      create_epic: 'WRITE',
      create_comment: 'WRITE',
      add_label: 'WRITE',
      add_dependency: 'WRITE',
      update_issue: 'WRITE',
    });
  });

  it('names owner and repository as parameters of every repository action', () => {
    for (const action of [findIssueAction, getIssueAction, listRepoIssuesAction, createIssueAction, createEpicAction, createCommentAction, addLabelAction, addDependencyAction, updateIssueAction]) {
      expect(Object.keys(action.props)).toEqual(expect.arrayContaining(['owner', 'repo']));
    }
  });
});

describe('forgejoClient', () => {
  it('builds the API address from the instance URL and nothing else', () => {
    expect(forgejoClient.apiUrl(props)).toBe(API);
    expect(forgejoClient.apiUrl({ ...props, baseUrl: 'https://git.acme.test/api/v1/' })).toBe(API);
  });

  it('refuses an owner or repository that is not a single name', () => {
    for (const repo of ['', '..', 'a/b', '../admin', 'web?x=1', 'web#1', 'a b']) {
      expect(() => forgejoClient.repoPath({ owner: 'acme', repo })).toThrow('single name');
    }
    expect(forgejoClient.repoPath({ owner: ' acme ', repo: 'web.site_2-x' })).toBe('/repos/acme/web.site_2-x');
  });

  it('sends the trimmed token and words a vendor error with a hint', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockRejectedValueOnce(
      new HttpError({}, { status: 404, responseBody: { message: 'The target couldn\'t be found.' } }),
    );
    await expect(run(listRepoIssuesAction, { owner: 'acme', repo: 'web' })).rejects.toThrow(
      "Forgejo returned an error (404). The target couldn't be found. Check the owner, the repository and the issue number",
    );
    expect(requests(spy)[0].headers).toMatchObject({ Authorization: 'token t0k3n' });
  });
});

describe('read actions', () => {
  it('find issues searches one repository with GET only', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok([issue(4)]));
    const found = await run(findIssueAction, { owner: 'acme', repo: 'web', query: 'Login', limit: 500 });
    expect(found).toEqual([issue(4)]);
    expect(requests(spy)).toEqual([expect.objectContaining({
      method: HttpMethod.GET,
      url: `${API}/repos/acme/web/issues`,
      queryParams: { q: 'Login', type: 'issues', state: 'open', limit: '50' },
    })]);
  });

  it('reads one issue by its number with GET only, closed and renamed ones too', async () => {
    const closed = { ...issue(7, 'Renamed after filing'), state: 'closed', closed_at: '2026-12-13T09:00:00Z' };
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok(closed));
    const read = await run(getIssueAction, { owner: ' acme ', repo: 'web', number: 7 });
    expect(read).toEqual(closed);
    expect(requests(spy)).toEqual([expect.objectContaining({ method: HttpMethod.GET, url: `${API}/repos/acme/web/issues/7` })]);
    expect(requests(spy)[0].queryParams).toBeUndefined();
    expect(requests(spy)[0].body).toBeUndefined();
  });

  it('refuses a number below 1 before any call and lets a missing issue leave with 404', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest');
    await expect(run(getIssueAction, { owner: 'acme', repo: 'web', number: 0 })).rejects.toThrow('at least 1');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRejectedValue(new HttpError({}, { status: 404, responseBody: { message: 'issue does not exist' } }));
    await expect(run(getIssueAction, { owner: 'acme', repo: 'web', number: 9 })).rejects.toMatchObject({ status: 404 });
  });

  it('lists the open issues of a repository with GET only, first page by default', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok([]));
    const listed = await run(listRepoIssuesAction, { owner: 'acme', repo: 'web', state: 'all' });
    expect(requests(spy)).toEqual([expect.objectContaining({
      method: HttpMethod.GET,
      url: `${API}/repos/acme/web/issues`,
      queryParams: { type: 'issues', state: 'all', limit: '30', page: '1' },
    })]);
    expect(listed).toEqual({ items: [], page: 1, limit: 30, full: false });
  });

  it('lists one page of the issues updated since a point in time', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok([issue(7), issue(6)]));
    const listed = await run(listRepoIssuesAction, {
      owner: 'acme', repo: 'web', state: 'all', since: '2026-12-09T21:00:00+01:00', page: 3, limit: 2,
    });
    expect(requests(spy)).toEqual([expect.objectContaining({
      method: HttpMethod.GET,
      url: `${API}/repos/acme/web/issues`,
      queryParams: { type: 'issues', state: 'all', limit: '2', page: '3', since: '2026-12-09T20:00:00.000Z' },
    })]);
    expect(listed).toEqual({ items: [issue(7), issue(6)], page: 3, limit: 2, full: true });
  });

  it('reports a page with fewer issues than the limit as not full, so paging can stop', async () => {
    vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok([issue(1)]));
    const listed = await run(listRepoIssuesAction, { owner: 'acme', repo: 'web', page: 2, limit: 50 });
    expect(listed).toMatchObject({ page: 2, limit: 50, full: false });
  });

  it('refuses a page below 1 or a since that is no point in time, before any call', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok([]));
    for (const page of [0, -1, 1.5]) {
      await expect(run(listRepoIssuesAction, { owner: 'acme', repo: 'web', page })).rejects.toThrow('Page');
    }
    await expect(run(listRepoIssuesAction, { owner: 'acme', repo: 'web', since: 'yesterday' })).rejects.toThrow('Since');
    expect(spy).not.toHaveBeenCalled();
  });

  it('lists the issues of an organization through the search endpoint', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok([]));
    await run(listOrgIssuesAction, { owner: 'acme' });
    expect(requests(spy)).toEqual([expect.objectContaining({
      method: HttpMethod.GET,
      url: `${API}/repos/issues/search`,
      queryParams: { owner: 'acme', type: 'issues', state: 'open', limit: '30' },
    })]);
    await expect(run(listOrgIssuesAction, { owner: 'acme/web' })).rejects.toThrow('single name');
  });
});

describe('write actions', () => {
  it('creates an issue and then adds its labels by name', async () => {
    const spy = vi
      .spyOn(httpClient, 'sendRequest')
      .mockResolvedValueOnce(ok(issue(7, 'Fix login')))
      .mockResolvedValueOnce(ok([{ id: 1, name: 'bug' }]));
    const created = await run(createIssueAction, { owner: 'acme', repo: 'web', title: ' Fix login ', body: 'Steps', labels: ['bug', ' ', 3] });
    expect(created).toMatchObject({ number: 7, labels: [{ id: 1, name: 'bug' }] });
    expect(requests(spy)).toEqual([
      expect.objectContaining({ method: HttpMethod.POST, url: `${API}/repos/acme/web/issues`, body: { title: 'Fix login', body: 'Steps' } }),
      expect.objectContaining({ method: HttpMethod.POST, url: `${API}/repos/acme/web/issues/7/labels`, body: { labels: ['bug'] } }),
    ]);
  });

  it('creates an issue in one call when no label is named', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValueOnce(ok(issue(8)));
    await run(createIssueAction, { owner: 'acme', repo: 'web', title: 'Plain' });
    expect(requests(spy)).toHaveLength(1);
  });

  it('creates the sub-issues, then the epic with a task list, then one dependency per sub-issue', async () => {
    const spy = vi
      .spyOn(httpClient, 'sendRequest')
      .mockResolvedValueOnce(ok(issue(11, 'Design')))
      .mockResolvedValueOnce(ok(issue(12, 'Build')))
      .mockResolvedValueOnce(ok(issue(13, 'Relaunch')))
      .mockResolvedValue(ok({}));
    const result = await run(createEpicAction, {
      owner: 'acme',
      repo: 'web',
      title: 'Relaunch',
      body: 'Goal: new site.',
      children: [{ title: 'Design' }, { title: 'Build', body: 'Astro' }],
    });
    expect(result).toMatchObject({ epic: { number: 13 }, children: [{ number: 11 }, { number: 12 }] });
    const sent = requests(spy);
    expect(sent.map((request) => `${request.method} ${request.url.replace(API, '')}`)).toEqual([
      'POST /repos/acme/web/issues',
      'POST /repos/acme/web/issues',
      'POST /repos/acme/web/issues',
      'POST /repos/acme/web/issues/13/dependencies',
      'POST /repos/acme/web/issues/13/dependencies',
    ]);
    expect(sent[2].body).toEqual({ title: 'Relaunch', body: 'Goal: new site.\n\n- [ ] #11 Design\n- [ ] #12 Build' });
    expect(sent[3].body).toEqual({ owner: 'acme', repo: 'web', index: 11 });
    expect(sent[4].body).toEqual({ owner: 'acme', repo: 'web', index: 12 });
  });

  it('says which issues already exist when an epic fails half way', async () => {
    vi.spyOn(httpClient, 'sendRequest')
      .mockResolvedValueOnce(ok(issue(21, 'One')))
      .mockRejectedValueOnce(new HttpError({}, { status: 403, responseBody: {} }));
    await expect(
      run(createEpicAction, { owner: 'acme', repo: 'web', title: 'Epic', children: [{ title: 'One' }, { title: 'Two' }] }),
    ).rejects.toThrow('Already created before the failure: #21.');
  });

  it('refuses an epic without sub-issues, with an untitled one, or with too many, before any call', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest');
    await expect(run(createEpicAction, { owner: 'acme', repo: 'web', title: 'E', children: [] })).rejects.toThrow('at least one');
    await expect(run(createEpicAction, { owner: 'acme', repo: 'web', title: 'E', children: [{ title: ' ' }] })).rejects.toThrow('no title');
    const many = Array.from({ length: 26 }, (_, i) => ({ title: `T${i}` }));
    await expect(run(createEpicAction, { owner: 'acme', repo: 'web', title: 'E', children: many })).rejects.toThrow('at most 25');
    expect(spy).not.toHaveBeenCalled();
  });

  it('comments on an issue by its number', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok({ id: 1, html_url: 'u', body: 'Done' }));
    await run(createCommentAction, { owner: 'acme', repo: 'web', number: 5, body: 'Done' });
    expect(requests(spy)).toEqual([expect.objectContaining({ method: HttpMethod.POST, url: `${API}/repos/acme/web/issues/5/comments`, body: { body: 'Done' } })]);
    await expect(run(createCommentAction, { owner: 'acme', repo: 'web', number: 0, body: 'x' })).rejects.toThrow('at least 1');
  });

  it('updates exactly the title and text it is given, with one PATCH and never the labels', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok(issue(7, 'Export')));
    await run(updateIssueAction, { owner: 'acme', repo: 'web', number: 7, body: 'Siehe #8.\n' });
    await run(updateIssueAction, { owner: 'acme', repo: 'web', number: 7, title: ' Export nach #8 ' });
    await run(updateIssueAction, { owner: 'acme', repo: 'web', number: 7, title: 'A', body: '' });
    expect(requests(spy)).toEqual([
      expect.objectContaining({ method: HttpMethod.PATCH, url: `${API}/repos/acme/web/issues/7`, body: { body: 'Siehe #8.\n' } }),
      expect.objectContaining({ method: HttpMethod.PATCH, url: `${API}/repos/acme/web/issues/7`, body: { title: 'Export nach #8' } }),
      expect.objectContaining({ method: HttpMethod.PATCH, url: `${API}/repos/acme/web/issues/7`, body: { title: 'A', body: '' } }),
    ]);
  });

  it('refuses an update without anything to change or with an empty title, before any call', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest');
    await expect(run(updateIssueAction, { owner: 'acme', repo: 'web', number: 7 })).rejects.toThrow('new title or a new text');
    await expect(run(updateIssueAction, { owner: 'acme', repo: 'web', number: 7, title: '  ' })).rejects.toThrow('must not be empty');
    await expect(run(updateIssueAction, { owner: 'acme', repo: 'web', number: -1, body: 'x' })).rejects.toThrow('at least 1');
    expect(spy).not.toHaveBeenCalled();
  });

  it('adds labels by name and refuses an empty list', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok([{ id: 2, name: 'prio' }]));
    await run(addLabelAction, { owner: 'acme', repo: 'web', number: 5, labels: ['prio'] });
    expect(requests(spy)).toEqual([expect.objectContaining({ method: HttpMethod.POST, url: `${API}/repos/acme/web/issues/5/labels`, body: { labels: ['prio'] } })]);
    await expect(run(addLabelAction, { owner: 'acme', repo: 'web', number: 5, labels: [] })).rejects.toThrow('at least one label');
  });
});

describe('add dependency', () => {
  const linked = (number: number, fullName = 'acme/web') => ({ ...issue(number), repository: { owner: fullName.split('/')[0], name: fullName.split('/')[1], full_name: fullName } });
  const line = (request: { method: HttpMethod; url: string }) => `${request.method} ${request.url.replace(API, '')}`;

  it('makes the issue depend on the other one when the link is missing', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValueOnce(ok([linked(3)])).mockResolvedValueOnce(ok(issue(13)));
    const result = await run(addDependencyAction, { owner: ' acme ', repo: 'web', number: 13, relation: 'depends_on', other: 11 });
    expect(result).toEqual({ dependent: 13, blocker: 11, created: true });
    const sent = requests(spy);
    expect(sent.map(line)).toEqual(['GET /repos/acme/web/issues/13/dependencies', 'POST /repos/acme/web/issues/13/dependencies']);
    expect(sent[0].queryParams).toEqual({ page: '1', limit: '50' });
    expect(sent[1].body).toEqual({ owner: 'acme', repo: 'web', index: 11 });
  });

  it('turns "blocks" around: the other issue depends on this one', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok(issue(13)));
    const result = await run(addDependencyAction, { owner: 'acme', repo: 'web', number: 11, relation: 'blocks', other: 13 });
    expect(result).toEqual({ dependent: 13, blocker: 11, created: true });
    expect(requests(spy).map(line)).toEqual(['GET /repos/acme/web/issues/13/dependencies', 'POST /repos/acme/web/issues/13/dependencies']);
    expect(requests(spy)[1].body).toEqual({ owner: 'acme', repo: 'web', index: 11 });
  });

  it('writes nothing when the link already exists', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValueOnce(ok([linked(11)]));
    const result = await run(addDependencyAction, { owner: 'acme', repo: 'web', number: 13, relation: 'depends_on', other: 11 });
    expect(result).toEqual({ dependent: 13, blocker: 11, created: false });
    expect(requests(spy).map((request) => request.method)).toEqual([HttpMethod.GET]);
  });

  it('finds an existing link on a later page', async () => {
    const full = Array.from({ length: 50 }, (_, i) => linked(100 + i));
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValueOnce(ok(full)).mockResolvedValueOnce(ok([linked(11)]));
    const result = await run(addDependencyAction, { owner: 'acme', repo: 'web', number: 13, relation: 'depends_on', other: 11 });
    expect(result).toMatchObject({ created: false });
    expect(requests(spy).map((request) => request.queryParams)).toEqual([{ page: '1', limit: '50' }, { page: '2', limit: '50' }]);
  });

  it('does not mistake the same number in another repository for the link', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest').mockResolvedValueOnce(ok([linked(11, 'acme/other')])).mockResolvedValueOnce(ok(issue(13)));
    const result = await run(addDependencyAction, { owner: 'Acme', repo: 'Web', number: 13, relation: 'depends_on', other: 11 });
    expect(result).toMatchObject({ created: true });
    expect(requests(spy)).toHaveLength(2);
  });

  it('succeeds when the write is refused because a parallel call just made the link', async () => {
    vi.spyOn(httpClient, 'sendRequest')
      .mockResolvedValueOnce(ok([]))
      .mockRejectedValueOnce(new HttpError({}, { status: 500, responseBody: { message: 'issue dependency already exists' } }))
      .mockResolvedValueOnce(ok([linked(11)]));
    await expect(run(addDependencyAction, { owner: 'acme', repo: 'web', number: 13, relation: 'depends_on', other: 11 })).resolves.toEqual({
      dependent: 13,
      blocker: 11,
      created: false,
    });
  });

  it('lets a refused write leave with its status when the link is still missing', async () => {
    vi.spyOn(httpClient, 'sendRequest')
      .mockResolvedValueOnce(ok([]))
      .mockRejectedValueOnce(new HttpError({}, { status: 404, responseBody: {} }))
      .mockResolvedValueOnce(ok([]));
    await expect(run(addDependencyAction, { owner: 'acme', repo: 'web', number: 13, relation: 'depends_on', other: 99 })).rejects.toMatchObject({
      name: 'ForgejoApiError',
      status: 404,
    });
  });

  it('refuses a link to itself, a bad number or an unknown relation before any call', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest');
    await expect(run(addDependencyAction, { owner: 'acme', repo: 'web', number: 5, relation: 'depends_on', other: 5 })).rejects.toThrow('itself');
    await expect(run(addDependencyAction, { owner: 'acme', repo: 'web', number: 5, relation: 'depends_on', other: 0 })).rejects.toThrow('at least 1');
    await expect(run(addDependencyAction, { owner: 'acme', repo: 'web', number: 5, relation: 'relates', other: 6 })).rejects.toThrow('Relation');
    await expect(run(addDependencyAction, { owner: 'acme/x', repo: 'web', number: 5, relation: 'blocks', other: 6 })).rejects.toThrow('single name');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('the connection', () => {
  const validate = (value: Record<string, string>) => forgejoAuth.validate!({ auth: value } as never);

  it('refuses an instance URL that is not https before any call', async () => {
    const spy = vi.spyOn(httpClient, 'sendRequest');
    await expect(validate({ baseUrl: 'http://git.acme.test', token: 't' })).resolves.toMatchObject({ valid: false });
    await expect(validate({ baseUrl: 'git.acme.test', token: 't' })).resolves.toMatchObject({ valid: false });
    expect(spy).not.toHaveBeenCalled();
  });

  // The sandbox bot token of #15017: issue scope only, no read:user.
  function issueScopeOnly() {
    return vi.spyOn(httpClient, 'sendRequest').mockImplementation(async (request) => {
      if (request.url === `${API}/user`) {
        throw new HttpError({}, { status: 403, responseBody: { message: 'token does not have at least one of required scope(s): [read:user]' } });
      }
      return ok([]);
    });
  }

  it('accepts a token with exactly the scopes its help asks for, without read:user', async () => {
    const spy = issueScopeOnly();
    await expect(validate(props)).resolves.toEqual({ valid: true });
    expect(requests(spy)).toEqual([expect.objectContaining({
      method: HttpMethod.GET,
      url: `${API}/repos/issues/search`,
      queryParams: { limit: '1' },
    })]);
  });

  it('names the connection by its host when the token may not read the user', async () => {
    issueScopeOnly();
    await expect(forgejoAuth.getConnectionIdentifier!({ auth: props } as never)).resolves.toBe('git.acme.test');
  });

  it('names the connection by account and host when the token may read the user', async () => {
    vi.spyOn(httpClient, 'sendRequest').mockResolvedValue(ok({ login: 'raven' }));
    await expect(forgejoAuth.getConnectionIdentifier!({ auth: props } as never)).resolves.toBe('raven (git.acme.test)');
  });

  it('lets a refused token and a token without the issue scope leave with their status', async () => {
    for (const status of [401, 403]) {
      vi.spyOn(httpClient, 'sendRequest').mockRejectedValueOnce(new HttpError({}, { status, responseBody: {} }));
      await expect(validate(props)).rejects.toMatchObject({ name: 'ForgejoApiError', status });
    }
  });

  it('reports any other failure as invalid', async () => {
    vi.spyOn(httpClient, 'sendRequest').mockRejectedValue(new HttpError({}, { status: 404, responseBody: {} }));
    await expect(validate(props)).resolves.toMatchObject({ valid: false, error: expect.stringContaining('(404)') });
  });
});
