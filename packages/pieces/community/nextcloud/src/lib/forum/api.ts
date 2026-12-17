import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';

export const forumApi = {
  listCategories,
  listThreads,
  getThread,
  listPosts,
  createReply,
  summarizeThread,
  threadId,
  categoryId,
  threadUrl,
};

async function listCategories(auth: NextcloudAuthProps): Promise<ForumCategory[]> {
  const data = await call({ auth, method: 'GET', path: '/categories' });
  const headers = (Array.isArray(data) ? data : []).filter(isRecord);
  return headers.flatMap((header) =>
    (Array.isArray(header['categories']) ? header['categories'] : []).filter(isRecord).map((entry) => toCategory({ entry, header })),
  );
}

async function listThreads({ auth, category, limit }: { auth: NextcloudAuthProps; category: number | undefined; limit: number }): Promise<ForumThread[]> {
  if (category !== undefined) {
    const data = await call({ auth, method: 'GET', path: `/categories/${category}/threads`, query: { page: 1, perPage: CATEGORY_PAGE_SIZE } });
    const threads = isRecord(data) && Array.isArray(data['threads']) ? data['threads'] : [];
    return byActivity(threads.filter(isRecord).map((entry) => toThread(entry))).slice(0, limit);
  }
  const [categories, data] = await Promise.all([listCategories(auth), call({ auth, method: 'GET', path: '/threads', query: { limit: ALL_THREADS_LIMIT } })]);
  const visible = new Set(categories.map((entry) => entry.id));
  const threads = (Array.isArray(data) ? data : []).filter(isRecord).map((entry) => toThread(entry));
  return byActivity(threads.filter((thread) => !thread.isHidden && visible.has(thread.categoryId))).slice(0, limit);
}

async function getThread({ auth, thread }: { auth: NextcloudAuthProps; thread: number }): Promise<ForumThread> {
  const data = await call({ auth, method: 'GET', path: `/threads/${thread}`, query: { incrementView: '0' } });
  if (!isRecord(data)) {
    throw new NextcloudApiError({ status: 0, message: 'The Forum app did not return the thread.' });
  }
  return toThread(data);
}

async function listPosts({ auth, thread, limit }: { auth: NextcloudAuthProps; thread: number; limit: number }): Promise<ForumPost[]> {
  const collected = await collectPosts({ auth, thread, limit, page: 1, found: [] });
  return collected.sort((left, right) => left.createdAt - right.createdAt || left.id - right.id).slice(0, limit);
}

async function createReply({ auth, thread, content, parentPostId }: { auth: NextcloudAuthProps; thread: number; content: string; parentPostId?: number }): Promise<ForumPost> {
  const data = await call({
    auth,
    method: 'POST',
    path: '/posts',
    body: { threadId: thread, content, ...(parentPostId === undefined ? {} : { parentPostId }) },
  });
  if (!isRecord(data)) {
    throw new NextcloudApiError({ status: 0, message: 'The Forum app did not return the new post.' });
  }
  return toPost(data);
}

function summarizeThread({ auth, thread }: { auth: NextcloudAuthProps; thread: ForumThread }): ForumThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    categoryId: thread.categoryId,
    categoryName: thread.categoryName,
    author: thread.author,
    authorId: thread.authorId,
    replies: thread.postCount,
    views: thread.viewCount,
    isPinned: thread.isPinned,
    isLocked: thread.isLocked,
    createdAt: isoFromSeconds(thread.createdAt),
    lastActivity: isoFromSeconds(thread.lastActivity),
    lastReplyAuthor: thread.lastReplyAuthor,
    url: threadUrl({ auth, thread: thread.id }),
  };
}

function threadUrl({ auth, thread, post }: { auth: NextcloudAuthProps; thread: number; post?: number }): string {
  return nextcloudClient.webUrl(auth, `/index.php/apps/forum/thread/${thread}${post === undefined ? '' : `?post=${post}`}`);
}

function threadId(value: unknown): number {
  return positiveId({ value, label: 'Thread' });
}

function categoryId(value: unknown): number {
  return positiveId({ value, label: 'Category' });
}

async function collectPosts({ auth, thread, limit, page, found }: { auth: NextcloudAuthProps; thread: number; limit: number; page: number; found: ForumPost[] }): Promise<ForumPost[]> {
  const data = await call({ auth, method: 'GET', path: `/threads/${thread}/posts`, query: { page, perPage: PAGE_SIZE } });
  if (!isRecord(data)) {
    return found;
  }
  const first = page === 1 && isRecord(data['firstPost']) ? [data['firstPost']] : [];
  const replies = Array.isArray(data['replies']) ? data['replies'] : [];
  const nested = Array.isArray(data['nestedReplies']) ? data['nestedReplies'] : [];
  const posts = [...first, ...replies, ...nested].filter(isRecord).filter((entry) => isNilValue(entry['deletedAt'])).map((entry) => toPost(entry));
  const all = [...found, ...posts];
  const pagination = isRecord(data['pagination']) ? data['pagination'] : {};
  const totalPages = numberOf(pagination['totalPages']) ?? 1;
  if (all.length >= limit || page >= totalPages || page >= MAX_PAGES) {
    return all;
  }
  return collectPosts({ auth, thread, limit, page: page + 1, found: all });
}

async function call({ auth, method, path, query, body }: CallParams): Promise<unknown> {
  try {
    return await nextcloudClient.ocs<unknown>({ auth, method, path: `${FORUM_BASE}${path}`, query, body });
  } catch (error) {
    if (error instanceof NextcloudApiError && error.status === 404) {
      throw await explainMissing({ auth, original: error });
    }
    throw error;
  }
}

async function explainMissing({ auth, original }: { auth: NextcloudAuthProps; original: NextcloudApiError }): Promise<NextcloudApiError> {
  try {
    await nextcloudClient.ocs<unknown>({ auth, method: 'GET', path: `${FORUM_BASE}/categories` });
    return original;
  } catch (probe) {
    if (probe instanceof NextcloudApiError && probe.status === 404) {
      return new NextcloudApiError({ status: 404, message: 'Forum app not installed: the Forum app is not installed or not enabled on this Nextcloud.' });
    }
    return original;
  }
}

function toCategory({ entry, header }: { entry: Record<string, unknown>; header: Record<string, unknown> }): ForumCategory {
  return {
    id: numberOf(entry['id']) ?? 0,
    name: textOf(entry['name']) ?? '',
    description: textOf(entry['description']) ?? '',
    slug: textOf(entry['slug']) ?? '',
    parentId: numberOf(entry['parentId']) ?? null,
    group: textOf(header['name']) ?? '',
    threadCount: numberOf(entry['threadCount']) ?? 0,
    postCount: numberOf(entry['postCount']) ?? 0,
  };
}

function toThread(entry: Record<string, unknown>): ForumThread {
  const createdAt = numberOf(entry['createdAt']) ?? 0;
  const lastReplyAt = numberOf(entry['lastReplyAt']);
  const lastReply = isRecord(entry['lastReply']) ? entry['lastReply'] : undefined;
  return {
    id: numberOf(entry['id']) ?? 0,
    title: textOf(entry['title']) ?? '',
    slug: textOf(entry['slug']) ?? '',
    categoryId: numberOf(entry['categoryId']) ?? 0,
    categoryName: textOf(entry['categoryName']) ?? null,
    authorId: textOf(entry['authorId']) ?? '',
    author: displayName({ author: entry['author'], fallback: textOf(entry['authorId']) ?? '' }),
    postCount: numberOf(entry['postCount']) ?? 0,
    viewCount: numberOf(entry['viewCount']) ?? 0,
    isPinned: entry['isPinned'] === true,
    isLocked: entry['isLocked'] === true,
    isHidden: entry['isHidden'] === true,
    createdAt,
    lastActivity: lastReplyAt ?? createdAt,
    lastReplyAuthor: lastReply === undefined ? null : displayName({ author: lastReply['author'], fallback: textOf(entry['lastReplyAuthorId']) ?? '' }),
  };
}

function toPost(entry: Record<string, unknown>): ForumPost {
  const raw = textOf(entry['contentRaw']) ?? textOf(entry['content']) ?? '';
  return {
    id: numberOf(entry['id']) ?? 0,
    threadId: numberOf(entry['threadId']) ?? 0,
    authorId: textOf(entry['authorId']) ?? '',
    author: displayName({ author: entry['author'], fallback: textOf(entry['authorId']) ?? '' }),
    createdAt: numberOf(entry['createdAt']) ?? 0,
    isFirstPost: entry['isFirstPost'] === true,
    isEdited: entry['isEdited'] === true,
    parentPostId: numberOf(entry['parentPostId']) ?? null,
    content: plainText(raw),
  };
}

function plainText(bbcode: string): string {
  return bbcode
    .replace(/\[(\/?)(?:[a-z*]+)(?:=[^\]]*)?\]/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function displayName({ author, fallback }: { author: unknown; fallback: string }): string {
  if (isRecord(author)) {
    return textOf(author['displayName']) ?? textOf(author['userId']) ?? fallback;
  }
  return fallback;
}

function byActivity(threads: ForumThread[]): ForumThread[] {
  return [...threads].sort((left, right) => right.lastActivity - left.lastActivity || right.id - left.id);
}

function positiveId({ value, label }: { value: unknown; label: string }): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new NextcloudApiError({ status: 0, message: `Select a Forum ${label.toLowerCase()}.` });
  }
  return parsed;
}

function isoFromSeconds(seconds: number): string | null {
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

function isNilValue(value: unknown): boolean {
  return value === null || value === undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const FORUM_BASE = '/apps/forum/api';
const ALL_THREADS_LIMIT = 200;
const CATEGORY_PAGE_SIZE = 100;
const PAGE_SIZE = 50;
const MAX_PAGES = 10;

type CallParams = {
  auth: NextcloudAuthProps;
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string | number>;
  body?: Record<string, unknown>;
};

export type ForumCategory = {
  id: number;
  name: string;
  description: string;
  slug: string;
  parentId: number | null;
  group: string;
  threadCount: number;
  postCount: number;
};

export type ForumThread = {
  id: number;
  title: string;
  slug: string;
  categoryId: number;
  categoryName: string | null;
  authorId: string;
  author: string;
  postCount: number;
  viewCount: number;
  isPinned: boolean;
  isLocked: boolean;
  isHidden: boolean;
  createdAt: number;
  lastActivity: number;
  lastReplyAuthor: string | null;
};

export type ForumThreadSummary = {
  id: number;
  title: string;
  categoryId: number;
  categoryName: string | null;
  author: string;
  authorId: string;
  replies: number;
  views: number;
  isPinned: boolean;
  isLocked: boolean;
  createdAt: string | null;
  lastActivity: string | null;
  lastReplyAuthor: string | null;
  url: string;
};

export type ForumPost = {
  id: number;
  threadId: number;
  authorId: string;
  author: string;
  createdAt: number;
  isFirstPost: boolean;
  isEdited: boolean;
  parentPostId: number | null;
  content: string;
};
