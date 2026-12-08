import { getGlobalBotConfig, setGlobalConfigKey } from './db.ts';
import type { AuditEventRecord, MediaType } from './types.ts';

const TELEGRAM_BOT_API_BASE = 'https://api.telegram.org';
const BOT_TOKEN_REGEX = /^\d{5,16}:[A-Za-z0-9_-]{25,64}$/;
const CHAT_ID_REGEX = /^-?\d{5,20}$/;

export function isValidBotToken(token: string): boolean {
  return BOT_TOKEN_REGEX.test(token.trim());
}

export function isValidChatId(chatId: string): boolean {
  return CHAT_ID_REGEX.test(chatId.trim());
}

export function isValidMiniAppUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatUnixDate(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatMediaLabel(mediaType: MediaType, mediaName: string | null): string | null {
  if (mediaType === 'none') return null;
  const labels: Record<Exclude<MediaType, 'none'>, string> = {
    photo: 'Фото',
    voice: 'Голосовое сообщение',
    video_note: 'Видеосообщение',
    video: 'Видео',
    document: 'Документ',
    sticker: 'Стикер',
  };
  const label = labels[mediaType];
  return mediaName ? `${label} (${mediaName})` : label;
}

export function truncateText(text: string, maxLen = 1600): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

export type TelegramBotMethod =
  | 'getMe'
  | 'sendMessage'
  | 'editMessageText'
  | 'deleteMessage'
  | 'answerCallbackQuery'
  | 'setChatMenuButton'
  | 'setMyCommands'
  | 'getUpdates';

export async function callTelegramBotApi<T>(
  botToken: string,
  method: TelegramBotMethod,
  payload?: Record<string, unknown>,
  timeoutMs = 10000
): Promise<{ ok: boolean; result?: T; description?: string }> {
  const cleanToken = botToken.trim();
  if (!isValidBotToken(cleanToken)) {
    return { ok: false, description: 'Неверный формат токена бота' };
  }

  const endpoint = `${TELEGRAM_BOT_API_BASE}/bot${encodeURIComponent(cleanToken)}/${method}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });

  const data = (await response.json()) as {
    ok: boolean;
    result?: T;
    description?: string;
  };
  return data;
}

export async function verifyBotAndSendTest(
  botToken: string,
  chatId: string
): Promise<{ ok: boolean; botUsername?: string; error?: string }> {
  const cleanToken = botToken.trim();
  const cleanChatId = chatId.trim();

  if (!isValidBotToken(cleanToken)) {
    return { ok: false, error: 'Некорректный формат Bot Token (пример: 123456:ABC-DEF...)' };
  }
  if (!isValidChatId(cleanChatId)) {
    return { ok: false, error: 'Некорректный Chat ID (должно быть число, например 123456789)' };
  }

  try {
    const me = await callTelegramBotApi<{ username?: string; first_name?: string }>(
      cleanToken,
      'getMe'
    );
    if (!me.ok || !me.result) {
      return { ok: false, error: me.description || 'Не удалось проверить токен бота' };
    }

    const botUsername = me.result.username ? `@${me.result.username}` : me.result.first_name || 'sveoSAVE';
    setGlobalConfigKey('bot_username', botUsername);

    const testText = [
      '<b>sveoSAVE</b> — проверка связи успешна',
      '',
      'Бот подключён к вашему изолированному архиву SQLite (срок хранения: 14 дней).',
      'Отправьте /start, чтобы открыть панель управления прямо в чате.',
    ].join('\n');

    const sent = await callTelegramBotApi(cleanToken, 'sendMessage', {
      chat_id: cleanChatId,
      text: testText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });

    if (!sent.ok) {
      return {
        ok: false,
        botUsername,
        error: sent.description || 'Бот найден, но не удалось отправить сообщение. Откройте чат с ботом и нажмите /start.',
      };
    }

    return { ok: true, botUsername };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Сетевая ошибка при обращении к Telegram Bot API',
    };
  }
}

export async function sendWebLoginCode(
  botToken: string,
  targetChatId: string,
  code: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const text = [
      '<b>🔐 Код входа в веб-панель sveoSAVE</b>',
      '',
      `Одноразовый код: <code>${escapeHtml(code)}</code>`,
      '',
      'Код действителен 5 минут. Никому не пересылайте это сообщение.',
    ].join('\n');

    const sent = await callTelegramBotApi(botToken, 'sendMessage', {
      chat_id: targetChatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });

    if (!sent.ok) {
      return {
        ok: false,
        error:
          sent.description ||
          'Не удалось отправить код. Убедитесь, что вы открыли диалог с ботом и нажали /start.',
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Ошибка сети при отправке кода в Telegram',
    };
  }
}

export async function sendAuditNotification(
  event: AuditEventRecord
): Promise<{ notified: boolean; error: string | null }> {
  const globalCfg = getGlobalBotConfig();
  if (!globalCfg.botToken || !event.ownerId) {
    return {
      notified: false,
      error: 'Бот уведомлений не настроен',
    };
  }

  const chatKind = event.chatType === 'group' ? 'Группа' : 'Личный чат';
  const mediaLabel = formatMediaLabel(event.mediaType, event.mediaName);
  const lines: string[] = [];

  if (event.eventType === 'deleted') {
    lines.push('🗑 <b>[sveoSAVE] Сообщение удалено</b>');
  } else {
    lines.push('✏️ <b>[sveoSAVE] Сообщение изменено</b>');
  }

  lines.push(`<b>Чат:</b> ${escapeHtml(event.chatTitle)} (${chatKind})`);
  lines.push(`<b>Автор:</b> ${escapeHtml(event.authorName)}`);
  lines.push(`<b>Время:</b> <code>${formatUnixDate(event.occurredAt)}</code>`);
  lines.push(`<b>ID сообщения:</b> <code>#${event.tgMessageId}</code>`);
  if (mediaLabel) {
    lines.push(`<b>Вложение:</b> ${escapeHtml(mediaLabel)}`);
  }

  lines.push('');

  if (event.eventType === 'deleted') {
    const body = event.oldContent.trim()
      ? escapeHtml(truncateText(event.oldContent))
      : '<i>(текст отсутствует, только вложение)</i>';
    lines.push(`<b>Оригинал:</b>\n${body}`);
  } else {
    const oldBody = event.oldContent.trim()
      ? escapeHtml(truncateText(event.oldContent, 900))
      : '<i>(пусто)</i>';
    const newBody = (event.newContent ?? '').trim()
      ? escapeHtml(truncateText(event.newContent ?? '', 900))
      : '<i>(пусто)</i>';
    lines.push(`<b>Было:</b>\n${oldBody}`);
    lines.push('');
    lines.push(`<b>Стало:</b>\n${newBody}`);
  }

  try {
    const inlineRow: Array<Record<string, unknown>> = [
      { text: '📋 Лента событий', callback_data: 'events:all:0' },
      { text: '🏠 Меню', callback_data: 'menu' },
    ];

    const res = await callTelegramBotApi(globalCfg.botToken, 'sendMessage', {
      chat_id: event.ownerId,
      text: lines.join('\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [inlineRow] },
    });

    if (!res.ok) {
      return {
        notified: false,
        error: res.description || 'Telegram Bot API отклонил отправку',
      };
    }
    return { notified: true, error: null };
  } catch (err) {
    return {
      notified: false,
      error: err instanceof Error ? err.message : 'Ошибка сети при отправке уведомления',
    };
  }
}

export async function configureMiniAppInBot(
  ownerId: string,
  miniAppUrl: string,
  enabled: boolean
): Promise<{ ok: boolean; error?: string }> {
  const globalCfg = getGlobalBotConfig();
  if (!globalCfg.botToken || !ownerId) {
    return { ok: false, error: 'Сначала настройте Bot Token' };
  }

  const cleanUrl = miniAppUrl.trim();
  if (enabled && !isValidMiniAppUrl(cleanUrl)) {
    return { ok: false, error: 'Для Mini App требуется публичный HTTPS-адрес (https://...)' };
  }

  try {
    const menuPayload = enabled
      ? {
          chat_id: Number(ownerId),
          menu_button: {
            type: 'web_app',
            text: 'sveoSAVE',
            web_app: { url: cleanUrl },
          },
        }
      : {
          chat_id: Number(ownerId),
          menu_button: { type: 'default' },
        };

    const menuRes = await callTelegramBotApi(globalCfg.botToken, 'setChatMenuButton', menuPayload);
    if (!menuRes.ok) {
      return {
        ok: false,
        error: menuRes.description || 'Не удалось обновить кнопку меню',
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Ошибка при настройке меню бота',
    };
  }
}
