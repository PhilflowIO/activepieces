import { nextcloud } from '../src/index';

const ALLOWED_FOLDER = '/Raven-Test';
const ALLOWED_BOARD = 'Raven-Test';
const ALLOWED_NOTE = 'Raven-Test';
const NOTE_TO_SELF_TYPE = 6;

const auth = {
  type: 'CUSTOM_AUTH',
  props: {
    serverUrl: requireEnv('NEXTCLOUD_TEST_URL'),
    username: requireEnv('NEXTCLOUD_TEST_USER'),
    appPassword: requireEnv('NEXTCLOUD_TEST_APP_PASSWORD'),
  },
};
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const rows: Row[] = [];
const actions = nextcloud.actions();
const triggers = nextcloud.triggers();

main()
  .then(() => {
    printReport();
    process.exit(rows.some((row) => !row.ok) ? 1 : 0);
  })
  .catch((error: unknown) => {
    printReport();
    console.error(`ABORTED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  });

async function main(): Promise<void> {
  const user = await step({ name: 'auth.validate', call: () => validate(), evidence: (result) => JSON.stringify(result) });
  if (!isRecord(user) || user['valid'] !== true) {
    throw new Error('login refused, stopping without retry');
  }

  await step({ name: 'list_search_providers', call: () => act('list_search_providers', {}), evidence: (result) => `${list(result).length} providers` });
  await step({
    name: 'unified_search "Stammtisch"',
    call: () => act('unified_search', { term: 'Stammtisch', limit: 5 }),
    evidence: (result) => {
      const hits = list(field(result, 'results'));
      const external = hits.filter((hit) => !isNil(field(hit, 'externalUrl'))).length;
      return `${hits.length} hits, first url: ${String(field(hits[0], 'url') ?? '-')}, external: ${external}`;
    },
    check: (result) => {
      const hits = list(field(result, 'results'));
      const server = new URL(auth.props.serverUrl).host;
      return hits.length >= 1 && hits.every((hit) => isNil(field(hit, 'url')) || new URL(String(field(hit, 'url'))).host === server);
    },
  });

  await step({ name: 'create_folder /Raven-Test', call: () => act('create_folder', { folder: '/', name: 'Raven-Test', createParents: true }), evidence: (result) => `created=${String(field(result, 'created'))} fileId=${String(field(result, 'fileId'))}` });
  const folderTrigger = await enableTrigger({ name: 'new_file_in_folder', propsValue: { folder: ALLOWED_FOLDER } });
  const fileName = `smoke-${stamp}.md`;
  const uploaded = await step({
    name: `upload_file ${ALLOWED_FOLDER}/${fileName}`,
    call: () => act('upload_file', { folder: ALLOWED_FOLDER, fileName, text: `# Raven smoke\n\n${stamp}\n`, overwrite: false }),
    evidence: (result) => `fileId=${String(field(result, 'fileId'))} url=${String(field(result, 'url'))}`,
  });
  await step({
    name: 'upload_file overwrite without File Name (must be refused)',
    call: () => refusal(() => act('upload_file', { folder: ALLOWED_FOLDER, text: 'must not be written', overwrite: true })),
    evidence: (result) => String(result),
    check: (result) => String(result).includes('Overwrite is on'),
  });
  await step({
    name: 'list_folder with a padded path part (must be refused)',
    call: () => refusal(() => act('list_folder', { folder: ALLOWED_FOLDER, subPath: 'x /y' })),
    evidence: (result) => String(result),
    check: (result) => String(result).includes('starts or ends with a space'),
  });
  await step({ name: 'list_folder /Raven-Test', call: () => act('list_folder', { folder: ALLOWED_FOLDER }), evidence: (result) => `${list(field(result, 'entries') ?? result).length} entries`, check: (result) => JSON.stringify(result).includes(fileName) });
  await step({ name: 'read_file', call: () => act('read_file', { folder: ALLOWED_FOLDER, filePath: fileName }), evidence: (result) => `content matches=${String(String(field(result, 'content')).includes(stamp))}`, check: (result) => String(field(result, 'content')).includes(stamp) });
  await step({
    name: 'create_share_link (7 days)',
    call: () => act('create_share_link', { folder: ALLOWED_FOLDER, itemPath: fileName, expiresInDays: 7 }),
    evidence: (result) => `url=${String(field(result, 'url'))} expiration=${String(field(result, 'expiration'))} permissions=${String(field(result, 'permissions'))} readOnly=${String(field(result, 'readOnly'))}`,
    check: async (result) => field(result, 'readOnly') === true && (await fetch(String(field(result, 'url')), { redirect: 'follow' })).status === 200,
  });
  await step({
    name: 'trigger new_file_in_folder',
    call: () => pollTrigger(folderTrigger),
    evidence: (result) => `ids=${list(result).map((item) => String(field(item, 'id'))).join(',')}`,
    check: (result) => list(result).some((item) => String(field(item, 'id')) === String(field(uploaded, 'fileId'))),
  });

  const boards = list(await step({ name: 'list_boards', call: () => act('list_boards', {}), evidence: (result) => `${list(result).length} boards` }));
  const board = boards.find((entry) => field(entry, 'title') === ALLOWED_BOARD);
  if (isNil(board)) {
    throw new Error(`board ${ALLOWED_BOARD} not found, not writing to Deck`);
  }
  const boardId = field(board, 'id');
  const stacks = list(await step({ name: 'list_stacks Raven-Test', call: () => act('list_stacks', { board: boardId }), evidence: (result) => list(result).map((entry) => String(field(entry, 'title'))).join(', ') }));
  const open = stacks.find((entry) => field(entry, 'title') === 'Offen');
  const doing = stacks.find((entry) => field(entry, 'title') === 'In Arbeit');
  const deckTrigger = await enableTrigger({ name: 'new_deck_card', propsValue: { board: boardId } });
  const due = nextFriday();
  const card = await step({
    name: 'create_card Raven-Test/Offen, due Friday',
    call: () => act('create_card', { board: boardId, stack: field(open, 'id'), title: `Smoke ${stamp}`, description: `Protokoll: ${ALLOWED_FOLDER}/${fileName}`, duedate: due }),
    evidence: (result) => `cardId=${String(field(result, 'id'))} order=${String(field(result, 'order'))} column=${String(field(result, 'stackTitle'))} duedate=${String(field(result, 'duedate'))} url=${String(field(result, 'url'))}`,
    check: (result) => field(result, 'stackTitle') === 'Offen',
  });
  const cardId = field(card, 'id');
  await step({
    name: 'update_card (empty description kept)',
    call: () => act('update_card', { board: boardId, card: cardId, title: `Smoke ${stamp} (updated)`, description: '' }),
    evidence: (result) => `${String(field(result, 'title'))} description=${String(field(result, 'description'))}`,
    check: (result) => String(field(result, 'description')).startsWith('Protokoll:'),
  });
  const otherBoard = boards.find((entry) => field(entry, 'title') !== ALLOWED_BOARD);
  const foreignStack = isNil(otherBoard) ? undefined : list(await act('list_stacks', { board: field(otherBoard, 'id') }).catch(() => undefined))[0];
  if (!isNil(foreignStack)) {
    await step({
      name: 'create_card with a column of another board (must be refused)',
      call: () => refusal(() => act('create_card', { board: boardId, stack: field(foreignStack, 'id'), title: `Smoke ${stamp} must not exist` })),
      evidence: (result) => String(result),
      check: (result) => String(result).includes('does not belong to board'),
    });
  }
  await step({ name: 'assign_card', call: () => act('assign_card', { board: boardId, card: cardId, user: auth.props.username }), evidence: (result) => JSON.stringify(field(result, 'assignedUsers') ?? field(result, 'alreadyAssigned')) });
  await step({ name: 'add_card_comment', call: () => act('add_card_comment', { board: boardId, card: cardId, message: 'Raven smoke comment' }), evidence: (result) => `commentId=${String(field(result, 'id'))}` });
  await step({ name: 'move_card → In Arbeit', call: () => act('move_card', { board: boardId, card: cardId, stack: field(doing, 'id') }), evidence: (result) => `stackId=${String(field(result, 'stackId'))}` });
  await step({ name: 'get_card', call: () => act('get_card', { board: boardId, card: cardId }), evidence: (result) => `column=${String(field(result, 'stackTitle') ?? field(result, 'stackId'))}` });
  await step({
    name: 'trigger new_deck_card',
    call: () => pollTrigger(deckTrigger),
    evidence: (result) => `ids=${list(result).map((item) => String(field(item, 'id'))).join(',')}`,
    check: (result) => list(result).some((item) => String(field(item, 'id')) === String(cardId)),
  });

  const conversations = list(await step({ name: 'list_conversations', call: () => act('list_conversations', {}), evidence: (result) => `${list(result).length} conversations` }));
  const noteToSelf = conversations.find((entry) => field(entry, 'type') === NOTE_TO_SELF_TYPE || field(entry, 'typeLabel') === 'note-to-self' || field(entry, 'type') === 'note-to-self');
  if (isNil(noteToSelf)) {
    throw new Error('note-to-self conversation not found, not writing to Talk');
  }
  const token = field(noteToSelf, 'token');
  const talkTrigger = await enableTrigger({ name: 'new_talk_message', propsValue: { conversation: token, ignoreOwnMessages: false } });
  const talkIgnoringOwn = await enableTrigger({ name: 'new_talk_message', propsValue: { conversation: token } });
  const sent = await step({ name: 'send_message note-to-self', call: () => act('send_message', { conversation: token, message: `Das Protokoll liegt in ${ALLOWED_FOLDER}/${fileName} (smoke ${stamp})` }), evidence: (result) => `messageId=${String(field(result, 'id'))}` });
  await step({ name: 'send_message reply', call: () => act('send_message', { conversation: token, message: 'Antwort (smoke)', replyTo: field(sent, 'id') }), evidence: (result) => `messageId=${String(field(result, 'id'))} parent=${String(field(field(result, 'parent'), 'id') ?? field(result, 'parentId') ?? field(result, 'replyTo'))}` });
  await step({ name: 'read_messages note-to-self', call: () => act('read_messages', { conversation: token, limit: 5 }), evidence: (result) => `${list(field(result, 'messages') ?? result).length} messages`, check: (result) => JSON.stringify(result).includes(stamp) });
  await step({
    name: 'trigger new_talk_message (own messages on)',
    call: () => pollTrigger(talkTrigger),
    evidence: (result) => `ids=${list(result).map((item) => String(field(item, 'id'))).join(',')}`,
    check: (result) => list(result).some((item) => String(field(item, 'id')) === String(field(sent, 'id'))),
  });
  await step({
    name: 'trigger new_talk_message (ignore own, default)',
    call: () => pollTrigger(talkIgnoringOwn),
    evidence: (result) => `ids=${list(result).map((item) => String(field(item, 'id'))).join(',') || '-'}`,
    check: (result) => !list(result).some((item) => String(field(item, 'id')) === String(field(sent, 'id'))),
  });

  await step({ name: 'list_forum_categories', call: () => act('list_forum_categories', {}), evidence: (result) => `${list(result).length} categories` });
  const threads = list(await step({ name: 'list_forum_threads', call: () => act('list_forum_threads', { limit: 5 }), evidence: (result) => `${list(field(result, 'threads') ?? result).length} threads` }));
  const firstThread = list(field(threads, 'threads') ?? threads)[0];
  if (!isNil(firstThread)) {
    await step({ name: 'read_forum_thread (newest)', call: () => act('read_forum_thread', { thread: field(firstThread, 'id'), limit: 5 }), evidence: (result) => `${list(field(result, 'posts')).length} posts` });
  }

  const notes = list(await step({ name: 'list_notes', call: () => act('list_notes', { limit: 50 }), evidence: (result) => `${list(result).length} notes` }));
  const existing = notes.find((entry) => field(entry, 'title') === ALLOWED_NOTE);
  const note = isNil(existing)
    ? await step({ name: 'create_note Raven-Test', call: () => act('create_note', { title: ALLOWED_NOTE, content: '# Raven-Test' }), evidence: (result) => `noteId=${String(field(result, 'id'))}` })
    : existing;
  await step({ name: 'append_to_note Raven-Test', call: () => act('append_to_note', { note: field(note, 'id'), text: `- Aufgabe aus dem Smoke ${stamp}` }), evidence: (result) => `noteId=${String(field(result, 'id'))} url=${String(field(result, 'url'))}` });
}

async function validate(): Promise<unknown> {
  const validator = nextcloud.auth;
  if (isNil(validator) || Array.isArray(validator) || !('validate' in validator) || isNil(validator.validate)) {
    throw new Error('auth has no validate');
  }
  return validator.validate({ auth: auth.props, server: { apiUrl: '', publicUrl: '' } } as never);
}

async function act(name: string, propsValue: Record<string, unknown>): Promise<unknown> {
  const action = actions[name];
  if (isNil(action)) {
    throw new Error(`no action ${name}`);
  }
  guardWrite({ name, classification: action.classification, propsValue });
  return action.run({ auth, propsValue, files: { write: async () => 'file://unused' }, store: memoryStore() } as never);
}

function guardWrite({ name, classification, propsValue }: { name: string; classification: string | undefined; propsValue: Record<string, unknown> }): void {
  if (classification !== 'WRITE') {
    return;
  }
  const folder = propsValue['folder'];
  if (['upload_file', 'create_share_link'].includes(name) && folder !== ALLOWED_FOLDER) {
    throw new Error(`refusing ${name} outside ${ALLOWED_FOLDER}`);
  }
  if (name === 'create_folder' && !(folder === '/' && propsValue['name'] === 'Raven-Test')) {
    throw new Error('refusing create_folder outside /Raven-Test');
  }
  if (name === 'reply_to_forum_thread') {
    throw new Error('the forum is never written by the smoke');
  }
}

async function enableTrigger({ name, propsValue }: { name: string; propsValue: Record<string, unknown> }): Promise<TriggerHandle> {
  const trigger = triggers[name];
  if (isNil(trigger)) {
    throw new Error(`no trigger ${name}`);
  }
  const store = memoryStore();
  await trigger.onEnable({ auth, propsValue, store, isRepublish: false } as never);
  return { trigger, propsValue, store };
}

async function pollTrigger({ trigger, propsValue, store }: TriggerHandle): Promise<unknown> {
  return trigger.run({ auth, propsValue, store, files: { write: async () => 'file://unused' } } as never);
}

function memoryStore() {
  const data = new Map<string, unknown>();
  return {
    get: async (key: string) => data.get(key) ?? null,
    put: async (key: string, value: unknown) => {
      data.set(key, value);
      return value;
    },
    delete: async (key: string) => {
      data.delete(key);
    },
  };
}

async function step({ name, call, evidence, check }: StepParams): Promise<unknown> {
  try {
    const result = await call();
    const ok = isNil(check) ? true : await check(result);
    rows.push({ name, ok, evidence: evidence(result) });
    return result;
  } catch (error) {
    rows.push({ name, ok: false, evidence: error instanceof Error ? error.message : String(error) });
    if (error instanceof Error && error.message.includes('(401)')) {
      throw new Error('login refused, stopping without retry');
    }
    return undefined;
  }
}

async function refusal(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('was not refused');
}

function printReport(): void {
  console.log(`| Schritt | Ergebnis | Beleg |`);
  console.log(`|---|---|---|`);
  for (const row of rows) {
    console.log(`| ${row.name} | ${row.ok ? '✅' : '❌'} | ${row.evidence.replace(/\|/g, '\\|').slice(0, 240)} |`);
  }
}

function nextFriday(): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + ((5 - date.getUTCDay() + 7) % 7 || 7));
  date.setUTCHours(15, 0, 0, 0);
  return date.toISOString();
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function list(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  for (const key of ['items', 'results', 'entries', 'threads', 'boards', 'stacks', 'conversations', 'notes', 'providers', 'categories']) {
    const inner = field(value, key);
    if (Array.isArray(inner)) {
      return inner;
    }
  }
  return [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNil(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (isNil(value) || value.length === 0) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

type Row = { name: string; ok: boolean; evidence: string };

type StepParams = {
  name: string;
  call: () => Promise<unknown>;
  evidence: (result: unknown) => string;
  check?: (result: unknown) => boolean | Promise<boolean>;
};

type TriggerHandle = {
  trigger: { onEnable: (ctx: never) => Promise<void>; run: (ctx: never) => Promise<unknown[]> };
  propsValue: Record<string, unknown>;
  store: ReturnType<typeof memoryStore>;
};
