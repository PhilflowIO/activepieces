import { NextcloudApiError, NextcloudAuthProps, nextcloudClient } from '../common/client';
import { values } from '../common/values';

export const forumApi = {
  listCategories,
  listThreads,
  getThread,
  newestPosts,
  createReply,
  summarizeThread,
  threadId,
  categoryId,
  threadUrl,
};

async function listCategories(auth: NextcloudAuthProps): Promise<ForumCategory[]> {
  const data = await call({ auth, method: 'GET', path: '/categories' });
  const headers = (Array.isArray(data) ? data : []).filter(values.isRecord);
  return headers.flatMap((header) =>
    (Array.isArray(header['categories']) ? header['categories'] : []).filter(values.isRecord).map((entry) => toCategory({ entry, header })),
  );
}

async function listThreads({ auth, category, limit }: { auth: NextcloudAuthProps; category: number | undefined; limit: number }): Promise<ForumThread[]> {
  if (category !== undefined) {
    const data = await call({ auth, method: 'GET', path: `/categories/${category}/threads`, query: { page: 1, perPage: CATEGORY_PAGE_SIZE } });
    const threads = values.isRecord(data) && Array.isArray(data['threads']) ? data['threads'] : [];
    return byActivity(threads.filter(values.isRecord).map((entry) => toThread(entry))).slice(0, limit);
  }
  const categories = await listCategories(auth);
  const data = await call({ auth, method: 'GET', path: '/threads', query: { limit: ALL_THREADS_LIMIT } });
  const visible = new Set(categories.map((entry) => entry.id));
  const threads = (Array.isArray(data) ? data : []).filter(values.isRecord).map((entry) => toThread(entry));
  return byActivity(threads.filter((thread) => !thread.isHidden && visible.has(thread.categoryId))).slice(0, limit);
}

async function getThread({ auth, thread }: { auth: NextcloudAuthProps; thread: number }): Promise<ForumThread> {
  const data = await call({ auth, method: 'GET', path: `/threads/${thread}`, query: { incrementView: '0' } });
  if (!values.isRecord(data)) {
    throw new NextcloudApiError({ status: 0, message: 'The Forum app did not return the thread.' });
  }
  return toThread(data);
}

async function newestPosts({ auth, thread, limit }: { auth: NextcloudAuthProps; thread: ForumThread; limit: number }): Promise<NewestPosts> {
  const { posts, whole, stuck } = await collectPosts({ auth, thread });
  // The app counts the replies of a thread, without the opening post, which may be deleted.
  const total = Math.max(posts.length, thread.postCount + posts.filter((post) => post.isFirstPost).length);
  const incomplete = missingPosts({ thread, posts, total, whole, stuck });
  const opening = limit > 1 ? posts.filter((post) => post.isFirstPost) : [];
  const newest = posts.filter((post) => !opening.includes(post)).slice(-Math.max(1, limit - opening.length));
  const shown = posts.length <= limit ? posts : [...opening, ...newest];
  return { posts: shown, total, omitted: (incomplete === undefined ? total : posts.length) - shown.length, incomplete };
}

async function createReply({ auth, thread, content, parentPostId }: { auth: NextcloudAuthProps; thread: number; content: string; parentPostId?: number }): Promise<ForumPost> {
  if (parentPostId !== undefined) {
    await requirePostInThread({ auth, thread, post: parentPostId });
  }
  const data = await call({
    auth,
    method: 'POST',
    path: '/posts',
    body: { threadId: thread, content, ...(parentPostId === undefined ? {} : { parentPostId }) },
  });
  if (!values.isRecord(data)) {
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
  return nextcloudClient.webUrl({ auth, path: `/index.php/apps/forum/thread/${thread}${post === undefined ? '' : `?post=${post}`}` });
}

function threadId(value: unknown): number {
  return positiveId({ value, label: 'Thread' });
}

function categoryId(value: unknown): number {
  return positiveId({ value, label: 'Category' });
}

/*
 * The pages of a thread run over the replies to the thread itself. An answer to
 * a reply comes with the page of that reply, so the newest post can stand on any
 * page, and only reading all of them finds it. A thread too long for that is
 * read from its start, its end and the page of the post the app calls its last.
 */
async function collectPosts({ auth, thread }: { auth: NextcloudAuthProps; thread: ForumThread }): Promise<{ posts: ForumPost[]; whole: boolean; stuck: boolean }> {
  const first = await readPage({ auth, thread: thread.id, page: 1 });
  const whole = first.totalPages <= MAX_PAGES;
  const following = whole ? first.totalPages - 1 : MAX_PAGES - 2;
  const byId = new Map(first.posts.map((post) => [post.id, post]));
  let stuck = false;
  for (let index = 0; index < following; index += 1) {
    const { posts, entries } = await readPage({ auth, thread: thread.id, page: first.totalPages - following + 1 + index });
    stuck = stuck || entries === 0 || (posts.length > 0 && posts.every((post) => byId.has(post.id)));
    posts.forEach((post) => byId.set(post.id, post));
  }
  if (thread.lastPostId !== null && !byId.has(thread.lastPostId)) {
    const { posts } = await readPage({ auth, thread: thread.id, page: 0, showing: thread.lastPostId });
    posts.forEach((post) => byId.set(post.id, post));
  }
  return { posts: [...byId.values()].sort((left, right) => left.createdAt - right.createdAt || left.id - right.id), whole, stuck };
}

/*
 * What the server kept back, in words, or nothing. `whole`: every page it named was
 * asked for. `stuck`: one of them came empty or held nothing but posts already read.
 */
function missingPosts({ thread, posts, total, whole, stuck }: { thread: ForumThread; posts: ForumPost[]; total: number; whole: boolean; stuck: boolean }): string | undefined {
  const newestMissing = thread.lastPostId !== null && !posts.some((post) => post.id === thread.lastPostId);
  if (posts.length < total && (whole || stuck || newestMissing)) {
    const newest = newestMissing ? ' The newest post is not among them.' : thread.lastPostId === null ? ' Newer posts may be missing.' : '';
    return `Nextcloud counts ${total} posts in this thread, but only ${posts.length} could be read.${newest}`;
  }
  if (newestMissing) {
    return 'The newest post of this thread could not be read.';
  }
  // Neither a count nor a last post to hold the answer against.
  return stuck && thread.lastPostId === null && thread.postCount === 0 ? 'Not every page of this thread could be read. Newer posts may be missing.' : undefined;
}

async function readPage({ auth, thread, page, showing }: { auth: NextcloudAuthProps; thread: number; page: number; showing?: number }): Promise<{ posts: ForumPost[]; entries: number; totalPages: number }> {
  const data = await call({
    auth,
    method: 'GET',
    path: `/threads/${thread}/posts`,
    query: { page, perPage: PAGE_SIZE, ...(showing === undefined ? {} : { postId: showing }) },
  });
  if (!values.isRecord(data)) {
    return { posts: [], entries: 0, totalPages: 1 };
  }
  const opening = page === 1 ? [data['firstPost']] : [];
  const replies = Array.isArray(data['replies']) ? data['replies'] : [];
  const nested = Array.isArray(data['nestedReplies']) ? data['nestedReplies'] : [];
  const pagination = values.isRecord(data['pagination']) ? data['pagination'] : {};
  return {
    posts: [...opening, ...replies, ...nested].filter(values.isRecord).filter((entry) => isNilValue(entry['deletedAt'])).map((entry) => toPost(entry)),
    entries: opening.length + replies.length + nested.length,
    totalPages: wholeNumber(pagination['totalPages']) || 1,
  };
}

async function requirePostInThread({ auth, thread, post }: { auth: NextcloudAuthProps; thread: number; post: number }): Promise<void> {
  const data = await call({ auth, method: 'GET', path: `/posts/${post}` });
  const found = values.isRecord(data) ? data : undefined;
  if (found === undefined || values.numberOf(found['threadId']) !== thread || !isNilValue(found['deletedAt'])) {
    throw new NextcloudApiError({ status: 0, message: `Post ${post} is not a post of thread ${thread}. Choose a post from this thread or leave Answer Post ID empty.` });
  }
}

async function call({ auth, method, path, query, body }: CallParams): Promise<unknown> {
  try {
    return await nextcloudClient.ocs({ auth, method, path: `${FORUM_BASE}${path}`, query, body });
  } catch (error) {
    if (error instanceof NextcloudApiError && error.status === 404) {
      throw await explainMissing({ auth, original: error });
    }
    throw error;
  }
}

async function explainMissing({ auth, original }: { auth: NextcloudAuthProps; original: NextcloudApiError }): Promise<NextcloudApiError> {
  try {
    await nextcloudClient.ocs({ auth, method: 'GET', path: `${FORUM_BASE}/categories` });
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
    id: values.numberOf(entry['id']) ?? 0,
    name: values.textOf(entry['name']) ?? '',
    description: values.textOf(entry['description']) ?? '',
    slug: values.textOf(entry['slug']) ?? '',
    parentId: values.numberOf(entry['parentId']) ?? null,
    group: values.textOf(header['name']) ?? '',
    threadCount: values.numberOf(entry['threadCount']) ?? 0,
    postCount: values.numberOf(entry['postCount']) ?? 0,
  };
}

function toThread(entry: Record<string, unknown>): ForumThread {
  const createdAt = values.numberOf(entry['createdAt']) ?? 0;
  const lastReplyAt = values.numberOf(entry['lastReplyAt']);
  const lastReply = values.isRecord(entry['lastReply']) ? entry['lastReply'] : undefined;
  return {
    id: values.numberOf(entry['id']) ?? 0,
    title: values.textOf(entry['title']) ?? '',
    slug: values.textOf(entry['slug']) ?? '',
    categoryId: values.numberOf(entry['categoryId']) ?? 0,
    categoryName: values.textOf(entry['categoryName']) ?? null,
    authorId: values.textOf(entry['authorId']) ?? '',
    author: displayName({ author: entry['author'], fallback: values.textOf(entry['authorId']) ?? '' }),
    postCount: wholeNumber(entry['postCount']),
    lastPostId: wholeNumber(entry['lastPostId']) || null,
    viewCount: values.numberOf(entry['viewCount']) ?? 0,
    isPinned: entry['isPinned'] === true,
    isLocked: entry['isLocked'] === true,
    isHidden: entry['isHidden'] === true,
    createdAt,
    lastActivity: lastReplyAt ?? createdAt,
    lastReplyAuthor: lastReply === undefined ? null : displayName({ author: lastReply['author'], fallback: values.textOf(entry['lastReplyAuthorId']) ?? '' }),
  };
}

function toPost(entry: Record<string, unknown>): ForumPost {
  const raw = values.textOf(entry['contentRaw']) ?? values.textOf(entry['content']) ?? '';
  return {
    id: values.numberOf(entry['id']) ?? 0,
    threadId: values.numberOf(entry['threadId']) ?? 0,
    authorId: values.textOf(entry['authorId']) ?? '',
    author: displayName({ author: entry['author'], fallback: values.textOf(entry['authorId']) ?? '' }),
    createdAt: values.numberOf(entry['createdAt']) ?? 0,
    isFirstPost: entry['isFirstPost'] === true,
    isEdited: entry['isEdited'] === true,
    parentPostId: values.numberOf(entry['parentPostId']) ?? null,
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
  if (values.isRecord(author)) {
    return values.textOf(author['displayName']) ?? values.textOf(author['userId']) ?? fallback;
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

// A count is only believed as a whole number that is exact; anything else counts as zero.
function wholeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

const FORUM_BASE = '/apps/forum/api';
const ALL_THREADS_LIMIT = 200;
const CATEGORY_PAGE_SIZE = 100;
const PAGE_SIZE = 100;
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
  lastPostId: number | null;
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

export type NewestPosts = {
  posts: ForumPost[];
  total: number;
  omitted: number;
  incomplete: string | undefined;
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
