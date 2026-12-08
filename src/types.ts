export type ChatType = 'private' | 'group';
export type MessageDirection = 'incoming' | 'outgoing';
export type MediaType =
  | 'none'
  | 'photo'
  | 'voice'
  | 'video_note'
  | 'video'
  | 'document'
  | 'sticker';
export type AuditEventType = 'edited' | 'deleted';
export type UserbotAuthState =
  | 'disconnected'
  | 'connecting'
  | 'awaiting_code'
  | 'awaiting_password'
  | 'connected'
  | 'error';

export interface ArchivedMessage {
  id: number;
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
  createdAt: number;
  editedAt: number | null;
  isDeleted: boolean;
}

export interface AuditEventRecord {
  id: number;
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
  occurredAt: number;
}

export interface ExcludedChat {
  chatId: string;
  chatTitle: string;
  chatType: ChatType;
  addedAt: number;
}

export interface ChatSummary {
  chatId: string;
  chatTitle: string;
  chatType: ChatType;
  messageCount: number;
  editedCount: number;
  deletedCount: number;
  lastActivityAt: number;
  isExcluded: boolean;
}

export interface RetentionStats {
  retentionDays: number;
  totalMessages: number;
  activeMessages: number;
  deletedMessages: number;
  totalEvents: number;
  editedEvents: number;
  deletedEvents: number;
  oldestRecordAt: number | null;
  dbSizeBytes: number;
  lastPurgeAt: number | null;
  lastPurgedCount: number;
}

export interface MaskedConfig {
  ownerId: string;
  isAdmin?: boolean;
  hasApiId: boolean;
  apiIdMasked: string | null;
  hasApiHash: boolean;
  phoneMasked: string | null;
  hasSession: boolean;
  hasBotToken: boolean;
  botTokenMasked: string | null;
  notifyChatId: string | null;
  botUsername: string | null;
  miniAppUrl: string | null;
  miniAppEnabled: boolean;
  retentionDays: number;
  trackPrivate: boolean;
  trackGroups: boolean;
  maxGroupMembers: number;
}

export interface UserbotStatus {
  authState: UserbotAuthState;
  accountLabel: string | null;
  errorMessage: string | null;
  mode?: 'business' | 'userbot' | 'none';
  businessConnected?: boolean;
}

export interface SystemStatusResponse {
  config: MaskedConfig;
  userbot: UserbotStatus;
  stats: RetentionStats;
}
