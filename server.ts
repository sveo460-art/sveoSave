import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startBotCommandPoller } from './server/botCommands.ts';
import {
  configureMiniAppInBot,
  isValidBotToken,
  isValidChatId,
  isValidMiniAppUrl,
  sendAuditNotification,
  sendWebLoginCode,
  verifyBotAndSendTest,
} from './server/botNotifier.ts';
import {
  addExcludedChat,
  createAuditEvent,
  ensureUserAccount,
  findMessage,
  getGlobalBotConfig,
  getMaskedConfig,
  getRetentionStats,
  listAuditEvents,
  listChatSummaries,
  listExcludedChats,
  listMessages,
  markMessageDeleted,
  markMessageEdited,
  purgeAllOwnersExpiredRecords,
  purgeExpiredRecordsForOwner,
  removeExcludedChat,
  saveMessage,
  setGlobalConfigKey,
  updateAuditBotStatus,
  updateUserAccount,
} from './server/db.ts';
import type { AuditEventType, ChatType, MediaType, MessageDirection } from './server/types.ts';
import { userbotManager } from './server/userbotManager.ts';

const PORT = 3000;
const app = express();

app.use(express.json({ limit: '256kb' }));

interface OtpEntry {
  code: string;
  expiresAt: number;
  attempts: number;
  requestedAt: number;
}

interface WebSessionEntry {
  ownerId: string;
  expiresAt: number;
}

interface SseTicketEntry {
  ownerId: string;
  expiresAt: number;
}

const otpStore = new Map<string, OtpEntry>();
const webSessionStore = new Map<string, WebSessionEntry>();
const sseTicketStore = new Map<string, SseTicketEntry>();

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_COOLDOWN_MS = 15 * 1000;
const WEB_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SSE_TICKET_TTL_MS = 60 * 1000;

function isBotAdmin(ownerId: string): boolean {
  const globalCfg = getGlobalBotConfig();
  if (!globalCfg.botToken || !globalCfg.adminOwnerId) return true;
  return ownerId === globalCfg.adminOwnerId;
}

function buildMaskedConfigForClient(ownerId: string) {
  return {
    ...getMaskedConfig(ownerId),
    isAdmin: isBotAdmin(ownerId),
  };
}

function extractBearerToken(req: express.Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || typeof auth !== 'string') return null;
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token || null;
}

function requireAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Требуется авторизация через Telegram' });
    return;
  }
  const session = webSessionStore.get(token);
  if (!session || session.expiresAt < Date.now()) {
    if (session) webSessionStore.delete(token);
    res.status(401).json({ error: 'Сессия веб-панели истекла. Войдите снова.' });
    return;
  }
  res.locals.ownerId = session.ownerId;
  next();
}

function getOwnerId(res: express.Response): string {
  return String(res.locals.ownerId);
}

// Run 14-day retention purge across all accounts on boot and every hour
purgeAllOwnersExpiredRecords();
setInterval(() => {
  const results = purgeAllOwnersExpiredRecords();
  for (const r of results) {
    userbotManager.emit(r.ownerId, {
      type: 'retention_purge',
      deletedMessages: r.deletedMessages,
      deletedEvents: r.deletedEvents,
    });
  }
}, 60 * 60 * 1000);

// Auto-reconnect all saved userbot sessions per owner
void userbotManager.reconnectAllSavedSessions();
startBotCommandPoller();

// Public info for Login Gate
app.get('/api/auth/public-info', (_req, res) => {
  const globalCfg = getGlobalBotConfig();
  res.json({
    botUsername: globalCfg.botUsername,
    hasBotToken: Boolean(globalCfg.botToken),
  });
});

// Request 6-digit OTP via Telegram Bot strictly to the entered Chat ID
app.post('/api/auth/request-code', async (req, res) => {
  const { chatId } = req.body as { chatId?: string };
  const cleanId = typeof chatId === 'string' ? chatId.trim() : '';

  if (!isValidChatId(cleanId) || cleanId.startsWith('-')) {
    res.status(400).json({
      error: 'Укажите ваш личный числовой Telegram Chat ID (положительное число, например 123456789)',
    });
    return;
  }

  const globalCfg = getGlobalBotConfig();
  if (!globalCfg.botToken) {
    res.status(400).json({ error: 'Бот авторизации ещё не настроен на сервере' });
    return;
  }

  const existingOtp = otpStore.get(cleanId);
  if (existingOtp && Date.now() - existingOtp.requestedAt < OTP_COOLDOWN_MS) {
    res.status(429).json({ error: 'Подождите 15 секунд перед повторным запросом кода' });
    return;
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const sent = await sendWebLoginCode(globalCfg.botToken, cleanId, code);
  if (!sent.ok) {
    res.status(400).json({ error: sent.error });
    return;
  }

  otpStore.set(cleanId, {
    code,
    expiresAt: Date.now() + OTP_TTL_MS,
    attempts: 0,
    requestedAt: Date.now(),
  });

  res.json({ ok: true, botUsername: globalCfg.botUsername });
});

// Verify 6-digit OTP and issue in-memory Bearer token scoped to that Chat ID
app.post('/api/auth/verify-code', (req, res) => {
  const { chatId, code } = req.body as { chatId?: string; code?: string };
  const cleanId = typeof chatId === 'string' ? chatId.trim() : '';
  const cleanCode = typeof code === 'string' ? code.replace(/\D/g, '') : '';

  if (!isValidChatId(cleanId) || cleanId.startsWith('-')) {
    res.status(400).json({ error: 'Некорректный Chat ID' });
    return;
  }
  if (cleanCode.length !== 6) {
    res.status(400).json({ error: 'Введите 6-значный код подтверждения' });
    return;
  }

  const entry = otpStore.get(cleanId);
  if (!entry || entry.expiresAt < Date.now()) {
    if (entry) otpStore.delete(cleanId);
    res.status(400).json({ error: 'Код истёк или не запрашивался. Запросите новый код.' });
    return;
  }

  entry.attempts += 1;
  if (entry.attempts > 5) {
    otpStore.delete(cleanId);
    res.status(429).json({ error: 'Слишком много неверных попыток. Запросите новый код.' });
    return;
  }

  const a = Buffer.from(entry.code);
  const b = Buffer.from(cleanCode);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(400).json({ error: 'Неверный код подтверждения' });
    return;
  }

  otpStore.delete(cleanId);
  ensureUserAccount(cleanId);

  const token = crypto.randomBytes(32).toString('hex');
  webSessionStore.set(token, {
    ownerId: cleanId,
    expiresAt: Date.now() + WEB_SESSION_TTL_MS,
  });

  res.json({ ok: true, token, ownerId: cleanId });
});

app.post('/api/auth/logout', (req, res) => {
  const token = extractBearerToken(req);
  if (token) {
    webSessionStore.delete(token);
  }
  res.json({ ok: true });
});

// Single-use short-lived SSE ticket so Bearer tokens never appear in URLs
app.post('/api/auth/sse-ticket', requireAuth, (_req, res) => {
  const ownerId = getOwnerId(res);
  const ticket = crypto.randomBytes(24).toString('hex');
  sseTicketStore.set(ticket, {
    ownerId,
    expiresAt: Date.now() + SSE_TICKET_TTL_MS,
  });
  res.json({ ticket });
});

// Health & System Status (scoped to authenticated ownerId)
app.get('/api/status', requireAuth, (_req, res) => {
  const ownerId = getOwnerId(res);
  res.json({
    config: buildMaskedConfigForClient(ownerId),
    userbot: userbotManager.getStatus(ownerId),
    stats: getRetentionStats(ownerId),
  });
});

// Server-Sent Events stream scoped strictly by authenticated SSE ticket
app.get('/api/events', (req, res) => {
  const ticket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
  const entry = ticket ? sseTicketStore.get(ticket) : undefined;
  if (ticket) sseTicketStore.delete(ticket);

  if (!entry || entry.expiresAt < Date.now()) {
    res.status(401).json({ error: 'Недействительный или просроченный SSE-токен' });
    return;
  }

  const ownerId = entry.ownerId;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (data: unknown) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  send({ type: 'status', status: userbotManager.getStatus(ownerId) });

  const unsubscribe = userbotManager.subscribe(ownerId, (payload) => {
    send(payload);
  });

  const keepAlive = setInterval(() => {
    res.write(': keep-alive\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// Audit Events (Edited & Deleted)
app.get('/api/audit-events', requireAuth, (req, res) => {
  const ownerId = getOwnerId(res);
  const eventType = String(req.query.type || 'all');
  const chatType = String(req.query.chatType || 'all');
  const query = typeof req.query.q === 'string' ? req.query.q : '';

  const validEventType: 'all' | AuditEventType =
    eventType === 'edited' || eventType === 'deleted' ? eventType : 'all';
  const validChatType: 'all' | ChatType =
    chatType === 'private' || chatType === 'group' ? chatType : 'all';

  const events = listAuditEvents(ownerId, {
    eventType: validEventType,
    chatType: validChatType,
    query,
    limit: 150,
  });

  res.json({ events });
});

// 14-day Archive Messages
app.get('/api/messages', requireAuth, (req, res) => {
  const ownerId = getOwnerId(res);
  const chatType = String(req.query.chatType || 'all');
  const mediaType = String(req.query.mediaType || 'all');
  const deletedOnly = req.query.deletedOnly === '1';
  const chatId = typeof req.query.chatId === 'string' ? req.query.chatId : '';
  const query = typeof req.query.q === 'string' ? req.query.q : '';

  const validChatType: 'all' | ChatType =
    chatType === 'private' || chatType === 'group' ? chatType : 'all';
  const validMediaTypes = new Set<MediaType>([
    'none',
    'photo',
    'voice',
    'video_note',
    'video',
    'document',
    'sticker',
  ]);
  const validMediaType: 'all' | MediaType = validMediaTypes.has(mediaType as MediaType)
    ? (mediaType as MediaType)
    : 'all';

  const messages = listMessages(ownerId, {
    chatType: validChatType,
    mediaType: validMediaType,
    deletedOnly,
    chatId,
    query,
    limit: 200,
  });

  res.json({ messages });
});

// Chats & Exclusions
app.get('/api/chats', requireAuth, (_req, res) => {
  const ownerId = getOwnerId(res);
  res.json({
    chats: listChatSummaries(ownerId),
    excluded: listExcludedChats(ownerId),
  });
});

app.post('/api/chats/exclude', requireAuth, (req, res) => {
  const ownerId = getOwnerId(res);
  const { chatId, chatTitle, chatType } = req.body as {
    chatId?: string;
    chatTitle?: string;
    chatType?: ChatType;
  };
  if (!chatId || typeof chatId !== 'string' || !chatId.trim()) {
    res.status(400).json({ error: 'Не указан ID чата' });
    return;
  }
  const cleanType: ChatType = chatType === 'group' ? 'group' : 'private';
  const cleanTitle =
    (chatTitle && typeof chatTitle === 'string' ? chatTitle.trim() : '') ||
    `Чат ${chatId.trim()}`;
  addExcludedChat(ownerId, chatId.trim(), cleanTitle, cleanType);
  res.json({ ok: true, excluded: listExcludedChats(ownerId) });
});

app.delete('/api/chats/exclude/:chatId', requireAuth, (req, res) => {
  const ownerId = getOwnerId(res);
  const chatId = req.params.chatId;
  if (!chatId) {
    res.status(400).json({ error: 'Не указан ID чата' });
    return;
  }
  removeExcludedChat(ownerId, chatId);
  res.json({ ok: true, excluded: listExcludedChats(ownerId) });
});

// Bot Configuration (Global token editable only by admin; delivery test allowed for any user's own chat)
app.post('/api/config/bot', requireAuth, (req, res) => {
  const ownerId = getOwnerId(res);
  if (!isBotAdmin(ownerId)) {
    res.status(403).json({ error: 'Изменять глобальный токен бота может только администратор' });
    return;
  }

  const { botToken, notifyChatId } = req.body as {
    botToken?: string;
    notifyChatId?: string;
  };

  if (typeof botToken === 'string' && botToken.trim() !== '') {
    if (!isValidBotToken(botToken)) {
      res.status(400).json({ error: 'Неверный формат Bot Token (пример: 123456789:ABCdef...)' });
      return;
    }
    setGlobalConfigKey('bot_token', botToken.trim());
  }

  if (typeof notifyChatId === 'string' && notifyChatId.trim() !== '') {
    if (!isValidChatId(notifyChatId)) {
      res.status(400).json({ error: 'Неверный формат Chat ID (пример: 123456789)' });
      return;
    }
    setGlobalConfigKey('notify_chat_id', notifyChatId.trim());
  }

  res.json({ ok: true, config: buildMaskedConfigForClient(ownerId) });
});

app.post('/api/config/bot/test', requireAuth, async (req, res) => {
  const ownerId = getOwnerId(res);
  const globalCfg = getGlobalBotConfig();
  const { botToken, notifyChatId } = req.body as {
    botToken?: string;
    notifyChatId?: string;
  };

  const suppliedNewToken = typeof botToken === 'string' && botToken.trim() !== '';
  if (suppliedNewToken && !isBotAdmin(ownerId)) {
    res.status(403).json({ error: 'Изменять токен бота может только администратор' });
    return;
  }

  const tokenToUse = suppliedNewToken ? botToken!.trim() : globalCfg.botToken;
  const chatIdToUse =
    isBotAdmin(ownerId) && typeof notifyChatId === 'string' && notifyChatId.trim()
      ? notifyChatId.trim()
      : ownerId;

  if (!tokenToUse) {
    res.status(400).json({ error: 'Бот уведомлений не настроен' });
    return;
  }

  if (suppliedNewToken && isBotAdmin(ownerId)) {
    setGlobalConfigKey('bot_token', tokenToUse);
    if (!globalCfg.adminOwnerId) {
      setGlobalConfigKey('notify_chat_id', ownerId);
    }
  }

  const result = await verifyBotAndSendTest(tokenToUse, chatIdToUse);
  if (!result.ok) {
    res.status(400).json({ error: result.error, botUsername: result.botUsername });
    return;
  }

  res.json({
    ok: true,
    botUsername: result.botUsername,
    config: buildMaskedConfigForClient(ownerId),
  });
});

app.post('/api/config/mini-app', requireAuth, async (req, res) => {
  const ownerId = getOwnerId(res);
  if (!isBotAdmin(ownerId)) {
    res.status(403).json({ error: 'Настройки Mini App доступны только администратору' });
    return;
  }

  const { miniAppUrl, enabled } = req.body as {
    miniAppUrl?: string;
    enabled?: boolean;
  };

  const wantEnabled = enabled !== false;
  const cleanUrl = typeof miniAppUrl === 'string' ? miniAppUrl.trim() : '';

  if (wantEnabled && !isValidMiniAppUrl(cleanUrl)) {
    res.status(400).json({ error: 'Укажите корректный публичный HTTPS-адрес приложения (https://...)' });
    return;
  }

  if (cleanUrl) {
    setGlobalConfigKey('mini_app_url', cleanUrl);
  }
  setGlobalConfigKey('mini_app_enabled', wantEnabled ? '1' : '0');

  const botResult = await configureMiniAppInBot(ownerId, cleanUrl, wantEnabled);
  if (!botResult.ok) {
    res.status(400).json({ error: botResult.error, config: buildMaskedConfigForClient(ownerId) });
    return;
  }

  res.json({ ok: true, config: buildMaskedConfigForClient(ownerId) });
});

// Scope & Retention Filters (per-user)
app.post('/api/config/filters', requireAuth, (req, res) => {
  const ownerId = getOwnerId(res);
  const { retentionDays, trackPrivate, trackGroups, maxGroupMembers } = req.body as {
    retentionDays?: number;
    trackPrivate?: boolean;
    trackGroups?: boolean;
    maxGroupMembers?: number;
  };

  updateUserAccount(ownerId, {
    ...(typeof retentionDays === 'number' && Number.isFinite(retentionDays)
      ? { retentionDays }
      : {}),
    ...(typeof trackPrivate === 'boolean' ? { trackPrivate } : {}),
    ...(typeof trackGroups === 'boolean' ? { trackGroups } : {}),
    ...(typeof maxGroupMembers === 'number' && Number.isFinite(maxGroupMembers)
      ? { maxGroupMembers }
      : {}),
  });

  res.json({
    ok: true,
    config: buildMaskedConfigForClient(ownerId),
    stats: getRetentionStats(ownerId),
  });
});

// Userbot Interactive MTProto Auth (strictly isolated per ownerId)
app.post('/api/userbot/auth/start', requireAuth, async (req, res) => {
  const ownerId = getOwnerId(res);
  const { apiId, apiHash, phone } = req.body as {
    apiId?: number | string;
    apiHash?: string;
    phone?: string;
  };

  const acc = ensureUserAccount(ownerId);

  const hasExplicitApiId = apiId !== undefined && String(apiId).trim() !== '';
  const hasExplicitApiHash = typeof apiHash === 'string' && apiHash.trim() !== '';

  const parsedApiId = hasExplicitApiId ? Number(apiId) : acc.apiId ?? NaN;
  const effectiveApiHash = hasExplicitApiHash ? apiHash!.trim() : acc.apiHash ?? '';

  if (!Number.isInteger(parsedApiId) || parsedApiId <= 0) {
    res.status(400).json({ error: 'API ID должен быть положительным числом' });
    return;
  }
  if (!effectiveApiHash || effectiveApiHash.length < 16) {
    res.status(400).json({ error: 'Укажите корректный API Hash (32 символа из my.telegram.org)' });
    return;
  }
  if (
    !phone ||
    typeof phone !== 'string' ||
    !/^\+?\d{7,15}$/.test(phone.trim().replace(/[\s-]/g, ''))
  ) {
    res.status(400).json({ error: 'Укажите номер телефона в международном формате (+7...)' });
    return;
  }

  const cleanPhone = phone.trim().replace(/[\s-]/g, '');
  const status = await userbotManager.startAuth(ownerId, {
    ...(hasExplicitApiId ? { apiId: parsedApiId } : {}),
    ...(hasExplicitApiHash ? { apiHash: effectiveApiHash } : {}),
    phone: cleanPhone.startsWith('+') ? cleanPhone : `+${cleanPhone}`,
  });

  res.json({ status, config: buildMaskedConfigForClient(ownerId) });
});

app.post('/api/userbot/auth/code', requireAuth, async (req, res) => {
  const ownerId = getOwnerId(res);
  const { code } = req.body as { code?: string };
  if (!code || typeof code !== 'string' || !code.trim()) {
    res.status(400).json({ error: 'Введите код подтверждения из Telegram' });
    return;
  }
  try {
    const status = await userbotManager.submitCode(ownerId, code.trim());
    res.json({ status, config: buildMaskedConfigForClient(ownerId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Ошибка проверки кода' });
  }
});

app.post('/api/userbot/auth/password', requireAuth, async (req, res) => {
  const ownerId = getOwnerId(res);
  const { password } = req.body as { password?: string };
  if (!password || typeof password !== 'string') {
    res.status(400).json({ error: 'Введите облачный пароль 2FA' });
    return;
  }
  try {
    const status = await userbotManager.submitPassword(ownerId, password);
    res.json({ status, config: buildMaskedConfigForClient(ownerId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Неверный пароль 2FA' });
  }
});

app.post('/api/userbot/disconnect', requireAuth, async (_req, res) => {
  const ownerId = getOwnerId(res);
  const status = await userbotManager.disconnect(ownerId, true);
  res.json({ status, config: buildMaskedConfigForClient(ownerId) });
});

// Manual 14-day Retention Purge (scoped to ownerId)
app.post('/api/retention/purge', requireAuth, (_req, res) => {
  const ownerId = getOwnerId(res);
  const result = purgeExpiredRecordsForOwner(ownerId);
  userbotManager.emit(ownerId, {
    type: 'retention_purge',
    deletedMessages: result.deletedMessages,
    deletedEvents: result.deletedEvents,
  });
  res.json({ ok: true, ...result, stats: getRetentionStats(ownerId) });
});

// Sandbox Event Simulator (scoped strictly to ownerId)
app.post('/api/sandbox/simulate', requireAuth, async (req, res) => {
  const ownerId = getOwnerId(res);
  const { action } = req.body as {
    action?: 'seed_dialog' | 'edit_latest' | 'delete_latest' | 'seed_expired';
  };

  const now = Math.floor(Date.now() / 1000);

  if (action === 'seed_expired') {
    const oldTs = now - 16 * 86400;
    const tgId = Math.floor(80000 + Math.random() * 19000);
    const saved = saveMessage({
      ownerId,
      tgMessageId: tgId,
      chatId: 'sandbox_old_1',
      chatTitle: 'Архивный чат (16 дней назад)',
      chatType: 'private',
      senderId: 'sandbox_u_old',
      senderName: 'Дмитрий Орлов',
      direction: 'incoming',
      content: 'Старое сообщение старше 14 дней для проверки автоочистки SQLite.',
      mediaType: 'none',
      mediaName: null,
      createdAt: oldTs,
    });
    userbotManager.emit(ownerId, { type: 'new_message', message: saved });
    res.json({ ok: true, message: saved, stats: getRetentionStats(ownerId) });
    return;
  }

  if (action === 'edit_latest') {
    const recent = listMessages(ownerId, { limit: 30 }).find((m) => !m.isDeleted);
    if (!recent) {
      res.status(400).json({
        error: 'В архиве нет активных сообщений для редактирования. Сначала создайте тестовое сообщение.',
      });
      return;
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
    res.json({ ok: true, event: auditEvent, stats: getRetentionStats(ownerId) });
    return;
  }

  if (action === 'delete_latest') {
    const recent = listMessages(ownerId, { limit: 30 }).find((m) => !m.isDeleted);
    if (!recent) {
      res.status(400).json({
        error: 'В архиве нет активных сообщений для удаления. Сначала создайте тестовое сообщение.',
      });
      return;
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
    res.json({ ok: true, event: auditEvent, stats: getRetentionStats(ownerId) });
    return;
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
    {
      chatId: 'sandbox_maxim_v',
      chatTitle: 'Максим Волков',
      chatType: 'private',
      senderId: 'u_maxim',
      senderName: 'Максим Волков',
      direction: 'incoming',
      content: 'Скинул фото договора с подписью, проверь пожалуйста вторую страницу.',
      mediaType: 'photo',
      mediaName: null,
    },
    {
      chatId: 'sandbox_elena_m',
      chatTitle: 'Елена Морозова',
      chatType: 'private',
      senderId: 'u_elena',
      senderName: 'Елена Морозова',
      direction: 'incoming',
      content: 'Голосовое сообщение (0:42) — обсудили условия доставки и возврата.',
      mediaType: 'voice',
      mediaName: 'audio_2026-12-08.ogg',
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
  res.json({ ok: true, message: saved, stats: getRetentionStats(ownerId) });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[sveoSAVE] Server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
