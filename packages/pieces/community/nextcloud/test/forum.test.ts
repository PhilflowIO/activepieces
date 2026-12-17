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
