import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ArchivedMessage,
  AuditEventRecord,
  AuditEventType,
  ChatSummary,
  ChatType,
  ExcludedChat,
  MaskedConfig,
  MediaType,
  MessageDirection,
  RetentionStats,
} from './types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'sveosave.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Global app-level config (Bot Token, shared default API ID/Hash)
db.exec(`
  CREATE TABLE IF NOT EXISTS bot_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_accounts (
    owner_id TEXT PRIMARY KEY,
    api_id INTEGER,
    api_hash TEXT,
    phone TEXT,
    string_session TEXT,
    account_label TEXT,
    retention_days INTEGER NOT NULL DEFAULT 14,
    track_private INTEGER NOT NULL DEFAULT 1,
    track_groups INTEGER NOT NULL DEFAULT 1,
    max_group_members INTEGER NOT NULL DEFAULT 49,
    last_purge_at INTEGER,
    last_purged_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS business_connections (
    connection_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    user_label TEXT,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_biz_owner ON business_connections (owner_id);
`);

function ensureMultiTenantSchema(): void {
  const msgCols = db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>;

  if (msgCols.length === 0) {
    db.exec(`
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        tg_message_id INTEGER NOT NULL,
        chat_id TEXT NOT NULL,
        chat_title TEXT NOT NULL,
        chat_type TEXT NOT NULL CHECK (chat_type IN ('private', 'group')),
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
        content TEXT NOT NULL DEFAULT '',
        media_type TEXT NOT NULL DEFAULT 'none',
        media_name TEXT,
        created_at INTEGER NOT NULL,
        edited_at INTEGER,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        UNIQUE (owner_id, tg_message_id, chat_id)
      );

      CREATE INDEX idx_messages_owner_tg ON messages (owner_id, tg_message_id);
      CREATE INDEX idx_messages_owner_created ON messages (owner_id, created_at);
      CREATE INDEX idx_messages_owner_chat ON messages (owner_id, chat_id);

      CREATE TABLE audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('edited', 'deleted')),
        tg_message_id INTEGER NOT NULL,
        chat_id TEXT NOT NULL,
        chat_title TEXT NOT NULL,
        chat_type TEXT NOT NULL CHECK (chat_type IN ('private', 'group')),
        author_name TEXT NOT NULL,
        old_content TEXT NOT NULL DEFAULT '',
        new_content TEXT,
        media_type TEXT NOT NULL DEFAULT 'none',
        media_name TEXT,
        bot_notified INTEGER NOT NULL DEFAULT 0,
        bot_error TEXT,
        occurred_at INTEGER NOT NULL
      );

      CREATE INDEX idx_audit_owner_occurred ON audit_events (owner_id, occurred_at DESC);

      CREATE TABLE excluded_chats (
        owner_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        chat_title TEXT NOT NULL,
        chat_type TEXT NOT NULL CHECK (chat_type IN ('private', 'group')),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, chat_id)
      );
    `);
    return;
  }

  const hasOwnerCol = msgCols.some((c) => c.name === 'owner_id');
  if (hasOwnerCol) {
    return;
  }

  // Migrate existing single-tenant tables to strict per-user owner_id tables
  const cfgRows = db.prepare('SELECT key, value FROM bot_config').all() as Array<{
    key: string;
    value: string;
  }>;
  const cfgMap = new Map(cfgRows.map((r) => [r.key, r.value]));
  const legacyOwnerId = cfgMap.get('notify_chat_id') || 'legacy_owner';

  const migrateTx = db.transaction(() => {
    const now = Math.floor(Date.now() / 1000);
    if (cfgMap.get('notify_chat_id') || cfgMap.get('string_session')) {
      db.prepare(`
        INSERT OR IGNORE INTO user_accounts (
          owner_id, api_id, api_hash, phone, string_session,
          retention_days, track_private, track_groups, max_group_members,
          last_purge_at, last_purged_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        legacyOwnerId,
        cfgMap.get('api_id') ? Number(cfgMap.get('api_id')) : null,
        cfgMap.get('api_hash') || null,
        cfgMap.get('phone') || null,
        cfgMap.get('string_session') || null,
        Math.min(30, Math.max(1, Number(cfgMap.get('retention_days') || 14))),
        cfgMap.get('track_private') !== '0' ? 1 : 0,
        cfgMap.get('track_groups') !== '0' ? 1 : 0,
        Math.min(500, Math.max(2, Number(cfgMap.get('max_group_members') || 100))),
        cfgMap.get('last_purge_at') ? Number(cfgMap.get('last_purge_at')) : null,
        cfgMap.get('last_purged_count') ? Number(cfgMap.get('last_purged_count')) : 0,
        now
      );
    }

    db.exec(`
      CREATE TABLE messages_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        tg_message_id INTEGER NOT NULL,
        chat_id TEXT NOT NULL,
        chat_title TEXT NOT NULL,
        chat_type TEXT NOT NULL CHECK (chat_type IN ('private', 'group')),
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
        content TEXT NOT NULL DEFAULT '',
        media_type TEXT NOT NULL DEFAULT 'none',
        media_name TEXT,
        created_at INTEGER NOT NULL,
        edited_at INTEGER,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        UNIQUE (owner_id, tg_message_id, chat_id)
      );
    `);

    db.prepare(`
      INSERT INTO messages_v2 (
        id, owner_id, tg_message_id, chat_id, chat_title, chat_type,
        sender_id, sender_name, direction, content, media_type, media_name,
        created_at, edited_at, is_deleted
      )
      SELECT
        id, ?, tg_message_id, chat_id, chat_title, chat_type,
        sender_id, sender_name, direction, content, media_type, media_name,
        created_at, edited_at, is_deleted
      FROM messages
    `).run(legacyOwnerId);

    db.exec(`
      DROP TABLE messages;
      ALTER TABLE messages_v2 RENAME TO messages;
      CREATE INDEX idx_messages_owner_tg ON messages (owner_id, tg_message_id);
      CREATE INDEX idx_messages_owner_created ON messages (owner_id, created_at);
      CREATE INDEX idx_messages_owner_chat ON messages (owner_id, chat_id);
    `);

    db.exec(`
      CREATE TABLE audit_events_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('edited', 'deleted')),
        tg_message_id INTEGER NOT NULL,
        chat_id TEXT NOT NULL,
        chat_title TEXT NOT NULL,
        chat_type TEXT NOT NULL CHECK (chat_type IN ('private', 'group')),
        author_name TEXT NOT NULL,
        old_content TEXT NOT NULL DEFAULT '',
        new_content TEXT,
        media_type TEXT NOT NULL DEFAULT 'none',
        media_name TEXT,
        bot_notified INTEGER NOT NULL DEFAULT 0,
        bot_error TEXT,
        occurred_at INTEGER NOT NULL
      );
    `);

    db.prepare(`
      INSERT INTO audit_events_v2 (
        id, owner_id, event_type, tg_message_id, chat_id, chat_title, chat_type,
        author_name, old_content, new_content, media_type, media_name,
        bot_notified, bot_error, occurred_at
      )
      SELECT
        id, ?, event_type, tg_message_id, chat_id, chat_title, chat_type,
        author_name, old_content, new_content, media_type, media_name,
        bot_notified, bot_error, occurred_at
      FROM audit_events
    `).run(legacyOwnerId);

    db.exec(`
      DROP TABLE audit_events;
      ALTER TABLE audit_events_v2 RENAME TO audit_events;
      CREATE INDEX idx_audit_owner_occurred ON audit_events (owner_id, occurred_at DESC);
    `);

    db.exec(`
      CREATE TABLE excluded_chats_v2 (
        owner_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        chat_title TEXT NOT NULL,
        chat_type TEXT NOT NULL CHECK (chat_type IN ('private', 'group')),
        added_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, chat_id)
      );
    `);

    db.prepare(`
      INSERT INTO excluded_chats_v2 (owner_id, chat_id, chat_title, chat_type, added_at)
      SELECT ?, chat_id, chat_title, chat_type, added_at FROM excluded_chats
    `).run(legacyOwnerId);

    db.exec(`
      DROP TABLE excluded_chats;
      ALTER TABLE excluded_chats_v2 RENAME TO excluded_chats;
    `);
  });

  migrateTx();
}

ensureMultiTenantSchema();
db.prepare('UPDATE user_accounts SET max_group_members = 49 WHERE max_group_members >= 50').run();

export interface GlobalBotConfig {
  defaultApiId: number | null;
  defaultApiHash: string | null;
  botToken: string | null;
  botUsername: string | null;
  adminOwnerId: string | null;
  miniAppUrl: string | null;
  miniAppEnabled: boolean;
}

export interface UserAccountConfig {
  ownerId: string;
  apiId: number | null;
  apiHash: string | null;
  phone: string | null;
  stringSession: string | null;
  accountLabel: string | null;
  retentionDays: number;
  trackPrivate: boolean;
  trackGroups: boolean;
  maxGroupMembers: number;
  lastPurgeAt: number | null;
  lastPurgedCount: number;
}

const stmtGetGlobalConfig = db.prepare('SELECT key, value FROM bot_config');
const stmtUpsertGlobalConfig = db.prepare(`
  INSERT INTO bot_config (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);
const stmtDeleteGlobalConfig = db.prepare('DELETE FROM bot_config WHERE key = ?');

export function getGlobalBotConfig(): GlobalBotConfig {
  const rows = stmtGetGlobalConfig.all() as Array<{ key: string; value: string }>;
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }

  const envApiId = process.env.TG_API_ID ? Number(process.env.TG_API_ID) : null;
  const dbApiId = map.get('api_id') ? Number(map.get('api_id')) : null;
  const defaultApiId =
    dbApiId && Number.isFinite(dbApiId)
      ? dbApiId
      : envApiId && Number.isFinite(envApiId)
      ? envApiId
      : null;

  const defaultApiHash = map.get('api_hash') || process.env.TG_API_HASH || null;
  const botToken = map.get('bot_token') || process.env.TG_BOT_TOKEN || null;

  const envAppUrl =
    process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
      ? process.env.APP_URL.trim()
      : null;

  return {
    defaultApiId,
    defaultApiHash,
    botToken,
    botUsername: map.get('bot_username') || null,
    adminOwnerId: map.get('notify_chat_id') || process.env.TG_NOTIFY_CHAT_ID || null,
    miniAppUrl: map.get('mini_app_url') || envAppUrl || null,
    miniAppEnabled: map.get('mini_app_enabled') === '1',
  };
}

export function setGlobalConfigKey(key: string, value: string | null): void {
  if (value === null || value === '') {
    stmtDeleteGlobalConfig.run(key);
    return;
  }
  stmtUpsertGlobalConfig.run(key, value);
}

export function ensureUserAccount(ownerId: string): UserAccountConfig {
  const cleanId = ownerId.trim();
  const existing = db
    .prepare('SELECT * FROM user_accounts WHERE owner_id = ?')
    .get(cleanId) as Record<string, unknown> | undefined;

  if (!existing) {
    const now = Math.floor(Date.now() / 1000);
    db.prepare(`
      INSERT INTO user_accounts (owner_id, created_at)
      VALUES (?, ?)
    `).run(cleanId, now);
    return ensureUserAccount(cleanId);
  }

  const globalCfg = getGlobalBotConfig();
  const ownApiId = existing.api_id ? Number(existing.api_id) : null;
  const ownApiHash = existing.api_hash ? String(existing.api_hash) : null;

  return {
    ownerId: cleanId,
    apiId: ownApiId ?? globalCfg.defaultApiId,
    apiHash: ownApiHash ?? globalCfg.defaultApiHash,
    phone: existing.phone ? String(existing.phone) : null,
    stringSession: existing.string_session ? String(existing.string_session) : null,
    accountLabel: existing.account_label ? String(existing.account_label) : null,
    retentionDays: Math.min(30, Math.max(1, Number(existing.retention_days ?? 14))),
    trackPrivate: Number(existing.track_private ?? 1) === 1,
    trackGroups: Number(existing.track_groups ?? 1) === 1,
    maxGroupMembers: Math.min(49, Math.max(2, Number(existing.max_group_members ?? 49))),
    lastPurgeAt: existing.last_purge_at ? Number(existing.last_purge_at) : null,
    lastPurgedCount: Number(existing.last_purged_count ?? 0),
  };
}

export function updateUserAccount(
  ownerId: string,
  patch: Partial<{
    apiId: number | null;
    apiHash: string | null;
    phone: string | null;
    stringSession: string | null;
    accountLabel: string | null;
    retentionDays: number;
    trackPrivate: boolean;
    trackGroups: boolean;
    maxGroupMembers: number;
  }>
): UserAccountConfig {
  ensureUserAccount(ownerId);
  const fields: string[] = [];
  const params: Array<string | number | null> = [];

  if (patch.apiId !== undefined) {
    fields.push('api_id = ?');
    params.push(patch.apiId);
  }
  if (patch.apiHash !== undefined) {
    fields.push('api_hash = ?');
    params.push(patch.apiHash);
  }
  if (patch.phone !== undefined) {
    fields.push('phone = ?');
    params.push(patch.phone);
  }
  if (patch.stringSession !== undefined) {
    fields.push('string_session = ?');
    params.push(patch.stringSession);
  }
  if (patch.accountLabel !== undefined) {
    fields.push('account_label = ?');
    params.push(patch.accountLabel);
  }
  if (patch.retentionDays !== undefined) {
    fields.push('retention_days = ?');
    params.push(Math.min(30, Math.max(1, Math.round(patch.retentionDays))));
  }
  if (patch.trackPrivate !== undefined) {
    fields.push('track_private = ?');
    params.push(patch.trackPrivate ? 1 : 0);
  }
  if (patch.trackGroups !== undefined) {
    fields.push('track_groups = ?');
    params.push(patch.trackGroups ? 1 : 0);
  }
  if (patch.maxGroupMembers !== undefined) {
    fields.push('max_group_members = ?');
    params.push(Math.min(49, Math.max(2, Math.round(patch.maxGroupMembers))));
  }

  if (fields.length > 0) {
    params.push(ownerId);
    db.prepare(`UPDATE user_accounts SET ${fields.join(', ')} WHERE owner_id = ?`).run(...params);
  }
  return ensureUserAccount(ownerId);
}

export function listAllConnectedUserAccounts(): UserAccountConfig[] {
  const rows = db
    .prepare("SELECT owner_id FROM user_accounts WHERE string_session IS NOT NULL AND string_session != ''")
    .all() as Array<{ owner_id: string }>;
  return rows.map((r) => ensureUserAccount(r.owner_id));
}

function maskSecret(val: string | null, visiblePrefix = 4, visibleSuffix = 3): string | null {
  if (!val) return null;
  if (val.length <= visiblePrefix + visibleSuffix + 2) {
    return `${val.slice(0, 2)}***`;
  }
  return `${val.slice(0, visiblePrefix)}••••${val.slice(-visibleSuffix)}`;
}

export function getMaskedConfig(ownerId: string): MaskedConfig {
  const globalCfg = getGlobalBotConfig();
  const userCfg = ensureUserAccount(ownerId);
  return {
    ownerId,
    hasApiId: userCfg.apiId !== null,
    apiIdMasked: userCfg.apiId ? maskSecret(String(userCfg.apiId), 2, 2) : null,
    hasApiHash: Boolean(userCfg.apiHash),
    phoneMasked: userCfg.phone ? maskSecret(userCfg.phone, 4, 2) : null,
    hasSession: Boolean(userCfg.stringSession),
    hasBotToken: Boolean(globalCfg.botToken),
    botTokenMasked: globalCfg.botToken ? maskSecret(globalCfg.botToken, 6, 4) : null,
    notifyChatId: ownerId,
    botUsername: globalCfg.botUsername,
    miniAppUrl: globalCfg.miniAppUrl,
    miniAppEnabled: globalCfg.miniAppEnabled,
    retentionDays: userCfg.retentionDays,
    trackPrivate: userCfg.trackPrivate,
    trackGroups: userCfg.trackGroups,
    maxGroupMembers: userCfg.maxGroupMembers,
  };
}

const stmtInsertMessage = db.prepare(`
  INSERT INTO messages (
    owner_id, tg_message_id, chat_id, chat_title, chat_type,
    sender_id, sender_name, direction, content,
    media_type, media_name, created_at, edited_at, is_deleted
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)
  ON CONFLICT(owner_id, tg_message_id, chat_id) DO UPDATE SET
    content = excluded.content,
    media_type = excluded.media_type,
    media_name = excluded.media_name
`);

export interface SaveMessageInput {
  ownerId: string;
  tgMessageId: number;
  chatId: string;
  chatTitle: string;
  chatType: ChatType;
  senderId: string;
  senderName: string;
  direction: MessageDirection;
  content: string;
  mediaType: MediaType;
  mediaName: string | null;
  createdAt?: number;
}

export function saveMessage(input: SaveMessageInput): ArchivedMessage {
  const createdAt = input.createdAt ?? Math.floor(Date.now() / 1000);
  stmtInsertMessage.run(
    input.ownerId,
    input.tgMessageId,
    input.chatId,
    input.chatTitle,
    input.chatType,
    input.senderId,
    input.senderName,
    input.direction,
    input.content,
    input.mediaType,
    input.mediaName,
    createdAt
  );
  const row = db
    .prepare('SELECT * FROM messages WHERE owner_id = ? AND tg_message_id = ? AND chat_id = ?')
    .get(input.ownerId, input.tgMessageId, input.chatId) as Record<string, unknown>;
  return mapMessageRow(row);
}

const stmtFindByChatAndTgId = db.prepare(
  'SELECT * FROM messages WHERE owner_id = ? AND tg_message_id = ? AND chat_id = ? LIMIT 1'
);
const stmtFindByTgId = db.prepare(
  'SELECT * FROM messages WHERE owner_id = ? AND tg_message_id = ? ORDER BY created_at DESC LIMIT 1'
);

export function findMessage(
  ownerId: string,
  tgMessageId: number,
  chatId?: string
): ArchivedMessage | null {
  const row = chatId
    ? (stmtFindByChatAndTgId.get(ownerId, tgMessageId, chatId) as Record<string, unknown> | undefined)
    : (stmtFindByTgId.get(ownerId, tgMessageId) as Record<string, unknown> | undefined);
  return row ? mapMessageRow(row) : null;
}

const stmtUpdateEdited = db.prepare(`
  UPDATE messages SET content = ?, edited_at = ? WHERE id = ? AND owner_id = ?
`);

export function markMessageEdited(
  ownerId: string,
  id: number,
  newContent: string,
  editedAt: number
): void {
  stmtUpdateEdited.run(newContent, editedAt, id, ownerId);
}

const stmtMarkDeleted = db.prepare(`
  UPDATE messages SET is_deleted = 1 WHERE id = ? AND owner_id = ?
`);

export function markMessageDeleted(ownerId: string, id: number): void {
  stmtMarkDeleted.run(id, ownerId);
}

const stmtInsertAuditEvent = db.prepare(`
  INSERT INTO audit_events (
    owner_id, event_type, tg_message_id, chat_id, chat_title, chat_type,
    author_name, old_content, new_content, media_type, media_name,
    bot_notified, bot_error, occurred_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

export interface CreateAuditEventInput {
  ownerId: string;
  eventType: AuditEventType;
  tgMessageId: number;
  chatId: string;
  chatTitle: string;
  chatType: ChatType;
  authorName: string;
  oldContent: string;
  newContent: string | null;
  mediaType: MediaType;
  mediaName: string | null;
  botNotified: boolean;
  botError: string | null;
  occurredAt?: number;
}

export function createAuditEvent(input: CreateAuditEventInput): AuditEventRecord {
  const occurredAt = input.occurredAt ?? Math.floor(Date.now() / 1000);
  const res = stmtInsertAuditEvent.run(
    input.ownerId,
    input.eventType,
    input.tgMessageId,
    input.chatId,
    input.chatTitle,
    input.chatType,
    input.authorName,
    input.oldContent,
    input.newContent,
    input.mediaType,
    input.mediaName,
    input.botNotified ? 1 : 0,
    input.botError,
    occurredAt
  );
  const row = db
    .prepare('SELECT * FROM audit_events WHERE id = ? AND owner_id = ?')
    .get(res.lastInsertRowid, input.ownerId) as Record<string, unknown>;
  return mapAuditRow(row);
}

const stmtUpdateAuditBotStatus = db.prepare(`
  UPDATE audit_events SET bot_notified = ?, bot_error = ? WHERE id = ? AND owner_id = ?
`);

export function updateAuditBotStatus(
  ownerId: string,
  id: number,
  notified: boolean,
  error: string | null
): void {
  stmtUpdateAuditBotStatus.run(notified ? 1 : 0, error, id, ownerId);
}

export function findAuditEventById(ownerId: string, eventId: number): AuditEventRecord | null {
  const row = db
    .prepare('SELECT * FROM audit_events WHERE id = ? AND owner_id = ? LIMIT 1')
    .get(eventId, ownerId) as Record<string, unknown> | undefined;
  return row ? mapAuditRow(row) : null;
}

export interface ListAuditEventsFilter {
  eventType?: 'all' | AuditEventType;
  chatType?: 'all' | ChatType;
  query?: string;
  limit?: number;
}

export function listAuditEvents(
  ownerId: string,
  filter: ListAuditEventsFilter = {}
): AuditEventRecord[] {
  const conditions: string[] = ['owner_id = ?'];
  const params: Array<string | number> = [ownerId];

  if (filter.eventType && filter.eventType !== 'all') {
    conditions.push('event_type = ?');
    params.push(filter.eventType);
  }
  if (filter.chatType && filter.chatType !== 'all') {
    conditions.push('chat_type = ?');
    params.push(filter.chatType);
  }
  if (filter.query && filter.query.trim()) {
    const q = `%${filter.query.trim()}%`;
    conditions.push(
      "(chat_title LIKE ? OR author_name LIKE ? OR old_content LIKE ? OR COALESCE(new_content, '') LIKE ?)"
    );
    params.push(q, q, q, q);
  }

  const where = `WHERE ${conditions.join(' AND ')}`;
  const limit = Math.min(250, Math.max(1, filter.limit ?? 100));
  params.push(limit);

  const rows = db
    .prepare(`SELECT * FROM audit_events ${where} ORDER BY occurred_at DESC, id DESC LIMIT ?`)
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapAuditRow);
}

export interface ListMessagesFilter {
  chatType?: 'all' | ChatType;
  mediaType?: 'all' | MediaType;
  deletedOnly?: boolean;
  chatId?: string;
  query?: string;
  limit?: number;
}

export function listMessages(
  ownerId: string,
  filter: ListMessagesFilter = {}
): ArchivedMessage[] {
  const conditions: string[] = ['owner_id = ?'];
  const params: Array<string | number> = [ownerId];

  if (filter.chatType && filter.chatType !== 'all') {
    conditions.push('chat_type = ?');
    params.push(filter.chatType);
  }
  if (filter.mediaType && filter.mediaType !== 'all') {
    conditions.push('media_type = ?');
    params.push(filter.mediaType);
  }
  if (filter.deletedOnly) {
    conditions.push('is_deleted = 1');
  }
  if (filter.chatId && filter.chatId.trim()) {
    conditions.push('chat_id = ?');
    params.push(filter.chatId.trim());
  }
  if (filter.query && filter.query.trim()) {
    const q = `%${filter.query.trim()}%`;
    conditions.push(
      "(chat_title LIKE ? OR sender_name LIKE ? OR content LIKE ? OR COALESCE(media_name, '') LIKE ?)"
    );
    params.push(q, q, q, q);
  }

  const where = `WHERE ${conditions.join(' AND ')}`;
  const limit = Math.min(500, Math.max(1, filter.limit ?? 150));
  params.push(limit);

  const rows = db
    .prepare(`SELECT * FROM messages ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapMessageRow);
}

export function listChatSummaries(ownerId: string): ChatSummary[] {
  const rows = db
    .prepare(`
      SELECT
        m.chat_id,
        MAX(m.chat_title) AS chat_title,
        MAX(m.chat_type) AS chat_type,
        COUNT(*) AS message_count,
        SUM(CASE WHEN m.edited_at IS NOT NULL THEN 1 ELSE 0 END) AS edited_count,
        SUM(CASE WHEN m.is_deleted = 1 THEN 1 ELSE 0 END) AS deleted_count,
        MAX(m.created_at) AS last_activity_at,
        CASE WHEN e.chat_id IS NOT NULL THEN 1 ELSE 0 END AS is_excluded
      FROM messages m
      LEFT JOIN excluded_chats e ON e.owner_id = m.owner_id AND e.chat_id = m.chat_id
      WHERE m.owner_id = ?
      GROUP BY m.chat_id
      ORDER BY last_activity_at DESC
    `)
    .all(ownerId) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    chatId: String(row.chat_id),
    chatTitle: String(row.chat_title),
    chatType: (row.chat_type === 'group' ? 'group' : 'private') as ChatType,
    messageCount: Number(row.message_count),
    editedCount: Number(row.edited_count),
    deletedCount: Number(row.deleted_count),
    lastActivityAt: Number(row.last_activity_at),
    isExcluded: Number(row.is_excluded) === 1,
  }));
}

export function listExcludedChats(ownerId: string): ExcludedChat[] {
  const rows = db
    .prepare('SELECT * FROM excluded_chats WHERE owner_id = ? ORDER BY added_at DESC')
    .all(ownerId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    chatId: String(row.chat_id),
    chatTitle: String(row.chat_title),
    chatType: (row.chat_type === 'group' ? 'group' : 'private') as ChatType,
    addedAt: Number(row.added_at),
  }));
}

export function isChatExcluded(ownerId: string, chatId: string): boolean {
  const row = db
    .prepare('SELECT 1 FROM excluded_chats WHERE owner_id = ? AND chat_id = ? LIMIT 1')
    .get(ownerId, chatId);
  return Boolean(row);
}

export function addExcludedChat(
  ownerId: string,
  chatId: string,
  chatTitle: string,
  chatType: ChatType
): void {
  db.prepare(`
    INSERT INTO excluded_chats (owner_id, chat_id, chat_title, chat_type, added_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, chat_id) DO UPDATE SET chat_title = excluded.chat_title
  `).run(ownerId, chatId, chatTitle, chatType, Math.floor(Date.now() / 1000));
}

export function removeExcludedChat(ownerId: string, chatId: string): void {
  db.prepare('DELETE FROM excluded_chats WHERE owner_id = ? AND chat_id = ?').run(ownerId, chatId);
}

export function purgeExpiredRecordsForOwner(
  ownerId: string
): { deletedMessages: number; deletedEvents: number } {
  const cfg = ensureUserAccount(ownerId);
  const cutoff = Math.floor(Date.now() / 1000) - cfg.retentionDays * 86400;

  const purgeTx = db.transaction(() => {
    const msgRes = db
      .prepare('DELETE FROM messages WHERE owner_id = ? AND created_at < ?')
      .run(ownerId, cutoff);
    const evtRes = db
      .prepare('DELETE FROM audit_events WHERE owner_id = ? AND occurred_at < ?')
      .run(ownerId, cutoff);
    const totalPurged = msgRes.changes + evtRes.changes;
    const now = Math.floor(Date.now() / 1000);
    db.prepare(
      'UPDATE user_accounts SET last_purge_at = ?, last_purged_count = ? WHERE owner_id = ?'
    ).run(now, totalPurged, ownerId);
    return { deletedMessages: msgRes.changes, deletedEvents: evtRes.changes };
  });

  return purgeTx();
}

export function purgeAllOwnersExpiredRecords(): Array<{
  ownerId: string;
  deletedMessages: number;
  deletedEvents: number;
}> {
  const owners = db
    .prepare('SELECT owner_id FROM user_accounts')
    .all() as Array<{ owner_id: string }>;
  const results: Array<{ ownerId: string; deletedMessages: number; deletedEvents: number }> = [];
  for (const row of owners) {
    const res = purgeExpiredRecordsForOwner(row.owner_id);
    if (res.deletedMessages > 0 || res.deletedEvents > 0) {
      results.push({ ownerId: row.owner_id, ...res });
    }
  }
  return results;
}

export function getRetentionStats(ownerId: string): RetentionStats {
  const cfg = ensureUserAccount(ownerId);
  const msgAgg = db
    .prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN is_deleted = 0 THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN is_deleted = 1 THEN 1 ELSE 0 END) AS deleted,
        MIN(created_at) AS oldest
      FROM messages
      WHERE owner_id = ?
    `)
    .get(ownerId) as Record<string, unknown>;

  const evtAgg = db
    .prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN event_type = 'edited' THEN 1 ELSE 0 END) AS edited,
        SUM(CASE WHEN event_type = 'deleted' THEN 1 ELSE 0 END) AS deleted
      FROM audit_events
      WHERE owner_id = ?
    `)
    .get(ownerId) as Record<string, unknown>;

  let dbSizeBytes = 0;
  try {
    dbSizeBytes = fs.statSync(DB_PATH).size;
  } catch {
    dbSizeBytes = 0;
  }

  return {
    retentionDays: cfg.retentionDays,
    totalMessages: Number(msgAgg.total ?? 0),
    activeMessages: Number(msgAgg.active ?? 0),
    deletedMessages: Number(msgAgg.deleted ?? 0),
    totalEvents: Number(evtAgg.total ?? 0),
    editedEvents: Number(evtAgg.edited ?? 0),
    deletedEvents: Number(evtAgg.deleted ?? 0),
    oldestRecordAt: msgAgg.oldest ? Number(msgAgg.oldest) : null,
    dbSizeBytes,
    lastPurgeAt: cfg.lastPurgeAt,
    lastPurgedCount: cfg.lastPurgedCount,
  };
}

export interface BusinessConnectionRecord {
  connectionId: string;
  ownerId: string;
  userLabel: string | null;
  isEnabled: boolean;
  updatedAt: number;
}

export function upsertBusinessConnection(input: {
  connectionId: string;
  ownerId: string;
  userLabel: string | null;
  isEnabled: boolean;
}): void {
  ensureUserAccount(input.ownerId);
  const now = Math.floor(Date.now() / 1000);
  db.prepare(`
    INSERT INTO business_connections (connection_id, owner_id, user_label, is_enabled, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(connection_id) DO UPDATE SET
      owner_id = excluded.owner_id,
      user_label = excluded.user_label,
      is_enabled = excluded.is_enabled,
      updated_at = excluded.updated_at
  `).run(input.connectionId, input.ownerId, input.userLabel, input.isEnabled ? 1 : 0, now);
}

export function getBusinessConnectionById(
  connectionId: string
): BusinessConnectionRecord | null {
  const row = db
    .prepare('SELECT * FROM business_connections WHERE connection_id = ? LIMIT 1')
    .get(connectionId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    connectionId: String(row.connection_id),
    ownerId: String(row.owner_id),
    userLabel: row.user_label ? String(row.user_label) : null,
    isEnabled: Number(row.is_enabled) === 1,
    updatedAt: Number(row.updated_at),
  };
}

export function getActiveBusinessConnectionForOwner(
  ownerId: string
): BusinessConnectionRecord | null {
  const row = db
    .prepare(
      'SELECT * FROM business_connections WHERE owner_id = ? AND is_enabled = 1 ORDER BY updated_at DESC LIMIT 1'
    )
    .get(ownerId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    connectionId: String(row.connection_id),
    ownerId: String(row.owner_id),
    userLabel: row.user_label ? String(row.user_label) : null,
    isEnabled: Number(row.is_enabled) === 1,
    updatedAt: Number(row.updated_at),
  };
}

function mapMessageRow(row: Record<string, unknown>): ArchivedMessage {
  return {
    id: Number(row.id),
    ownerId: String(row.owner_id),
    tgMessageId: Number(row.tg_message_id),
    chatId: String(row.chat_id),
    chatTitle: String(row.chat_title),
    chatType: (row.chat_type === 'group' ? 'group' : 'private') as ChatType,
    senderId: String(row.sender_id),
    senderName: String(row.sender_name),
    direction: (row.direction === 'outgoing' ? 'outgoing' : 'incoming') as MessageDirection,
    content: String(row.content ?? ''),
    mediaType: String(row.media_type ?? 'none') as MediaType,
    mediaName: row.media_name ? String(row.media_name) : null,
    createdAt: Number(row.created_at),
    editedAt: row.edited_at ? Number(row.edited_at) : null,
    isDeleted: Number(row.is_deleted) === 1,
  };
}

function mapAuditRow(row: Record<string, unknown>): AuditEventRecord {
  return {
    id: Number(row.id),
    ownerId: String(row.owner_id),
    eventType: (row.event_type === 'edited' ? 'edited' : 'deleted') as AuditEventType,
    tgMessageId: Number(row.tg_message_id),
    chatId: String(row.chat_id),
    chatTitle: String(row.chat_title),
    chatType: (row.chat_type === 'group' ? 'group' : 'private') as ChatType,
    authorName: String(row.author_name),
    oldContent: String(row.old_content ?? ''),
    newContent: row.new_content !== null && row.new_content !== undefined ? String(row.new_content) : null,
    mediaType: String(row.media_type ?? 'none') as MediaType,
    mediaName: row.media_name ? String(row.media_name) : null,
    botNotified: Number(row.bot_notified) === 1,
    botError: row.bot_error ? String(row.bot_error) : null,
    occurredAt: Number(row.occurred_at),
  };
}
