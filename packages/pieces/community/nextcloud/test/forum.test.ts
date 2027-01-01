import { afterEach, describe, expect, it, vi } from 'vitest';
import { listForumCategoriesAction } from '../src/lib/forum/actions/list-forum-categories';
import { listForumThreadsAction } from '../src/lib/forum/actions/list-forum-threads';
import { readForumThreadAction } from '../src/lib/forum/actions/read-forum-thread';
import { replyToForumThreadAction } from '../src/lib/forum/actions/reply-to-forum-thread';
import { forumProps } from '../src/lib/forum/props';
import { SERVER, auth, mockFetch, ocsBody, reply, run } from './helpers';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const BASE = '/ocs/v2.php/apps/forum/api';
const MISSING = JSON.stringify({ ocs: { meta: { status: 'failure', statuscode: 998, message: 'Invalid query, please check the syntax.' }, data: [] } });

const CATEGORIES = ocsBody([
  {
    id: 1,
    name: 'General',
    categories: [
      { id: 1, headerId: 1, parentId: null, name: 'Discussions', description: 'Talk about anything', slug: 'discussions', threadCount: 2, postCount: 5 },
      { id: 4, headerId: null, parentId: 1, name: 'Workflows', description: '', slug: 'workflows', threadCount: 1, postCount: 1 },
    ],
  },
]);

function thread(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    categoryId: 1,
    authorId: 'anna',
    title: `Thread ${id}`,
    slug: `thread-${id}`,
    viewCount: 4,
    postCount: 2,
    lastReplyAuthorId: null,
    lastReplyAt: null,
    isLocked: false,
    isPinned: false,
    isHidden: false,
    createdAt: 1796000000 + id,
    deletedAt: null,
    categoryName: 'Discussions',
    author: { userId: 'anna', displayName: 'Anna Example' },
    lastReply: null,
    ...overrides,
  };
}

function post(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    threadId: 7,
    authorId: 'ben',
    content: `<strong>Post</strong> ${id}`,
    contentRaw: `[b]Post[/b] ${id}`,
    isEdited: false,
    isFirstPost: false,
    createdAt: 1796000000 + id,
    deletedAt: null,
    parentPostId: null,
    author: { userId: 'ben', displayName: 'Ben Example' },
    ...overrides,
  };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

// The posts route of the Forum app: pages run over the replies to the thread, and an answer to a reply comes with the page of that reply.
function mockThread({ topLevel, nested = [], deleted = [], opening = true }: { topLevel: number[]; nested?: { id: number; parentPostId: number }[]; deleted?: number[]; opening?: boolean }) {
  const gone = (id: number) => (deleted.includes(id) ? { deletedAt: 1797000000, contentRaw: '' } : {});
  const last = Math.max(...topLevel, ...nested.map((entry) => entry.id));
  return mockFetch((request) => {
    if (request.url.pathname === `${BASE}/threads/7`) {
      return reply({ body: ocsBody(thread(7, { postCount: topLevel.length + nested.length - deleted.length, lastPostId: last })) });
    }
    const perPage = Number(request.url.searchParams.get('perPage'));
    const wanted = Number(request.url.searchParams.get('postId') ?? 0);
    const root = nested.find((entry) => entry.id === wanted)?.parentPostId ?? wanted;
    const totalPages = Math.max(1, Math.ceil(topLevel.length / perPage));
    const asked = Number(request.url.searchParams.get('page')) || Math.floor(topLevel.indexOf(root) / perPage) + 1;
    const page = Math.min(Math.max(1, asked), totalPages);
    const roots = topLevel.slice((page - 1) * perPage, page * perPage);
    return reply({
      body: ocsBody({
        firstPost: opening ? post(1, { isFirstPost: true }) : null,
        replies: roots.map((id) => post(id, gone(id))),
        nestedReplies: nested.filter((entry) => roots.includes(entry.parentPostId)).map(({ id, parentPostId }) => post(id, { parentPostId, ...gone(id) })),
        pagination: { page, perPage, total: topLevel.length, totalPages },
      }),
    });
  });
}

// A server that gives its first page whatever page is asked for.
function mockStuckThread({ postCount, lastPostId, totalPages, replies = [2, 3] }: { postCount: number; lastPostId: number | null; totalPages: unknown; replies?: number[] }) {
  let asked = 0;
  return mockFetch((request) => {
    if (request.url.pathname === `${BASE}/threads/7`) {
      return reply({ body: ocsBody(thread(7, { postCount, lastPostId })) });
    }
    asked += 1;
    if (asked > 50) {
      throw new Error('asked for pages without end');
    }
    return reply({ body: ocsBody({ firstPost: post(1, { isFirstPost: true }), replies: replies.map((id) => post(id)), nestedReplies: [], pagination: { page: 1, totalPages } }) });
  });
}

async function readThread(props: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return (await run(readForumThreadAction, { thread: 7, ...props })) as Record<string, unknown>;
}

function idsOf(result: Record<string, unknown>): number[] {
  return (result['posts'] as { id: number }[]).map((entry) => entry.id);
}

describe('list_forum_categories', () => {
  it('flattens the header groups into categories with links', async () => {
    const recorded = mockFetch(() => reply({ body: CATEGORIES }));
    const result = await run(listForumCategoriesAction, {});
    expect(recorded.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([`GET ${BASE}/categories`]);
    expect(result).toEqual({
      categories: [
        { id: 1, name: 'Discussions', description: 'Talk about anything', slug: 'discussions', parentId: null, group: 'General', threadCount: 2, postCount: 5, url: `${SERVER}/index.php/apps/forum/category/1` },
        expect.objectContaining({ id: 4, parentId: 1, group: 'General', url: `${SERVER}/index.php/apps/forum/category/4` }),
      ],
    });
  });

  it('says "Forum app not installed" when the app answers 404', async () => {
    mockFetch(() => reply({ status: 404, body: MISSING }));
    await expect(run(listForumCategoriesAction, {})).rejects.toThrow('Forum app not installed');
  });
});

describe('list_forum_threads', () => {
  it('lists threads of visible categories only, newest activity first, without hidden ones', async () => {
    const recorded = mockFetch((request) => {
      if (request.url.pathname.endsWith('/categories')) {
        return reply({ body: CATEGORIES });
      }
      return reply({
        body: ocsBody([
          thread(1, { isPinned: true }),
          thread(2, { lastReplyAt: 1797000000, lastReplyAuthorId: 'ben', lastReply: { postId: 9, author: { displayName: 'Ben Example' }, createdAt: 1797000000 } }),
          thread(3, { categoryId: 99 }),
          thread(5, { isHidden: true }),
          thread(6, { categoryId: 4, categoryName: 'Workflows' }),
        ]),
      });
    });
    const result = await run(listForumThreadsAction, { limit: 2 });
    expect(recorded.every((request) => request.method === 'GET')).toBe(true);
    expect(recorded.find((request) => request.url.pathname === `${BASE}/threads`)?.url.searchParams.get('limit')).toBe('200');
    expect(result).toEqual({
      order: 'newest activity first',
      threads: [
        expect.objectContaining({ id: 2, lastActivity: new Date(1797000000 * 1000).toISOString(), lastReplyAuthor: 'Ben Example', url: `${SERVER}/index.php/apps/forum/thread/2` }),
        expect.objectContaining({ id: 6, categoryName: 'Workflows', author: 'Anna Example', replies: 2 }),
      ],
    });
  });

  it('sends only one request when the login is refused while listing all threads', async () => {
    const recorded = mockFetch(() => reply({ status: 401, body: '' }));
    await expect(run(listForumThreadsAction, { limit: 5 })).rejects.toThrow('(401)');
    expect(recorded).toHaveLength(1);
  });

  it('uses the category route when a category is chosen', async () => {
    const recorded = mockFetch(() => reply({ body: ocsBody({ threads: [thread(1), thread(3)], pagination: { page: 1, perPage: 100, total: 2, totalPages: 1 } }) }));
    const result = await run(listForumThreadsAction, { category: 1 });
    expect(recorded.map((request) => request.url.pathname)).toEqual([`${BASE}/categories/1/threads`]);
    expect(recorded[0].url.searchParams.get('perPage')).toBe('100');
    expect(result).toEqual({ order: 'newest activity first', threads: [expect.objectContaining({ id: 3 }), expect.objectContaining({ id: 1 })] });
  });
});

describe('read_forum_thread', () => {
  it('reads the thread without counting a view and returns posts as plain text, oldest first, across pages', async () => {
    const recorded = mockFetch((request) => {
      if (request.url.pathname === `${BASE}/threads/7`) {
        return reply({ body: ocsBody(thread(7)) });
      }
      const page = request.url.searchParams.get('page');
      if (page === '1') {
        return reply({
          body: ocsBody({
            firstPost: post(1, { isFirstPost: true, authorId: 'anna', author: { displayName: 'Anna Example' }, contentRaw: '[b]Hello[/b] [url=https://x.test]all[/url]' }),
            replies: [post(2), post(4, { deletedAt: 1797000000, contentRaw: '' })],
            nestedReplies: [post(3, { parentPostId: 2 })],
            pagination: { page: 1, perPage: 50, total: 60, totalPages: 2 },
          }),
        });
      }
      return reply({ body: ocsBody({ firstPost: post(1, { isFirstPost: true }), replies: [post(5)], nestedReplies: [], pagination: { page: 2, perPage: 50, total: 60, totalPages: 2 } }) });
    });
    const result = await run(readForumThreadAction, { thread: 7 });
    expect(recorded.every((request) => request.method === 'GET')).toBe(true);
    expect(recorded[0].url.searchParams.get('incrementView')).toBe('0');
    expect(recorded.filter((request) => request.url.pathname === `${BASE}/threads/7/posts`).map((request) => request.url.searchParams.get('page'))).toEqual(['1', '2']);
    expect(result).toEqual({
      thread: expect.objectContaining({ id: 7, title: 'Thread 7', url: `${SERVER}/index.php/apps/forum/thread/7` }),
      order: 'oldest first',
      posts: [
        expect.objectContaining({ id: 1, author: 'Anna Example', isFirstPost: true, content: 'Hello all', url: `${SERVER}/index.php/apps/forum/thread/7?post=1` }),
        expect.objectContaining({ id: 2, content: 'Post 2', createdAt: new Date((1796000000 + 2) * 1000).toISOString() }),
        expect.objectContaining({ id: 3, parentPostId: 2 }),
        expect.objectContaining({ id: 5 }),
      ],
    });
  });

  it('returns a thread as long as the limit whole, without a word of omission', async () => {
    mockThread({ topLevel: range(2, 50) });
    const result = await readThread();
    expect(idsOf(result)).toEqual(range(1, 50));
    expect(Object.keys(result)).toEqual(['thread', 'order', 'posts']);
  });

  it('leaves out the oldest replies of a thread one post longer than the limit', async () => {
    mockThread({ topLevel: range(2, 51) });
    const result = await readThread();
    expect(idsOf(result)).toEqual([1, ...range(3, 51)]);
    expect(result).toMatchObject({ order: 'oldest first', total: 51, olderPostsOmitted: 1 });
  });

  it('reaches the newest of 201 posts, by default and with the highest limit', async () => {
    mockThread({ topLevel: range(2, 201) });
    const result = await readThread();
    expect(idsOf(result)).toEqual([1, ...range(153, 201)]);
    expect(result).toMatchObject({ total: 201, olderPostsOmitted: 151 });
    const most = await readThread({ limit: 500 });
    expect(idsOf(most)).toEqual([1, ...range(3, 201)]);
    expect(most).toMatchObject({ total: 201, olderPostsOmitted: 1 });
  });

  it('finds the newest post where it answers an old one, on the page of that one', async () => {
    mockThread({ topLevel: range(2, 201), nested: [{ id: 202, parentPostId: 2 }] });
    const result = await readThread({ limit: 3 });
    expect(idsOf(result)).toEqual([1, 201, 202]);
    expect(result).toMatchObject({ total: 202, olderPostsOmitted: 199 });
  });

  it('gives the newest post alone for a limit of one', async () => {
    mockThread({ topLevel: range(2, 9) });
    expect(idsOf(await readThread({ limit: 1 }))).toEqual([9]);
  });

  it('counts deleted posts neither as shown nor as left out', async () => {
    mockThread({ topLevel: range(2, 60), deleted: range(2, 20) });
    const result = await readThread({ limit: 10 });
    expect(idsOf(result)).toEqual([1, ...range(52, 60)]);
    expect(result).toMatchObject({ total: 41, olderPostsOmitted: 31 });
  });

  it('reads the start, the end and the page of the last post of a thread too long to read whole', async () => {
    const recorded = mockThread({ topLevel: range(2, 3001), nested: [{ id: 3002, parentPostId: 1500 }] });
    const result = await readThread({ limit: 3 });
    expect(idsOf(result)).toEqual([1, 3001, 3002]);
    expect(result).toMatchObject({ total: 3002, olderPostsOmitted: 2999 });
    const pages = recorded.filter((request) => request.url.pathname === `${BASE}/threads/7/posts`);
    expect(pages.length).toBeLessThanOrEqual(10);
    expect(pages.some((request) => request.url.searchParams.get('postId') === '3002')).toBe(true);
  });

  it('does not count a deleted opening post in a thread too long to read whole', async () => {
    mockThread({ topLevel: range(2, 1502), opening: false });
    const result = await readThread({ limit: 10 });
    expect(idsOf(result)).toEqual(range(1493, 1502));
    expect(result).toMatchObject({ total: 1501, olderPostsOmitted: 1491 });
  });

  it('shows a post once that moved to another page while the thread was read', async () => {
    mockFetch((request) => {
      if (request.url.pathname === `${BASE}/threads/7`) {
        return reply({ body: ocsBody(thread(7)) });
      }
      const page = Number(request.url.searchParams.get('page'));
      return reply({ body: ocsBody({ firstPost: post(1, { isFirstPost: true }), replies: page === 1 ? [post(2), post(3)] : [post(3), post(4)], nestedReplies: [], pagination: { page, totalPages: 2 } }) });
    });
    expect(idsOf(await readThread())).toEqual([1, 2, 3, 4]);
  });

  it.each([1e17, 1e300, Number.MAX_SAFE_INTEGER, 2.5, 0, -3, '7', null])('asks a bounded number of pages when the server claims %s of them', async (totalPages) => {
    const recorded = mockStuckThread({ postCount: 2, lastPostId: 3, totalPages });
    const result = await readThread();
    expect(idsOf(result)).toEqual([1, 2, 3]);
    expect(Object.keys(result)).toEqual(['thread', 'order', 'posts']);
    expect(recorded.filter((request) => request.url.pathname.endsWith('/posts')).length).toBeLessThanOrEqual(10);
  }, 5000);

  it('says so when the server ignores the page and the newest post never comes', async () => {
    mockStuckThread({ postCount: 500, lastPostId: 501, totalPages: 5, replies: range(2, 101) });
    const result = await readThread();
    expect(idsOf(result)).toEqual([1, ...range(53, 101)]);
    expect(result).toMatchObject({
      total: 501,
      olderPostsOmitted: 51,
      incomplete: 'Nextcloud counts 501 posts in this thread, but only 101 could be read. The newest post is not among them.',
    });
  });

  it('says so when the one page a server names is not the whole thread', async () => {
    mockStuckThread({ postCount: 5, lastPostId: null, totalPages: 1 });
    const result = await readThread();
    expect(idsOf(result)).toEqual([1, 2, 3]);
    expect(result).toMatchObject({ total: 6, incomplete: 'Nextcloud counts 6 posts in this thread, but only 3 could be read. Newer posts may be missing.' });
    expect(result).not.toHaveProperty('olderPostsOmitted');
  });

  it('says so when a long thread comes back as the same page over and over', async () => {
    mockStuckThread({ postCount: 3000, lastPostId: null, totalPages: 30, replies: range(2, 101) });
    expect(await readThread()).toMatchObject({ total: 3001, olderPostsOmitted: 51, incomplete: expect.stringContaining('only 101 could be read') });
  });

  it('says so when the newest post is missing although the number of posts fits', async () => {
    mockStuckThread({ postCount: 2, lastPostId: 9, totalPages: 1 });
    expect(await readThread()).toMatchObject({ incomplete: 'The newest post of this thread could not be read.' });
  });

  it('says so when the pages repeat and there is neither a count nor a last post', async () => {
    mockStuckThread({ postCount: 0, lastPostId: null, totalPages: 3 });
    expect(await readThread()).toMatchObject({ incomplete: 'Not every page of this thread could be read. Newer posts may be missing.' });
  });

  it('says so when the later pages of a long thread come empty', async () => {
    mockFetch((request) => {
      if (request.url.pathname === `${BASE}/threads/7`) {
        return reply({ body: ocsBody(thread(7, { postCount: 1500, lastPostId: 3 })) });
      }
      const page = Number(request.url.searchParams.get('page'));
      return reply({ body: ocsBody({ firstPost: post(1, { isFirstPost: true }), replies: page === 1 ? [post(2), post(3)] : [], nestedReplies: [], pagination: { page, totalPages: 15 } }) });
    });
    expect(await readThread()).toMatchObject({ total: 1501, incomplete: 'Nextcloud counts 1501 posts in this thread, but only 3 could be read.' });
  });

  it('calls a long healthy thread complete in its words also where a whole page was deleted', async () => {
    mockThread({ topLevel: range(2, 1501), deleted: range(1002, 1101) });
    expect(Object.keys(await readThread())).toEqual(['thread', 'order', 'total', 'olderPostsOmitted', 'posts']);
  });

  it('never calls an answer without posts a whole thread', async () => {
    mockFetch((request) => reply({ body: ocsBody(request.url.pathname === `${BASE}/threads/7` ? thread(7, { postCount: 4, lastPostId: 5 }) : []) }));
    expect(await readThread()).toMatchObject({ posts: [], total: 4, incomplete: expect.stringContaining('only 0 could be read') });
  });

  it('takes no nonsense number of posts at its word', async () => {
    for (const postCount of [1e17, -4, 2.5]) {
      mockStuckThread({ postCount, lastPostId: 3, totalPages: 1 });
      const result = await readThread();
      expect(Object.keys(result)).toEqual(['thread', 'order', 'posts']);
      expect(result['thread']).toMatchObject({ replies: 0 });
    }
  });

  it('keeps the original error when the app exists but the thread is not visible', async () => {
    mockFetch((request) => (request.url.pathname.endsWith('/categories') ? reply({ body: CATEGORIES }) : reply({ status: 404, body: ocsBody({ error: 'Thread not found' }, 404) })));
    await expect(run(readForumThreadAction, { thread: 7 })).rejects.toThrow('Nextcloud returned an error (404)');
  });

  it('refuses a missing thread selection', async () => {
    mockFetch(() => reply({ body: CATEGORIES }));
    await expect(run(readForumThreadAction, { thread: '' })).rejects.toThrow('Select a Forum thread');
  });
});

describe('reply_to_forum_thread', () => {
  it('posts the reply to /api/posts with the thread and optional parent post', async () => {
    const recorded = mockFetch((request) =>
      request.method === 'GET'
        ? reply({ body: ocsBody(post(3, { threadId: 7, deletedAt: null })) })
        : reply({ status: 201, body: ocsBody(post(12, { threadId: 7, parentPostId: 3, contentRaw: 'Thanks [i]all[/i]' }), 201) }),
    );
    const result = await run(replyToForumThreadAction, { thread: 7, content: '  Thanks [i]all[/i] ', parentPostId: 3 });
    expect(recorded.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([`GET ${BASE}/posts/3`, `POST ${BASE}/posts`]);
    expect(JSON.parse(String(recorded[1].body))).toEqual({ threadId: 7, content: 'Thanks [i]all[/i]', parentPostId: 3 });
    expect(result).toEqual(expect.objectContaining({ id: 12, threadId: 7, parentPostId: 3, content: 'Thanks all', url: `${SERVER}/index.php/apps/forum/thread/7?post=12` }));
  });

  it('replies to the thread itself without a parent and refuses empty text before calling Nextcloud', async () => {
    const recorded = mockFetch(() => reply({ status: 201, body: ocsBody(post(13), 201) }));
    await run(replyToForumThreadAction, { thread: 7, content: 'Hi' });
    expect(JSON.parse(String(recorded[0].body))).toEqual({ threadId: 7, content: 'Hi' });
    await expect(run(replyToForumThreadAction, { thread: 7, content: '  ' })).rejects.toThrow('must not be empty');
    expect(recorded).toHaveLength(1);
  });

  it.each([
    ['another thread', { threadId: 8, deletedAt: null }],
    ['a deleted post', { threadId: 7, deletedAt: 1797465420 }],
  ])('refuses a parent post from %s without writing', async (_case, extra) => {
    const recorded = mockFetch(() => reply({ body: ocsBody(post(3, extra)) }));
    await expect(run(replyToForumThreadAction, { thread: 7, content: 'Hi', parentPostId: 3 })).rejects.toThrow('Post 3 is not a post of thread 7');
    expect(recorded.map((request) => request.method)).toEqual(['GET']);
  });
});

describe('forum dropdowns', () => {
  it('labels categories with their group and threads with their category', async () => {
    mockFetch((request) => (request.url.pathname.endsWith('/categories') ? reply({ body: CATEGORIES }) : reply({ body: ocsBody([thread(2)]) })));
    await expect(forumProps.category({ required: false, description: '' }).options({ auth } as never, {} as never)).resolves.toEqual({
      disabled: false,
      options: [
        { label: 'Discussions (General)', value: 1 },
        { label: 'Workflows (General)', value: 4 },
      ],
      placeholder: undefined,
    });
    await expect(forumProps.thread().options({ auth } as never, {} as never)).resolves.toEqual({
      disabled: false,
      options: [{ label: 'Thread 2 (Discussions)', value: 2 }],
      placeholder: undefined,
    });
  });
});
