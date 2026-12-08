import {
  callTelegramBotApi,
  escapeHtml,
  formatMediaLabel,
  formatUnixDate,
  isValidBotToken,
  sendAuditNotification,
  truncateText,
} from './botNotifier.ts';
import {
  addExcludedChat,
  createAuditEvent,
  ensureUserAccount,
  findAuditEventById,
  findMessage,
  getBusinessConnectionById,
  getGlobalBotConfig,
  getRetentionStats,
  isChatExcluded,
  listAuditEvents,
  listChatSummaries,
  listMessages,
  markMessageDeleted,
  markMessageEdited,
  purgeExpiredRecordsForOwner,
  removeExcludedChat,
  saveMessage,
  updateAuditBotStatus,
  updateUserAccount,
  upsertBusinessConnection,
} from './db.ts';
import type { ChatType, MediaType, MessageDirection } from './types.ts';
import { userbotManager } from './userbotManager.ts';

type InputMode =
  | 'idle'
  | 'await_phone'
  | 'await_keys'
  | 'await_code'
  | 'await_password'
  | 'await_search'
  | 'await_exclude_id';

interface ChatDialogState {
  mode: InputMode;
  pendingCode: string;
}

const dialogStates = new Map<string, ChatDialogState>();

function getDialogState(ownerId: string): ChatDialogState {
  let state = dialogStates.get(ownerId);
  if (!state) {
    state = { mode: 'idle', pendingCode: '' };
    dialogStates.set(ownerId, state);
  }
  return state;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

export async function syncBotCommandsAndDefaultMenu(): Promise<void> {
  const globalCfg = getGlobalBotConfig();
  if (!globalCfg.botToken || !isValidBotToken(globalCfg.botToken)) return;

  if (!globalCfg.miniAppEnabled) {
    await callTelegramBotApi(globalCfg.botToken, 'setChatMenuButton', {
      menu_button: { type: 'default' },
    });
  }

  await callTelegramBotApi(globalCfg.botToken, 'setMyCommands', {
    commands: [
      { command: 'start', description: 'Главное меню sveoSAVE' },
      { command: 'connect', description: 'Подключить через «Автоматизацию чатов»' },
      { command: 'events', description: 'Лента удалений и правок' },
      { command: 'archive', description: 'Архив сообщений (14 дней)' },
      { command: 'search', description: 'Поиск по архиву' },
      { command: 'chats', description: 'Чаты и исключения' },
      { command: 'settings', description: 'Настройки фильтров и хранения' },
      { command: 'test', description: 'Тест песочницы' },
      { command: 'purge', description: 'Очистить старые записи' },
      { command: 'logout', description: 'Отключить старую сессию MTProto' },
      { command: 'cancel', description: 'Отменить текущий ввод' },
    ],
  });
}

function buildBusinessConnectPayload(ownerId: string): {
  text: string;
  reply_markup: Record<string, unknown>;
} {
  const ub = userbotManager.getStatus(ownerId);
  const globalCfg = getGlobalBotConfig();
  const botHandle = globalCfg.botUsername || '@XsveoX_official_bot';
  const isBizActive = Boolean(ub.businessConnected);

  const lines = [
    '<b>💼 Подключение через «Автоматизацию чатов»</b>',
    '',
    `<b>Статус:</b> ${
      isBizActive
        ? `✅ Подключено (${escapeHtml(ub.accountLabel?.replace(/^💼\s*/, '') || 'Telegram Business')})`
        : '⚪️ Ожидает подключения в настройках Telegram'
    }`,
    '',
    'Бот работает через официальный режим <b>Telegram Business</b> — <b>доступ к вашей сессии, номеру телефона и кодам входа не требуется</b>.',
    '',
    '<b>Как подключить за 30 секунд:</b>',
    '1. Откройте в Telegram: <b>Настройки → Telegram для бизнеса → Чат-боты</b> («Автоматизация чатов»).',
    `2. В поле <i>«Ссылка или @имя бота»</i> укажите: <code>${escapeHtml(botHandle)}</code>`,
    '3. Выберите <b>«Все личные чаты, кроме...»</b> (или нужные чаты) и оставьте право на чтение сообщений.',
    '4. Нажмите сохранить — бот сразу начнёт архивировать личные чаты и присылать уведомления об удалениях и правках.',
    '',
    '<i>Примечание: для работы функции в @BotFather у бота должен быть включён Business Mode, а у вашего аккаунта Telegram — подписка Premium / Business.</i>',
  ];

  const keyboard: Array<Array<Record<string, unknown>>> = [
    [{ text: '🔄 Проверить подключение', callback_data: 'connect_business' }],
  ];
  if (ub.mode === 'userbot') {
    keyboard.push([{ text: '🔌 Отключить старую MTProto-сессию', callback_data: 'logout' }]);
  }
  keyboard.push([{ text: '🏠 Главное меню', callback_data: 'menu' }]);

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildMainMenuPayload(ownerId: string): {
  text: string;
  reply_markup: Record<string, unknown>;
} {
  const cfg = ensureUserAccount(ownerId);
  const ub = userbotManager.getStatus(ownerId);
  const stats = getRetentionStats(ownerId);

  const ubStatus =
    ub.mode === 'business'
      ? `✅ Автоматизация чатов (${escapeHtml(ub.accountLabel?.replace(/^💼\s*/, '') || 'Telegram Business')})`
      : ub.authState === 'connected'
      ? `⚠️ Сессия MTProto (${escapeHtml(ub.accountLabel || 'аккаунт')})`
      : ub.authState === 'awaiting_code'
      ? '📩 Ожидается код подтверждения'
      : ub.authState === 'awaiting_password'
      ? '🔐 Ожидается облачный пароль 2FA'
      : ub.authState === 'connecting'
      ? '⏳ Подключение...'
      : ub.authState === 'error'
      ? `❌ Ошибка: ${escapeHtml(ub.errorMessage || 'сбой')}`
      : '⚪️ Не подключено';

  const lines = [
    '<b>sveoSAVE — личный кабинет в Telegram</b>',
    '',
    `<b>Ваш ID (для веб-панели):</b> <code>${escapeHtml(ownerId)}</code>`,
    `<b>Подключение:</b> ${ubStatus}`,
    `<b>Ваш архив SQLite:</b> ${stats.totalMessages} сообщ. · ${formatBytes(stats.dbSizeBytes)}`,
    `<b>Зафиксировано:</b> 🗑 удалений: <b>${stats.deletedEvents}</b> · ✏️ правок: <b>${stats.editedEvents}</b>`,
    `<b>Хранение:</b> ${stats.retentionDays} дн. · ЛС: ${cfg.trackPrivate ? 'вкл' : 'выкл'}${
      ub.mode === 'userbot' ? ` · Группы (&lt;50, до ${cfg.maxGroupMembers}): ${cfg.trackGroups ? 'вкл' : 'выкл'}` : ''
    }`,
  ];

  const keyboard: Array<Array<Record<string, unknown>>> = [];
  if (ub.mode === 'business') {
    keyboard.push([{ text: '💼 Настройка «Автоматизации чатов»', callback_data: 'connect_business' }]);
  } else {
    keyboard.push([{ text: '💼 Подключить через «Автоматизацию чатов»', callback_data: 'connect_business' }]);
    if (ub.mode === 'userbot') {
      keyboard.push([{ text: '🔌 Отключить старую MTProto-сессию', callback_data: 'logout' }]);
    }
  }

  keyboard.push(
    [
      { text: `📋 Лента (${stats.totalEvents})`, callback_data: 'events:all:0' },
      { text: `🗄 Архив (${stats.totalMessages})`, callback_data: 'archive:all:0' },
    ],
    [
      { text: '🔍 Поиск', callback_data: 'search_prompt' },
      { text: '💬 Чаты и фильтры', callback_data: 'chats:0' },
    ],
    [
      { text: '⚙️ Настройки', callback_data: 'settings' },
      { text: '🧪 Тест события', callback_data: 'test_menu' },
    ],
    [{ text: '🧹 Очистить старые записи', callback_data: 'purge_now' }]
  );

  return {
    text: lines.join('\n'),
    reply_markup: {
      inline_keyboard: keyboard,
    },
  };
}

function buildEventsPayload(
  ownerId: string,
  filter: 'all' | 'deleted' | 'edited',
  page: number
): {
  text: string;
  reply_markup: Record<string, unknown>;
} {
  const allEvents = listAuditEvents(ownerId, {
    eventType: filter,
    limit: 60,
  });

  const perPage = 4;
  const totalPages = Math.max(1, Math.ceil(allEvents.length / perPage));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = allEvents.slice(safePage * perPage, safePage * perPage + perPage);

  const filterTitle =
    filter === 'deleted' ? 'Удалённые' : filter === 'edited' ? 'Изменённые' : 'Все события';

  const lines: string[] = [
    `<b>📋 Лента событий — ${filterTitle}</b> (${allEvents.length})`,
    '',
  ];

  if (slice.length === 0) {
    lines.push('<i>Событий по этому фильтру пока нет.</i>');
  } else {
    for (const evt of slice) {
      const icon = evt.eventType === 'deleted' ? '🗑' : '✏️';
      const kind = evt.eventType === 'deleted' ? 'Удалено' : 'Изменено';
      const media = formatMediaLabel(evt.mediaType, evt.mediaName);
      lines.push(
        `${icon} <b>${kind}</b> · <b>${escapeHtml(evt.chatTitle)}</b> (${escapeHtml(evt.authorName)})`
      );
      lines.push(`<code>#${evt.tgMessageId}</code> · ${formatUnixDate(evt.occurredAt)}`);
      if (media) {
        lines.push(`📎 ${escapeHtml(media)}`);
      }
      if (evt.eventType === 'deleted') {
        lines.push(`Оригинал: ${escapeHtml(truncateText(evt.oldContent || '(без текста)', 160))}`);
      } else {
        lines.push(`Было: ${escapeHtml(truncateText(evt.oldContent || '(пусто)', 90))}`);
        lines.push(`Стало: ${escapeHtml(truncateText(evt.newContent || '(пусто)', 90))}`);
      }
      lines.push('');
    }
  }

  const detailButtons = slice.map((evt) => ({
    text: `#${evt.tgMessageId}`,
    callback_data: `event_detail:${evt.id}:${filter}:${safePage}`,
  }));

  const navRow: Array<Record<string, unknown>> = [];
  if (safePage > 0) {
    navRow.push({ text: '◀️ Назад', callback_data: `events:${filter}:${safePage - 1}` });
  }
  navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `events:${filter}:${safePage}` });
  if (safePage < totalPages - 1) {
    navRow.push({ text: 'Вперёд ▶️', callback_data: `events:${filter}:${safePage + 1}` });
  }

  const keyboard: Array<Array<Record<string, unknown>>> = [
    [
      { text: filter === 'all' ? '• Все •' : 'Все', callback_data: 'events:all:0' },
      { text: filter === 'deleted' ? '• 🗑 Удалённые •' : '🗑 Удалённые', callback_data: 'events:deleted:0' },
      { text: filter === 'edited' ? '• ✏️ Изменённые •' : '✏️ Изменённые', callback_data: 'events:edited:0' },
    ],
  ];
  if (detailButtons.length > 0) {
    keyboard.push(detailButtons);
  }
  keyboard.push(navRow);
  keyboard.push([{ text: '🏠 Главное меню', callback_data: 'menu' }]);

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildEventDetailPayload(
  ownerId: string,
  eventId: number,
  backFilter: string,
  backPage: number
): { text: string; reply_markup: Record<string, unknown> } {
  const evt = Number.isInteger(eventId) ? findAuditEventById(ownerId, eventId) : null;
  if (!evt) {
    return {
      text: 'Событие не найдено (возможно, удалено по сроку хранения).',
      reply_markup: {
        inline_keyboard: [[{ text: '◀️ К ленте', callback_data: `events:${backFilter}:${backPage}` }]],
      },
    };
  }

  const media = formatMediaLabel(evt.mediaType, evt.mediaName);
  const lines = [
    evt.eventType === 'deleted'
      ? '🗑 <b>Восстановленное сообщение</b>'
      : '✏️ <b>История редактирования</b>',
    '',
    `<b>Чат:</b> ${escapeHtml(evt.chatTitle)} (${evt.chatType === 'group' ? 'Группа' : 'Личный чат'})`,
    `<b>Автор:</b> ${escapeHtml(evt.authorName)}`,
    `<b>Время:</b> <code>${formatUnixDate(evt.occurredAt)}</code>`,
    `<b>ID:</b> <code>#${evt.tgMessageId}</code>`,
  ];
  if (media) lines.push(`<b>Вложение:</b> ${escapeHtml(media)}`);
  lines.push('');

  if (evt.eventType === 'deleted') {
    lines.push(`<b>Оригинальный текст:</b>\n${escapeHtml(truncateText(evt.oldContent || '(без текста)', 2400))}`);
  } else {
    lines.push(`<b>Было:</b>\n${escapeHtml(truncateText(evt.oldContent || '(пусто)', 1200))}`);
    lines.push('');
    lines.push(`<b>Стало:</b>\n${escapeHtml(truncateText(evt.newContent || '(пусто)', 1200))}`);
  }

  return {
    text: lines.join('\n'),
    reply_markup: {
      inline_keyboard: [
        [{ text: '◀️ Назад к ленте', callback_data: `events:${backFilter}:${backPage}` }],
        [{ text: '🏠 Главное меню', callback_data: 'menu' }],
      ],
    },
  };
}

function buildArchivePayload(
  ownerId: string,
  filter: 'all' | 'private' | 'group' | 'deleted',
  page: number,
  searchQuery = ''
): { text: string; reply_markup: Record<string, unknown> } {
  const rows = listMessages(ownerId, {
    chatType: filter === 'private' || filter === 'group' ? filter : 'all',
    deletedOnly: filter === 'deleted',
    query: searchQuery,
    limit: 100,
  });

  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = rows.slice(safePage * perPage, safePage * perPage + perPage);

  const titleMap = {
    all: 'Все чаты',
    private: 'Личные чаты',
    group: 'Группы',
    deleted: 'Только удалённые',
  };

  const lines: string[] = [
    searchQuery
      ? `<b>🔍 Поиск: «${escapeHtml(searchQuery)}»</b> (найдено: ${rows.length})`
      : `<b>🗄 Архив SQLite — ${titleMap[filter]}</b> (${rows.length})`,
    '',
  ];

  if (slice.length === 0) {
    lines.push('<i>Сообщений не найдено.</i>');
  } else {
    for (const msg of slice) {
      const dir = msg.direction === 'incoming' ? '📥' : '📤';
      const status = msg.isDeleted ? ' [УДАЛЕНО]' : msg.editedAt ? ' [ИЗМЕНЕНО]' : '';
      const media = formatMediaLabel(msg.mediaType, msg.mediaName);
      lines.push(
        `${dir} <b>${escapeHtml(msg.chatTitle)}</b> · ${escapeHtml(msg.senderName)}${status}`
      );
      lines.push(`<code>#${msg.tgMessageId}</code> · ${formatUnixDate(msg.createdAt)}`);
      if (media) lines.push(`📎 ${escapeHtml(media)}`);
      lines.push(escapeHtml(truncateText(msg.content || '(без текста)', 140)));
      lines.push('');
    }
  }

  const navRow: Array<Record<string, unknown>> = [];
  if (!searchQuery) {
    if (safePage > 0) navRow.push({ text: '◀️', callback_data: `archive:${filter}:${safePage - 1}` });
    navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `archive:${filter}:${safePage}` });
    if (safePage < totalPages - 1) navRow.push({ text: '▶️', callback_data: `archive:${filter}:${safePage + 1}` });
  }

  const keyboard: Array<Array<Record<string, unknown>>> = [
    [
      { text: filter === 'all' ? '• Все •' : 'Все', callback_data: 'archive:all:0' },
      { text: filter === 'private' ? '• ЛС •' : 'ЛС', callback_data: 'archive:private:0' },
      { text: filter === 'group' ? '• Группы •' : 'Группы', callback_data: 'archive:group:0' },
      { text: filter === 'deleted' ? '• 🗑 •' : '🗑', callback_data: 'archive:deleted:0' },
    ],
  ];
  if (navRow.length > 0) keyboard.push(navRow);
  keyboard.push([
    { text: '🔍 Поиск по архиву', callback_data: 'search_prompt' },
    { text: '🏠 Меню', callback_data: 'menu' },
  ]);

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildChatsPayload(
  ownerId: string,
  page: number
): { text: string; reply_markup: Record<string, unknown> } {
  const chats = listChatSummaries(ownerId);
  const perPage = 5;
  const totalPages = Math.max(1, Math.ceil(chats.length / perPage));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = chats.slice(safePage * perPage, safePage * perPage + perPage);

  const lines: string[] = [
    `<b>💬 Ваши чаты и исключения</b> (${chats.length})`,
    'Нажмите на чат ниже, чтобы исключить его или вернуть в отслеживание.',
    '',
  ];

  const keyboard: Array<Array<Record<string, unknown>>> = [];
  if (slice.length === 0) {
    lines.push('<i>Пока нет записанных чатов.</i>');
  } else {
    for (const ch of slice) {
      const kind = ch.chatType === 'group' ? 'Группа' : 'ЛС';
      const stateLabel = ch.isExcluded ? '🚫 Исключён' : '✅ Отслеживается';
      lines.push(`<b>${escapeHtml(ch.chatTitle)}</b> (${kind}) — ${stateLabel}`);
      lines.push(
        `Сообщений: ${ch.messageCount} · Правок: ${ch.editedCount} · Удалений: ${ch.deletedCount} · ID: <code>${escapeHtml(ch.chatId)}</code>`
      );
      lines.push('');

      const shortTitle = ch.chatTitle.slice(0, 22);
      keyboard.push([
        {
          text: ch.isExcluded ? `✅ Вернуть: ${shortTitle}` : `🚫 Исключить: ${shortTitle}`,
          callback_data: ch.isExcluded
            ? `chat_inc:${ch.chatId}:${safePage}`
            : `chat_exc:${ch.chatId}:${safePage}`,
        },
      ]);
    }
  }

  if (totalPages > 1) {
    const nav: Array<Record<string, unknown>> = [];
    if (safePage > 0) nav.push({ text: '◀️', callback_data: `chats:${safePage - 1}` });
    nav.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `chats:${safePage}` });
    if (safePage < totalPages - 1) nav.push({ text: '▶️', callback_data: `chats:${safePage + 1}` });
    keyboard.push(nav);
  }

  keyboard.push([
    { text: '➕ Исключить по Chat ID', callback_data: 'exclude_prompt' },
    { text: '🏠 Меню', callback_data: 'menu' },
  ]);

  return {
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function buildSettingsPayload(ownerId: string): {
  text: string;
  reply_markup: Record<string, unknown>;
} {
  const cfg = ensureUserAccount(ownerId);
  const globalCfg = getGlobalBotConfig();
  const isAdmin = !globalCfg.adminOwnerId || ownerId === globalCfg.adminOwnerId;
  const lines = [
    '<b>⚙️ Ваши настройки фильтрации и хранения</b>',
    '',
    `<b>Личные чаты (ЛС):</b> ${cfg.trackPrivate ? '✅ Включены' : '⚪️ Выключены'}`,
    `<b>Группы (&lt;50 чел.):</b> ${cfg.trackGroups ? '✅ Включены' : '⚪️ Выключены'}`,
    `<b>Макс. участников в группе:</b> до ${cfg.maxGroupMembers} (строго &lt; 50)`,
    `<b>Срок хранения SQLite:</b> ${cfg.retentionDays} дн.`,
  ];

  const bottomRow: Array<Record<string, unknown>> = [];
  if (isAdmin && (!cfg.apiId || !cfg.apiHash)) {
    bottomRow.push({ text: '🔑 Задать API ID/Hash', callback_data: 'set_keys_prompt' });
  }
  bottomRow.push({ text: '🏠 Меню', callback_data: 'menu' });

  return {
    text: lines.join('\n'),
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: `Личные чаты: ${cfg.trackPrivate ? 'ВКЛ' : 'ВЫКЛ'}`,
            callback_data: 'set_toggle_private',
          },
          {
            text: `Группы (<50): ${cfg.trackGroups ? 'ВКЛ' : 'ВЫКЛ'}`,
            callback_data: 'set_toggle_groups',
          },
        ],
        [
          { text: 'До 15', callback_data: 'set_max_grp:15' },
          { text: 'До 30', callback_data: 'set_max_grp:30' },
          { text: 'До 49 (<50)', callback_data: 'set_max_grp:49' },
        ],
        [
          { text: 'Хранить 7 дн.', callback_data: 'set_ret:7' },
          { text: '14 дн.', callback_data: 'set_ret:14' },
          { text: '30 дн.', callback_data: 'set_ret:30' },
        ],
        bottomRow,
      ],
    },
  };
}

function buildTestMenuPayload(): { text: string; reply_markup: Record<string, unknown> } {
  return {
    text: [
      '<b>🧪 Тест песочницы sveoSAVE</b>',
      '',
      'Эти кнопки записывают тестовые события в ваш личный раздел SQLite и отправляют уведомления только вам.',
    ].join('\n'),
    reply_markup: {
      inline_keyboard: [
        [
          { text: '➕ Новое сообщение', callback_data: 'sim:seed_dialog' },
          { text: '✏️ Изменить последнее', callback_data: 'sim:edit_latest' },
        ],
        [
          { text: '🗑 Удалить последнее', callback_data: 'sim:delete_latest' },
          { text: '⏳ Запись >14 дн.', callback_data: 'sim:seed_expired' },
        ],
        [
          { text: '🧹 Проверить очистку', callback_data: 'purge_now' },
          { text: '🏠 Меню', callback_data: 'menu' },
        ],
      ],
    },
  };
}

async function sendOrEdit(
  botToken: string,
  chatId: string,
  payload: { text: string; reply_markup?: Record<string, unknown> },
  editMessageId?: number
): Promise<void> {
  if (editMessageId) {
    const res = await callTelegramBotApi(botToken, 'editMessageText', {
      chat_id: chatId,
      message_id: editMessageId,
      text: payload.text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: payload.reply_markup,
    });
    if (res.ok) return;
  }

  await callTelegramBotApi(botToken, 'sendMessage', {
    chat_id: chatId,
    text: payload.text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: payload.reply_markup,
  });
}

async function startChatLoginPrompt(
  botToken: string,
  ownerId: string,
  editMessageId?: number
): Promise<void> {
  const cfg = ensureUserAccount(ownerId);
  const globalCfg = getGlobalBotConfig();
  const isAdmin = !globalCfg.adminOwnerId || ownerId === globalCfg.adminOwnerId;
  const state = getDialogState(ownerId);

  if (!cfg.apiId || !cfg.apiHash) {
    if (!isAdmin) {
      state.mode = 'idle';
      await sendOrEdit(
        botToken,
        ownerId,
        {
          text: '⚠️ Приложение ещё не настроено администратором. Попробуйте позже.',
          reply_markup: {
            inline_keyboard: [[{ text: '🏠 Меню', callback_data: 'menu' }]],
          },
        },
        editMessageId
      );
      return;
    }

    state.mode = 'await_keys';
    await sendOrEdit(
      botToken,
      ownerId,
      {
        text: [
          '<b>🔑 Шаг 1: Ключи приложения Telegram</b>',
          '',
          'Отправьте в чат ваши <code>API_ID</code> и <code>API_HASH</code> через пробел (например: <code>12345678 abcdef...</code>).',
        ].join('\n'),
        reply_markup: {
          inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'cancel_input' }]],
        },
      },
      editMessageId
    );
    return;
  }

  state.mode = 'await_phone';
  const buttons: Array<Array<Record<string, unknown>>> = [];
  if (cfg.phone) {
    buttons.push([
      { text: `📱 Использовать ${cfg.phone}`, callback_data: 'login_saved_phone' },
    ]);
  }
  buttons.push([{ text: '❌ Отмена', callback_data: 'cancel_input' }]);

  await sendOrEdit(
    botToken,
    ownerId,
    {
      text: [
        '<b>📱 Подключение вашего аккаунта Telegram</b>',
        '',
        'Отправьте ваш номер телефона в международном формате (например: <code>+79991234567</code>).',
        'Никакие ключи вводить не нужно — ваш архив и сессия полностью изолированы от других пользователей.',
      ].join('\n'),
      reply_markup: { inline_keyboard: buttons },
    },
    editMessageId
  );
}

function buildCodeKeypadPayload(digitCount: number): {
  text: string;
  reply_markup: Record<string, unknown>;
} {
  const dots = digitCount > 0 ? Array(digitCount).fill('•').join(' ') : 'пока не введён';
  return {
    text: [
      '<b>📩 Код подтверждения отправлен в Telegram!</b>',
      '',
      `<b>Набрано:</b> <code>${dots}</code> (${digitCount} цифр)`,
      '',
      '⚠️ <b>Не отправляйте код обычным сообщением в чат</b> — Telegram сразу аннулирует его. Наберите цифры кнопками ниже и нажмите <b>✅ Войти</b>:',
    ].join('\n'),
    reply_markup: {
      inline_keyboard: [
        [
          { text: '1', callback_data: 'code_d:1' },
          { text: '2', callback_data: 'code_d:2' },
          { text: '3', callback_data: 'code_d:3' },
        ],
        [
          { text: '4', callback_data: 'code_d:4' },
          { text: '5', callback_data: 'code_d:5' },
          { text: '6', callback_data: 'code_d:6' },
        ],
        [
          { text: '7', callback_data: 'code_d:7' },
          { text: '8', callback_data: 'code_d:8' },
          { text: '9', callback_data: 'code_d:9' },
        ],
        [
          { text: '⌫ Стереть', callback_data: 'code_bksp' },
          { text: '0', callback_data: 'code_d:0' },
          { text: '✅ Войти', callback_data: 'code_ok' },
        ],
        [{ text: '❌ Отмена', callback_data: 'cancel_input' }],
      ],
    },
  };
}

async function processSubmittedCode(
  botToken: string,
  ownerId: string,
  cleanCode: string,
  editMessageId?: number
): Promise<void> {
  const state = getDialogState(ownerId);
  try {
    const status = await userbotManager.submitCode(ownerId, cleanCode);
    if (status.authState === 'awaiting_password') {
      state.mode = 'await_password';
      state.pendingCode = '';
      await sendOrEdit(
        botToken,
        ownerId,
        {
          text: [
            '<b>🔐 Требуется облачный пароль (2FA)</b>',
            '',
            'Отправьте ваш облачный пароль 2FA ответным сообщением — я сразу удалю его из истории чата после проверки.',
          ].join('\n'),
          reply_markup: {
            inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'cancel_input' }]],
          },
        },
        editMessageId
      );
    } else if (status.authState === 'connected') {
      state.mode = 'idle';
      state.pendingCode = '';
      const menu = buildMainMenuPayload(ownerId);
      await sendOrEdit(
        botToken,
        ownerId,
        {
          text: `✅ <b>Ваша сессия подключена!</b> (${escapeHtml(status.accountLabel || 'аккаунт')})\n\n${menu.text}`,
          reply_markup: menu.reply_markup,
        },
        editMessageId
      );
    } else {
      state.mode = 'idle';
      state.pendingCode = '';
      await sendOrEdit(
        botToken,
        ownerId,
        {
          text: `❌ Ошибка входа: ${escapeHtml(status.errorMessage || 'неверный код')}`,
          reply_markup: {
            inline_keyboard: [
              [{ text: '🔁 Повторить вход', callback_data: 'login' }],
              [{ text: '🏠 Меню', callback_data: 'menu' }],
            ],
          },
        },
        editMessageId
      );
    }
  } catch (err) {
    state.mode = 'idle';
    state.pendingCode = '';
    await sendOrEdit(
      botToken,
      ownerId,
      {
        text: `❌ ${escapeHtml(err instanceof Error ? err.message : 'Ошибка проверки кода')}`,
        reply_markup: {
          inline_keyboard: [[{ text: '🔁 Повторить вход', callback_data: 'login' }]],
        },
      },
      editMessageId
    );
  }
}

async function runPhoneAuthFromChat(
  botToken: string,
  ownerId: string,
  rawPhone: string
): Promise<void> {
  const cfg = ensureUserAccount(ownerId);
  if (!cfg.apiId || !cfg.apiHash) {
    await startChatLoginPrompt(botToken, ownerId);
    return;
  }

  const cleaned = rawPhone.trim().replace(/[\s-]/g, '');
  if (!/^\+?\d{7,15}$/.test(cleaned)) {
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: 'Неверный формат номера. Отправьте номер в формате <code>+79991234567</code>.',
      parse_mode: 'HTML',
    });
    return;
  }

  const normalizedPhone = cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
  await callTelegramBotApi(botToken, 'sendMessage', {
    chat_id: ownerId,
    text: `⏳ Подключаюсь к серверам Telegram для номера <code>${escapeHtml(normalizedPhone)}</code>...`,
    parse_mode: 'HTML',
  });

  const status = await userbotManager.startAuth(ownerId, {
    apiId: cfg.apiId,
    apiHash: cfg.apiHash,
    phone: normalizedPhone,
  });

  const state = getDialogState(ownerId);

  if (status.authState === 'awaiting_code') {
    state.mode = 'await_code';
    state.pendingCode = '';
    const keypad = buildCodeKeypadPayload(0);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: keypad.text,
      parse_mode: 'HTML',
      reply_markup: keypad.reply_markup,
    });
  } else if (status.authState === 'connected') {
    state.mode = 'idle';
    const menu = buildMainMenuPayload(ownerId);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: `✅ Ваша сессия подключена (${escapeHtml(status.accountLabel || 'аккаунт')})!\n\n${menu.text}`,
      parse_mode: 'HTML',
      reply_markup: menu.reply_markup,
    });
  } else {
    state.mode = 'idle';
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: `❌ Не удалось запросить код: ${escapeHtml(status.errorMessage || 'неизвестная ошибка')}`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔁 Повторить вход', callback_data: 'login' }],
          [{ text: '🏠 Меню', callback_data: 'menu' }],
        ],
      },
    });
  }
}

async function runSandboxAction(
  ownerId: string,
  action: 'seed_dialog' | 'edit_latest' | 'delete_latest' | 'seed_expired'
): Promise<{ ok: boolean; note: string }> {
  const now = Math.floor(Date.now() / 1000);

  if (action === 'seed_expired') {
    const saved = saveMessage({
      ownerId,
      tgMessageId: Math.floor(80000 + Math.random() * 19000),
      chatId: 'sandbox_old_1',
      chatTitle: 'Архивный чат (16 дней назад)',
      chatType: 'private',
      senderId: 'sandbox_u_old',
      senderName: 'Дмитрий Орлов',
      direction: 'incoming',
      content: 'Старое сообщение старше 14 дней для проверки автоочистки SQLite.',
      mediaType: 'none',
      mediaName: null,
      createdAt: now - 16 * 86400,
    });
    userbotManager.emit(ownerId, { type: 'new_message', message: saved });
    return { ok: true, note: '⏳ Добавлена тестовая запись возрастом 16 дней.' };
  }

  if (action === 'edit_latest') {
    const recent = listMessages(ownerId, { limit: 30 }).find((m) => !m.isDeleted);
    if (!recent) {
      return { ok: false, note: 'В вашем архиве нет активных сообщений. Сначала нажмите «Новое сообщение».' };
    }
    const newText = `${recent.content} (исправлено: встречу перенесли на 19:30 в другом месте)`;
    markMessageEdited(ownerId, recent.id, newText, now);
    const auditEvent = createAuditEvent({
      ownerId,
      eventType: 'edited',
      tgMessageId: recent.tgMessageId,
      chatId: recent.chatId,
      chatTitle: recent.chatTitle,
      chatType: recent.chatType,
      authorName: recent.senderName,
      oldContent: recent.content,
      newContent: newText,
      mediaType: recent.mediaType,
      mediaName: recent.mediaName,
      botNotified: false,
      botError: null,
      occurredAt: now,
    });
    const delivery = await sendAuditNotification(auditEvent);
    updateAuditBotStatus(ownerId, auditEvent.id, delivery.notified, delivery.error);
    auditEvent.botNotified = delivery.notified;
    auditEvent.botError = delivery.error;
    userbotManager.emit(ownerId, { type: 'audit_event', event: auditEvent });
    return { ok: true, note: '✏️ Правка зафиксирована и отправлена в чат.' };
  }

  if (action === 'delete_latest') {
    const recent = listMessages(ownerId, { limit: 30 }).find((m) => !m.isDeleted);
    if (!recent) {
      return { ok: false, note: 'В вашем архиве нет активных сообщений. Сначала нажмите «Новое сообщение».' };
    }
    markMessageDeleted(ownerId, recent.id);
    const auditEvent = createAuditEvent({
      ownerId,
      eventType: 'deleted',
      tgMessageId: recent.tgMessageId,
      chatId: recent.chatId,
      chatTitle: recent.chatTitle,
      chatType: recent.chatType,
      authorName: recent.senderName,
      oldContent: recent.content,
      newContent: null,
      mediaType: recent.mediaType,
      mediaName: recent.mediaName,
      botNotified: false,
      botError: null,
      occurredAt: now,
    });
    const delivery = await sendAuditNotification(auditEvent);
    updateAuditBotStatus(ownerId, auditEvent.id, delivery.notified, delivery.error);
    auditEvent.botNotified = delivery.notified;
    auditEvent.botError = delivery.error;
    userbotManager.emit(ownerId, { type: 'audit_event', event: auditEvent });
    return { ok: true, note: '🗑 Удаление зафиксировано, оригинал отправлен в чат.' };
  }

  const samples: Array<{
    chatId: string;
    chatTitle: string;
    chatType: ChatType;
    senderId: string;
    senderName: string;
    direction: MessageDirection;
    content: string;
    mediaType: MediaType;
    mediaName: string | null;
  }> = [
    {
      chatId: 'sandbox_anna_k',
      chatTitle: 'Анна Ковалёва',
      chatType: 'private',
      senderId: 'u_anna',
      senderName: 'Анна Ковалёва',
      direction: 'incoming',
      content: 'Отправляю финальную смету по проекту: бюджет 145 000 ₽, оплата до пятницы.',
      mediaType: 'document',
      mediaName: 'smeta_final_v2.pdf',
    },
    {
      chatId: 'sandbox_team_chat',
      chatTitle: 'Рабочий чат (4 участника)',
      chatType: 'group',
      senderId: 'u_ilya',
      senderName: 'Илья Соколов',
      direction: 'incoming',
      content: 'Код доступа от тестового стенда сбросил в личку, пароль временный: K9x-440.',
      mediaType: 'none',
      mediaName: null,
    },
  ];

  const pick = samples[Math.floor(Math.random() * samples.length)];
  let tgId = Math.floor(400000 + Math.random() * 500000);
  while (findMessage(ownerId, tgId, pick.chatId)) {
    tgId += 1;
  }

  const saved = saveMessage({
    ownerId,
    tgMessageId: tgId,
    chatId: pick.chatId,
    chatTitle: pick.chatTitle,
    chatType: pick.chatType,
    senderId: pick.senderId,
    senderName: pick.senderName,
    direction: pick.direction,
    content: pick.content,
    mediaType: pick.mediaType,
    mediaName: pick.mediaName,
    createdAt: now,
  });

  userbotManager.emit(ownerId, { type: 'new_message', message: saved });
  return { ok: true, note: `➕ Сохранено сообщение #${saved.tgMessageId} (${saved.chatTitle}).` };
}

interface TelegramBotUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramBotChat {
  id: number;
  type?: string;
  title?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramBusinessConnection {
  id: string;
  user: TelegramBotUser;
  user_chat_id: number;
  date: number;
  is_enabled: boolean;
  rights?: {
    can_read_messages?: boolean;
  };
}

interface TelegramBotMessage {
  message_id: number;
  business_connection_id?: string;
  from?: TelegramBotUser;
  chat: TelegramBotChat;
  date?: number;
  edit_date?: number;
  text?: string;
  caption?: string;
  photo?: unknown[];
  voice?: { duration?: number };
  video_note?: { duration?: number };
  video?: { file_name?: string };
  document?: { file_name?: string };
  sticker?: { emoji?: string };
  audio?: { file_name?: string; title?: string };
  animation?: { file_name?: string };
}

interface TelegramBusinessMessagesDeleted {
  business_connection_id: string;
  chat: TelegramBotChat;
  message_ids: number[];
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type?: string };
    from?: { id: number };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number };
    message?: {
      message_id: number;
      chat: { id: number; type?: string };
    };
    data?: string;
  };
  business_connection?: TelegramBusinessConnection;
  business_message?: TelegramBotMessage;
  edited_business_message?: TelegramBotMessage;
  deleted_business_messages?: TelegramBusinessMessagesDeleted;
}

function formatBotUserName(user?: TelegramBotUser, fallback = 'Пользователь'): string {
  if (!user) return fallback;
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (user.username) return `@${user.username}`;
  return fallback;
}

function formatBotChatTitle(chat: TelegramBotChat): string {
  if (chat.title) return chat.title;
  const full = [chat.first_name, chat.last_name].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (chat.username) return `@${chat.username}`;
  return `Чат ${chat.id}`;
}

function extractBotMediaMeta(msg: TelegramBotMessage): {
  mediaType: MediaType;
  mediaName: string | null;
} {
  if (msg.voice) return { mediaType: 'voice', mediaName: 'voice_message.ogg' };
  if (msg.video_note) return { mediaType: 'video_note', mediaName: 'video_note.mp4' };
  if (msg.photo && msg.photo.length > 0) return { mediaType: 'photo', mediaName: 'photo.jpg' };
  if (msg.video) return { mediaType: 'video', mediaName: msg.video.file_name || 'video.mp4' };
  if (msg.animation) {
    return { mediaType: 'video', mediaName: msg.animation.file_name || 'animation.mp4' };
  }
  if (msg.document) {
    return { mediaType: 'document', mediaName: msg.document.file_name || 'document' };
  }
  if (msg.audio) {
    return {
      mediaType: 'document',
      mediaName: msg.audio.file_name || msg.audio.title || 'audio.mp3',
    };
  }
  if (msg.sticker) {
    return {
      mediaType: 'sticker',
      mediaName: msg.sticker.emoji ? `sticker_${msg.sticker.emoji}` : 'sticker.webp',
    };
  }
  return { mediaType: 'none', mediaName: null };
}

async function handleBusinessConnection(
  botToken: string,
  bc: TelegramBusinessConnection
): Promise<void> {
  const ownerId = String(bc.user_chat_id || bc.user.id);
  ensureUserAccount(ownerId);

  const baseName = formatBotUserName(bc.user, `Пользователь ${ownerId}`);
  const userLabel = bc.user.username ? `${baseName} (@${bc.user.username})` : baseName;

  upsertBusinessConnection({
    connectionId: bc.id,
    ownerId,
    userLabel,
    isEnabled: bc.is_enabled,
  });

  userbotManager.emit(ownerId, {
    type: 'status',
    status: userbotManager.getStatus(ownerId),
  });

  const menu = buildMainMenuPayload(ownerId);
  let notice = '';
  if (bc.is_enabled) {
    const canRead = bc.rights?.can_read_messages !== false;
    notice = canRead
      ? '✅ <b>Автоматизация чатов подключена!</b> Доступ к вашей сессии больше не нужен — бот уже отслеживает личные чаты.'
      : '⚠️ <b>Автоматизация чатов подключена, но у бота нет права чтения сообщений.</b> Откройте «Настройки → Telegram для бизнеса → Чат-боты» и разрешите боту чтение сообщений.';
  } else {
    notice = '⚪️ <b>Автоматизация чатов отключена</b> в настройках Telegram для бизнеса.';
  }

  await callTelegramBotApi(botToken, 'sendMessage', {
    chat_id: ownerId,
    text: `${notice}\n\n${menu.text}`,
    parse_mode: 'HTML',
    reply_markup: menu.reply_markup,
  });
}

async function handleBusinessMessage(msg: TelegramBotMessage): Promise<void> {
  if (!msg.business_connection_id) return;
  const conn = getBusinessConnectionById(msg.business_connection_id);
  if (!conn || !conn.isEnabled) return;

  const ownerId = conn.ownerId;
  const cfg = ensureUserAccount(ownerId);
  const chatId = String(msg.chat.id);
  const chatType: ChatType = msg.chat.type === 'private' ? 'private' : 'group';

  // Telegram Business Chatbots are for private chats; enforce strict group isolation
  if (chatType !== 'private' || !cfg.trackPrivate) return;
  if (isChatExcluded(ownerId, chatId)) return;

  const chatTitle = formatBotChatTitle(msg.chat);
  const senderId = msg.from ? String(msg.from.id) : chatId;
  const direction: MessageDirection = senderId === ownerId ? 'outgoing' : 'incoming';
  const senderName = msg.from ? formatBotUserName(msg.from, chatTitle) : chatTitle;
  const content = (msg.text ?? msg.caption ?? '').trim();
  const { mediaType, mediaName } = extractBotMediaMeta(msg);

  if (!content && mediaType === 'none') return;

  const saved = saveMessage({
    ownerId,
    tgMessageId: msg.message_id,
    chatId,
    chatTitle,
    chatType: 'private',
    senderId,
    senderName,
    direction,
    content,
    mediaType,
    mediaName,
    createdAt: msg.date || Math.floor(Date.now() / 1000),
  });

  userbotManager.emit(ownerId, { type: 'new_message', message: saved });
}

async function handleEditedBusinessMessage(msg: TelegramBotMessage): Promise<void> {
  if (!msg.business_connection_id) return;
  const conn = getBusinessConnectionById(msg.business_connection_id);
  if (!conn || !conn.isEnabled) return;

  const ownerId = conn.ownerId;
  const cfg = ensureUserAccount(ownerId);
  const chatId = String(msg.chat.id);
  if (msg.chat.type !== 'private' || !cfg.trackPrivate) return;
  if (isChatExcluded(ownerId, chatId)) return;

  const newContent = (msg.text ?? msg.caption ?? '').trim();
  const { mediaType, mediaName } = extractBotMediaMeta(msg);
  const existing = findMessage(ownerId, msg.message_id, chatId);

  if (!existing) {
    if (!newContent && mediaType === 'none') return;
    const chatTitle = formatBotChatTitle(msg.chat);
    const senderId = msg.from ? String(msg.from.id) : chatId;
    const saved = saveMessage({
      ownerId,
      tgMessageId: msg.message_id,
      chatId,
      chatTitle,
      chatType: 'private',
      senderId,
      senderName: msg.from ? formatBotUserName(msg.from, chatTitle) : chatTitle,
      direction: senderId === ownerId ? 'outgoing' : 'incoming',
      content: newContent,
      mediaType,
      mediaName,
      createdAt: msg.date || Math.floor(Date.now() / 1000),
    });
    userbotManager.emit(ownerId, { type: 'new_message', message: saved });
    return;
  }

  if (existing.content === newContent) return;

  const occurredAt = msg.edit_date || Math.floor(Date.now() / 1000);
  markMessageEdited(ownerId, existing.id, newContent, occurredAt);

  const auditEvent = createAuditEvent({
    ownerId,
    eventType: 'edited',
    tgMessageId: msg.message_id,
    chatId: existing.chatId,
    chatTitle: existing.chatTitle,
    chatType: existing.chatType,
    authorName: existing.senderName,
    oldContent: existing.content,
    newContent,
    mediaType: mediaType !== 'none' ? mediaType : existing.mediaType,
    mediaName: mediaName ?? existing.mediaName,
    botNotified: false,
    botError: null,
    occurredAt,
  });

  const delivery = await sendAuditNotification(auditEvent);
  updateAuditBotStatus(ownerId, auditEvent.id, delivery.notified, delivery.error);
  auditEvent.botNotified = delivery.notified;
  auditEvent.botError = delivery.error;
  userbotManager.emit(ownerId, { type: 'audit_event', event: auditEvent });
}

async function handleDeletedBusinessMessages(del: TelegramBusinessMessagesDeleted): Promise<void> {
  const conn = getBusinessConnectionById(del.business_connection_id);
  if (!conn || !conn.isEnabled) return;

  const ownerId = conn.ownerId;
  const cfg = ensureUserAccount(ownerId);
  const chatId = String(del.chat.id);
  if (del.chat.type && del.chat.type !== 'private') return;
  if (!cfg.trackPrivate || isChatExcluded(ownerId, chatId)) return;

  const occurredAt = Math.floor(Date.now() / 1000);
  for (const tgId of del.message_ids) {
    const existing = findMessage(ownerId, tgId, chatId) ?? findMessage(ownerId, tgId);
    if (!existing || existing.isDeleted) continue;

    markMessageDeleted(ownerId, existing.id);

    const auditEvent = createAuditEvent({
      ownerId,
      eventType: 'deleted',
      tgMessageId: tgId,
      chatId: existing.chatId,
      chatTitle: existing.chatTitle,
      chatType: existing.chatType,
      authorName: existing.senderName,
      oldContent: existing.content,
      newContent: null,
      mediaType: existing.mediaType,
      mediaName: existing.mediaName,
      botNotified: false,
      botError: null,
      occurredAt,
    });

    const delivery = await sendAuditNotification(auditEvent);
    updateAuditBotStatus(ownerId, auditEvent.id, delivery.notified, delivery.error);
    auditEvent.botNotified = delivery.notified;
    auditEvent.botError = delivery.error;
    userbotManager.emit(ownerId, { type: 'audit_event', event: auditEvent });
  }
}

async function handleTextMessage(
  botToken: string,
  ownerId: string,
  messageId: number,
  rawText: string
): Promise<void> {
  ensureUserAccount(ownerId);
  const text = rawText.trim();
  const state = getDialogState(ownerId);

  if (text === '/cancel') {
    state.mode = 'idle';
    await userbotManager.disconnect(ownerId, false);
    const menu = buildMainMenuPayload(ownerId);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: `Текущий ввод отменён.\n\n${menu.text}`,
      parse_mode: 'HTML',
      reply_markup: menu.reply_markup,
    });
    return;
  }

  if (text.startsWith('/start') || text.startsWith('/menu')) {
    state.mode = 'idle';
    const menu = buildMainMenuPayload(ownerId);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: menu.text,
      parse_mode: 'HTML',
      reply_markup: menu.reply_markup,
    });
    return;
  }

  if (text.startsWith('/connect') || text.startsWith('/login')) {
    state.mode = 'idle';
    const guide = buildBusinessConnectPayload(ownerId);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: guide.text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: guide.reply_markup,
    });
    return;
  }

  if (text.startsWith('/session_login')) {
    await startChatLoginPrompt(botToken, ownerId);
    return;
  }

  if (text.startsWith('/logout')) {
    state.mode = 'idle';
    await userbotManager.disconnect(ownerId, true);
    const menu = buildMainMenuPayload(ownerId);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: `🔌 Ваша старая MTProto-сессия отключена и удалена.\n\n${menu.text}`,
      parse_mode: 'HTML',
      reply_markup: menu.reply_markup,
    });
    return;
  }

  if (text.startsWith('/events')) {
    state.mode = 'idle';
    const p = buildEventsPayload(ownerId, 'all', 0);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: p.text,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  if (text.startsWith('/archive')) {
    state.mode = 'idle';
    const p = buildArchivePayload(ownerId, 'all', 0);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: p.text,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  if (text.startsWith('/search')) {
    const q = text.replace(/^\/search\s*/i, '').trim();
    if (!q) {
      state.mode = 'await_search';
      await callTelegramBotApi(botToken, 'sendMessage', {
        chat_id: ownerId,
        text: '🔍 Отправьте слово или фразу для поиска по вашему 14-дневному архиву:',
        reply_markup: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'cancel_input' }]] },
      });
      return;
    }
    state.mode = 'idle';
    const p = buildArchivePayload(ownerId, 'all', 0, q);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: p.text,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  if (text.startsWith('/chats')) {
    state.mode = 'idle';
    const p = buildChatsPayload(ownerId, 0);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: p.text,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  if (text.startsWith('/settings')) {
    state.mode = 'idle';
    const p = buildSettingsPayload(ownerId);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: p.text,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  if (text.startsWith('/test')) {
    state.mode = 'idle';
    const p = buildTestMenuPayload();
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: p.text,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  if (text.startsWith('/purge')) {
    state.mode = 'idle';
    const res = purgeExpiredRecordsForOwner(ownerId);
    const total = res.deletedMessages + res.deletedEvents;
    userbotManager.emit(ownerId, {
      type: 'retention_purge',
      deletedMessages: res.deletedMessages,
      deletedEvents: res.deletedEvents,
    });
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text:
        total > 0
          ? `🧹 Очистка выполнена: удалено <b>${total}</b> ваших устаревших записей.`
          : '🧹 Устаревших записей старше срока хранения нет.',
      parse_mode: 'HTML',
    });
    return;
  }

  if (state.mode === 'await_keys') {
    const parts = text.split(/\s+/).filter(Boolean);
    const parsedId = Number(parts[0]);
    const apiHash = parts[1] ?? '';
    if (!Number.isInteger(parsedId) || parsedId <= 0 || apiHash.length < 16) {
      await callTelegramBotApi(botToken, 'sendMessage', {
        chat_id: ownerId,
        text: 'Отправьте <code>API_ID</code> и <code>API_HASH</code> через пробел (например: <code>12345678 abcdef123456...</code>).',
        parse_mode: 'HTML',
      });
      return;
    }
    updateUserAccount(ownerId, { apiId: parsedId, apiHash });
    await callTelegramBotApi(botToken, 'deleteMessage', {
      chat_id: ownerId,
      message_id: messageId,
    });
    await startChatLoginPrompt(botToken, ownerId);
    return;
  }

  if (state.mode === 'await_phone') {
    await runPhoneAuthFromChat(botToken, ownerId, text);
    return;
  }

  if (state.mode === 'await_code') {
    const cleanCode = text.replace(/\D/g, '');
    if (!cleanCode) {
      await callTelegramBotApi(botToken, 'sendMessage', {
        chat_id: ownerId,
        text: 'Наберите код кнопками на клавиатуре выше (чтобы Telegram не аннулировал код).',
        parse_mode: 'HTML',
      });
      return;
    }
    await callTelegramBotApi(botToken, 'deleteMessage', {
      chat_id: ownerId,
      message_id: messageId,
    });
    await processSubmittedCode(botToken, ownerId, cleanCode);
    return;
  }

  if (state.mode === 'await_password') {
    await callTelegramBotApi(botToken, 'deleteMessage', {
      chat_id: ownerId,
      message_id: messageId,
    });
    try {
      const status = await userbotManager.submitPassword(ownerId, rawText);
      if (status.authState === 'connected') {
        state.mode = 'idle';
        const menu = buildMainMenuPayload(ownerId);
        await callTelegramBotApi(botToken, 'sendMessage', {
          chat_id: ownerId,
          text: `✅ <b>Вход выполнен!</b> Сессия сохранена только для вас, пароль удалён из чата.\n\n${menu.text}`,
          parse_mode: 'HTML',
          reply_markup: menu.reply_markup,
        });
      } else {
        state.mode = 'idle';
        await callTelegramBotApi(botToken, 'sendMessage', {
          chat_id: ownerId,
          text: `❌ Не удалось войти: ${escapeHtml(status.errorMessage || 'неверный пароль 2FA')}`,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: '🔁 Повторить вход', callback_data: 'login' }]],
          },
        });
      }
    } catch (err) {
      state.mode = 'idle';
      await callTelegramBotApi(botToken, 'sendMessage', {
        chat_id: ownerId,
        text: `❌ ${escapeHtml(err instanceof Error ? err.message : 'Ошибка пароля 2FA')}`,
        parse_mode: 'HTML',
      });
    }
    return;
  }

  if (state.mode === 'await_search') {
    state.mode = 'idle';
    const p = buildArchivePayload(ownerId, 'all', 0, text);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: p.text,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  if (state.mode === 'await_exclude_id') {
    state.mode = 'idle';
    const targetId = text.split(/\s+/)[0];
    if (!/^-?\d+$/.test(targetId)) {
      await callTelegramBotApi(botToken, 'sendMessage', {
        chat_id: ownerId,
        text: 'ID чата должен быть числом (например: <code>123456789</code>).',
        parse_mode: 'HTML',
      });
      return;
    }
    addExcludedChat(
      ownerId,
      targetId,
      `Чат ${targetId}`,
      targetId.startsWith('-') ? 'group' : 'private'
    );
    const p = buildChatsPayload(ownerId, 0);
    await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: ownerId,
      text: `🚫 Чат <code>${escapeHtml(targetId)}</code> добавлен в ваши исключения.\n\n${p.text}`,
      parse_mode: 'HTML',
      reply_markup: p.reply_markup,
    });
    return;
  }

  const menu = buildMainMenuPayload(ownerId);
  await callTelegramBotApi(botToken, 'sendMessage', {
    chat_id: ownerId,
    text: menu.text,
    parse_mode: 'HTML',
    reply_markup: menu.reply_markup,
  });
}

async function handleCallbackQuery(
  botToken: string,
  callbackId: string,
  ownerId: string,
  messageId: number,
  data: string
): Promise<void> {
  ensureUserAccount(ownerId);
  const answer = async (text?: string, showAlert = false) => {
    await callTelegramBotApi(botToken, 'answerCallbackQuery', {
      callback_query_id: callbackId,
      text,
      show_alert: showAlert,
    });
  };

  const state = getDialogState(ownerId);

  if (data === 'menu') {
    state.mode = 'idle';
    state.pendingCode = '';
    await answer();
    await sendOrEdit(botToken, ownerId, buildMainMenuPayload(ownerId), messageId);
    return;
  }

  if (data === 'cancel_input') {
    state.mode = 'idle';
    state.pendingCode = '';
    await userbotManager.disconnect(ownerId, false);
    await answer('Отменено');
    await sendOrEdit(botToken, ownerId, buildMainMenuPayload(ownerId), messageId);
    return;
  }

  if (data.startsWith('code_d:')) {
    if (state.mode !== 'await_code') {
      await answer('Сессия ввода кода уже завершена. Нажмите «Подключить свой аккаунт».', true);
      return;
    }
    const digit = data.split(':')[1] ?? '';
    if (/^\d$/.test(digit) && state.pendingCode.length < 8) {
      state.pendingCode += digit;
    }
    await answer();
    await sendOrEdit(botToken, ownerId, buildCodeKeypadPayload(state.pendingCode.length), messageId);
    return;
  }

  if (data === 'code_bksp') {
    if (state.mode !== 'await_code') {
      await answer('Сессия ввода кода не активна', true);
      return;
    }
    state.pendingCode = state.pendingCode.slice(0, -1);
    await answer();
    await sendOrEdit(botToken, ownerId, buildCodeKeypadPayload(state.pendingCode.length), messageId);
    return;
  }

  if (data === 'code_ok') {
    if (state.mode !== 'await_code') {
      await answer('Сессия ввода кода уже завершена', true);
      return;
    }
    if (state.pendingCode.length < 4) {
      await answer('Сначала наберите код цифрами (минимум 4 цифры)', true);
      return;
    }
    const finalCode = state.pendingCode;
    state.pendingCode = '';
    await answer('Проверяю код...');
    await sendOrEdit(
      botToken,
      ownerId,
      { text: '⏳ Проверяю код подтверждения...' },
      messageId
    );
    await processSubmittedCode(botToken, ownerId, finalCode, messageId);
    return;
  }

  if (data === 'connect_business') {
    state.mode = 'idle';
    state.pendingCode = '';
    await answer();
    await sendOrEdit(botToken, ownerId, buildBusinessConnectPayload(ownerId), messageId);
    return;
  }

  if (data === 'login') {
    await answer();
    await sendOrEdit(botToken, ownerId, buildBusinessConnectPayload(ownerId), messageId);
    return;
  }

  if (data === 'login_saved_phone') {
    const cfg = ensureUserAccount(ownerId);
    if (!cfg.phone) {
      await answer('Номер не найден');
      return;
    }
    await answer('Запрашиваю код...');
    await runPhoneAuthFromChat(botToken, ownerId, cfg.phone);
    return;
  }

  if (data === 'logout') {
    state.mode = 'idle';
    state.pendingCode = '';
    await userbotManager.disconnect(ownerId, true);
    await answer('Старая MTProto-сессия отключена');
    await sendOrEdit(botToken, ownerId, buildMainMenuPayload(ownerId), messageId);
    return;
  }

  if (data.startsWith('events:')) {
    const [, rawFilter, rawPage] = data.split(':');
    const filter = rawFilter === 'deleted' || rawFilter === 'edited' ? rawFilter : 'all';
    const page = Number(rawPage) || 0;
    await answer();
    await sendOrEdit(botToken, ownerId, buildEventsPayload(ownerId, filter, page), messageId);
    return;
  }

  if (data.startsWith('event_detail:')) {
    const [, rawId, backFilter, rawPage] = data.split(':');
    await answer();
    await sendOrEdit(
      botToken,
      ownerId,
      buildEventDetailPayload(ownerId, Number(rawId), backFilter || 'all', Number(rawPage) || 0),
      messageId
    );
    return;
  }

  if (data.startsWith('archive:')) {
    const [, rawFilter, rawPage] = data.split(':');
    const filter =
      rawFilter === 'private' || rawFilter === 'group' || rawFilter === 'deleted'
        ? rawFilter
        : 'all';
    const page = Number(rawPage) || 0;
    await answer();
    await sendOrEdit(botToken, ownerId, buildArchivePayload(ownerId, filter, page), messageId);
    return;
  }

  if (data === 'search_prompt') {
    state.mode = 'await_search';
    await answer();
    await sendOrEdit(
      botToken,
      ownerId,
      {
        text: '🔍 Отправьте текст, имя автора или ID для поиска по вашему архиву:',
        reply_markup: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'cancel_input' }]] },
      },
      messageId
    );
    return;
  }

  if (data.startsWith('chats:')) {
    const page = Number(data.split(':')[1]) || 0;
    await answer();
    await sendOrEdit(botToken, ownerId, buildChatsPayload(ownerId, page), messageId);
    return;
  }

  if (data.startsWith('chat_exc:')) {
    const [, targetId, rawPage] = data.split(':');
    const summary = listChatSummaries(ownerId).find((c) => c.chatId === targetId);
    addExcludedChat(
      ownerId,
      targetId,
      summary?.chatTitle || `Чат ${targetId}`,
      summary?.chatType || 'private'
    );
    await answer('Чат исключён');
    await sendOrEdit(
      botToken,
      ownerId,
      buildChatsPayload(ownerId, Number(rawPage) || 0),
      messageId
    );
    return;
  }

  if (data.startsWith('chat_inc:')) {
    const [, targetId, rawPage] = data.split(':');
    removeExcludedChat(ownerId, targetId);
    await answer('Чат возвращён');
    await sendOrEdit(
      botToken,
      ownerId,
      buildChatsPayload(ownerId, Number(rawPage) || 0),
      messageId
    );
    return;
  }

  if (data === 'exclude_prompt') {
    state.mode = 'await_exclude_id';
    await answer();
    await sendOrEdit(
      botToken,
      ownerId,
      {
        text: '🚫 Отправьте числовой <b>Chat ID</b>, который нужно добавить в исключения:',
        reply_markup: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'cancel_input' }]] },
      },
      messageId
    );
    return;
  }

  if (data === 'settings') {
    await answer();
    await sendOrEdit(botToken, ownerId, buildSettingsPayload(ownerId), messageId);
    return;
  }

  if (data === 'set_toggle_private') {
    const cfg = ensureUserAccount(ownerId);
    updateUserAccount(ownerId, { trackPrivate: !cfg.trackPrivate });
    await answer('Обновлено');
    await sendOrEdit(botToken, ownerId, buildSettingsPayload(ownerId), messageId);
    return;
  }

  if (data === 'set_toggle_groups') {
    const cfg = ensureUserAccount(ownerId);
    updateUserAccount(ownerId, { trackGroups: !cfg.trackGroups });
    await answer('Обновлено');
    await sendOrEdit(botToken, ownerId, buildSettingsPayload(ownerId), messageId);
    return;
  }

  if (data.startsWith('set_max_grp:')) {
    const val = Math.min(49, Math.max(2, Number(data.split(':')[1]) || 49));
    updateUserAccount(ownerId, { maxGroupMembers: val });
    await answer(`Лимит групп: до ${val} (<50)`);
    await sendOrEdit(botToken, ownerId, buildSettingsPayload(ownerId), messageId);
    return;
  }

  if (data.startsWith('set_ret:')) {
    const days = Math.min(30, Math.max(1, Number(data.split(':')[1]) || 14));
    updateUserAccount(ownerId, { retentionDays: days });
    await answer(`Хранение: ${days} дн.`);
    await sendOrEdit(botToken, ownerId, buildSettingsPayload(ownerId), messageId);
    return;
  }

  if (data === 'set_keys_prompt') {
    const globalCfg = getGlobalBotConfig();
    const isAdmin = !globalCfg.adminOwnerId || ownerId === globalCfg.adminOwnerId;
    if (!isAdmin && globalCfg.defaultApiId && globalCfg.defaultApiHash) {
      await answer('Ключи уже настроены, вводить не нужно');
      await startChatLoginPrompt(botToken, ownerId, messageId);
      return;
    }
    state.mode = 'await_keys';
    await answer();
    await sendOrEdit(
      botToken,
      ownerId,
      {
        text: '🔑 Отправьте <code>API_ID</code> и <code>API_HASH</code> через пробел:',
        reply_markup: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'cancel_input' }]] },
      },
      messageId
    );
    return;
  }

  if (data === 'test_menu') {
    await answer();
    await sendOrEdit(botToken, ownerId, buildTestMenuPayload(), messageId);
    return;
  }

  if (data.startsWith('sim:')) {
    const action = data.split(':')[1] as
      | 'seed_dialog'
      | 'edit_latest'
      | 'delete_latest'
      | 'seed_expired';
    const res = await runSandboxAction(ownerId, action);
    await answer(res.note.slice(0, 180));
    return;
  }

  if (data === 'purge_now') {
    const res = purgeExpiredRecordsForOwner(ownerId);
    const total = res.deletedMessages + res.deletedEvents;
    userbotManager.emit(ownerId, {
      type: 'retention_purge',
      deletedMessages: res.deletedMessages,
      deletedEvents: res.deletedEvents,
    });
    await answer(total > 0 ? `Удалено записей: ${total}` : 'Устаревших записей нет');
    await sendOrEdit(botToken, ownerId, buildMainMenuPayload(ownerId), messageId);
  }
}

let pollerStarted = false;

export function startBotCommandPoller(): void {
  if (pollerStarted) return;
  pollerStarted = true;

  void syncBotCommandsAndDefaultMenu();
  let offset = 0;

  const loop = async () => {
    while (true) {
      const globalCfg = getGlobalBotConfig();
      if (!globalCfg.botToken || !isValidBotToken(globalCfg.botToken)) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }

      try {
        const res = await callTelegramBotApi<TelegramUpdate[]>(
          globalCfg.botToken,
          'getUpdates',
          {
            offset,
            timeout: 20,
            allowed_updates: [
              'message',
              'callback_query',
              'business_connection',
              'business_message',
              'edited_business_message',
              'deleted_business_messages',
            ],
          },
          28000
        );

        if (res.ok && Array.isArray(res.result)) {
          for (const upd of res.result) {
            offset = Math.max(offset, upd.update_id + 1);

            if (upd.business_connection) {
              await handleBusinessConnection(globalCfg.botToken, upd.business_connection);
              continue;
            }

            if (upd.business_message) {
              await handleBusinessMessage(upd.business_message);
              continue;
            }

            if (upd.edited_business_message) {
              await handleEditedBusinessMessage(upd.edited_business_message);
              continue;
            }

            if (upd.deleted_business_messages) {
              await handleDeletedBusinessMessages(upd.deleted_business_messages);
              continue;
            }

            if (upd.callback_query) {
              const cb = upd.callback_query;
              const chatType = cb.message?.chat?.type;
              if (chatType && chatType !== 'private') {
                await callTelegramBotApi(globalCfg.botToken, 'answerCallbackQuery', {
                  callback_query_id: cb.id,
                  text: 'Управление доступно только в личном чате с ботом.',
                  show_alert: true,
                });
                continue;
              }
              const ownerId = String(cb.message?.chat.id ?? cb.from.id);
              const msgId = cb.message?.message_id;
              if (msgId && cb.data) {
                await handleCallbackQuery(globalCfg.botToken, cb.id, ownerId, msgId, cb.data);
              }
              continue;
            }

            if (upd.message && upd.message.text) {
              // Strict privacy guard: only respond in private 1-on-1 chats with the bot
              if (upd.message.chat.type && upd.message.chat.type !== 'private') {
                continue;
              }
              const ownerId = String(upd.message.chat.id);
              await handleTextMessage(
                globalCfg.botToken,
                ownerId,
                upd.message.message_id,
                upd.message.text
              );
            }
          }
        } else {
          await new Promise((r) => setTimeout(r, 3000));
        }
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  };

  void loop();
}
