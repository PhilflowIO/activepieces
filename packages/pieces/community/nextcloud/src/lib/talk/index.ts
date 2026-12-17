import { listConversationsAction } from './actions/list-conversations';
import { readMessagesAction } from './actions/read-messages';
import { sendMessageAction } from './actions/send-message';
import { newTalkMessageTrigger } from './triggers/new-talk-message';

export const talkActions = [listConversationsAction, readMessagesAction, sendMessageAction];
export const talkTriggers = [newTalkMessageTrigger];
