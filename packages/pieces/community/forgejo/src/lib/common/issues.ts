import { HttpMethod } from '@activepieces/pieces-common';
import { ForgejoAuthProps, ForgejoIssue, RepoRef, forgejoClient } from './client';
import { labelNames } from './props';

export const forgejoIssues = {
  create,
  createEpic,
  addDependency,
};

async function create({ auth, repo, issue }: { auth: ForgejoAuthProps; repo: RepoRef; issue: IssueInput }): Promise<ForgejoIssue> {
  const path = forgejoClient.repoPath(repo);
  const title = (issue.title ?? '').trim();
  if (title.length === 0) {
    throw new Error('Title must not be empty.');
  }
  const created = await forgejoClient.call<ForgejoIssue>({
    auth,
    method: HttpMethod.POST,
    path: `${path}/issues`,
    body: { title, body: issue.body ?? '' },
  });
  const labels = labelNames(issue.labels);
  if (labels.length === 0) {
    return created;
  }
  const applied = await forgejoClient.call<ForgejoIssue['labels']>({
    auth,
    method: HttpMethod.POST,
    path: `${path}/issues/${created.number}/labels`,
    body: { labels },
  });
  return { ...created, labels: applied };
}

async function createEpic({ auth, repo, epic, children }: EpicInput): Promise<EpicResult> {
  const path = forgejoClient.repoPath(repo);
  const parts = normalizeChildren(children);
  const created: ForgejoIssue[] = [];
  try {
    for (const child of parts) {
      created.push(await create({ auth, repo, issue: child }));
    }
    const taskList = created.map((issue) => `- [ ] #${issue.number} ${issue.title}`).join('\n');
    const body = [epic.body?.trim() ?? '', taskList].filter((part) => part.length > 0).join('\n\n');
    const parent = await create({ auth, repo, issue: { ...epic, body } });
    for (const issue of created) {
      await forgejoClient.call<unknown>({
        auth,
        method: HttpMethod.POST,
        path: `${path}/issues/${parent.number}/dependencies`,
        body: { owner: repo.owner.trim(), repo: repo.repo.trim(), index: issue.number },
      });
    }
    return { epic: parent, children: created };
  } catch (error) {
    if (created.length === 0) {
      throw error;
    }
    const numbers = created.map((issue) => `#${issue.number}`).join(', ');
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason}. Already created before the failure: ${numbers}.`);
  }
}

// Forgejo answers a dependency that already exists with an error, not with the
// existing link, so the link is looked up first and once more after a refused
// write: a call that raced another one for the same link still succeeds.
async function addDependency({ auth, repo, dependent, blocker }: DependencyInput): Promise<DependencyResult> {
  const path = forgejoClient.repoPath(repo);
  if (dependent === blocker) {
    throw new Error('An issue cannot depend on itself.');
  }
  const result = { dependent, blocker };
  if (await hasDependency({ auth, repo, dependent, blocker })) {
    return { ...result, created: false };
  }
  try {
    await forgejoClient.call<unknown>({
      auth,
      method: HttpMethod.POST,
      path: `${path}/issues/${dependent}/dependencies`,
      body: { owner: repo.owner.trim(), repo: repo.repo.trim(), index: blocker },
    });
  } catch (error) {
    if (await hasDependency({ auth, repo, dependent, blocker })) {
      return { ...result, created: false };
    }
    throw error;
  }
  return { ...result, created: true };
}

async function hasDependency({ auth, repo, dependent, blocker }: DependencyInput): Promise<boolean> {
  const path = forgejoClient.repoPath(repo);
  const fullName = `${repo.owner.trim()}/${repo.repo.trim()}`.toLowerCase();
  for (let page = 1; page <= MAX_DEPENDENCY_PAGES; page++) {
    const issues = await forgejoClient.call<ForgejoIssue[]>({
      auth,
      method: HttpMethod.GET,
      path: `${path}/issues/${dependent}/dependencies`,
      query: { page: String(page), limit: String(DEPENDENCY_PAGE) },
    });
    const list = Array.isArray(issues) ? issues : [];
    if (list.some((issue) => issue.number === blocker && sameRepository(issue, fullName))) {
      return true;
    }
    if (list.length < DEPENDENCY_PAGE) {
      return false;
    }
  }
  throw new Error(`Issue #${dependent} has more than ${MAX_DEPENDENCY_PAGES * DEPENDENCY_PAGE} dependencies, too many to check.`);
}

// A dependency may point into another repository, so the number alone does not
// name it. An answer without the repository is read as the same repository.
function sameRepository(issue: ForgejoIssue, fullName: string): boolean {
  const name = issue.repository?.full_name;
  return typeof name !== 'string' || name.toLowerCase() === fullName;
}

function normalizeChildren(children: unknown): IssueInput[] {
  if (!Array.isArray(children) || children.length === 0) {
    throw new Error('An epic needs at least one sub-issue.');
  }
  if (children.length > MAX_CHILDREN) {
    throw new Error(`An epic takes at most ${MAX_CHILDREN} sub-issues per call.`);
  }
  return children.map((child, position) => {
    const value = (typeof child === 'object' && child !== null ? child : {}) as Record<string, unknown>;
    const title = typeof value['title'] === 'string' ? value['title'].trim() : '';
    if (title.length === 0) {
      throw new Error(`Sub-issue ${position + 1} has no title.`);
    }
    return {
      title,
      body: typeof value['body'] === 'string' ? value['body'] : undefined,
      labels: value['labels'],
    };
  });
}

const MAX_CHILDREN = 25;
const DEPENDENCY_PAGE = 50;
const MAX_DEPENDENCY_PAGES = 20;

export type IssueInput = {
  title: string;
  body?: string;
  labels?: unknown;
};

type EpicInput = {
  auth: ForgejoAuthProps;
  repo: RepoRef;
  epic: IssueInput;
  children: unknown;
};

export type EpicResult = {
  epic: ForgejoIssue;
  children: ForgejoIssue[];
};

type DependencyInput = {
  auth: ForgejoAuthProps;
  repo: RepoRef;
  dependent: number;
  blocker: number;
};

export type DependencyResult = {
  dependent: number;
  blocker: number;
  created: boolean;
};
