import { listForumCategoriesAction } from './actions/list-forum-categories';
import { listForumThreadsAction } from './actions/list-forum-threads';
import { readForumThreadAction } from './actions/read-forum-thread';
import { replyToForumThreadAction } from './actions/reply-to-forum-thread';

export const forumActions = [listForumCategoriesAction, listForumThreadsAction, readForumThreadAction, replyToForumThreadAction];
export const forumTriggers = [];
