import { Api, TelegramClient, events, sessions } from 'teleproto';
import type { NewMessageEvent } from 'teleproto/events/NewMessage';
import type { EditedMessageEvent } from 'teleproto/events/EditedMessage';
import type { DeletedMessageEvent } from 'teleproto/events/DeletedMessage';
import { sendAuditNotification } from './botNotifier.ts';
import {
  createAuditEvent,
  ensureUserAccount,
  findMessage,
  getActiveBusinessConnectionForOwner,
  isChatExcluded,
  listAllConnectedUserAccounts,
  markMessageDeleted,
  markMessageEdited,
  saveMessage,
  updateAuditBotStatus,
  updateUserAccount,
} from './db.ts';
import type {
  ArchivedMessage,
  AuditEventRecord,
  ChatType,
  MediaType,
  UserbotAuthState,
  UserbotStatus,
} from './types.ts';

const { StringSession } = sessions;
const { NewMessage, EditedMessage, DeletedMessage } = events;

export type SsePayload =
  | { type: 'status'; status: UserbotStatus }
  | { type: 'new_message'; message: ArchivedMessage }
  | { type: 'audit_event'; event: AuditEventRecord }
  | { type: 'retention_purge'; deletedMessages: number; deletedEvents: number };

interface SseSubscription {
  ownerId: string;
  listener: (payload: SsePayload) => void;
}

interface TenantSession {
  ownerId: string;
  client: TelegramClient | null;
  authState: UserbotAuthState;
  accountLabel: string | null;
  errorMessage: string | null;
  codeResolver: ((code: string) => void) | null;
  codeRejecter: ((err: Error) => void) | null;
  passwordResolver: ((password: string) => void) | null;
  passwordRejecter: ((err: Error) => void) | null;
  authStageWaiter: ((state: UserbotAuthState) => void) | null;
}

class UserbotManager {
  private sessions = new Map<string, TenantSession>();
  private subscriptions = new Set<SseSubscription>();
  private groupCountCache = new Map<string, { count: number; expiresAt: number }>();

  private getOrCreateSession(ownerId: string): TenantSession {
    const cleanId = ownerId.trim();
    let s = this.sessions.get(cleanId);
    if (!s) {
      s = {
        ownerId: cleanId,
        client: null,
        authState: 'disconnected',
        accountLabel: null,
        errorMessage: null,
        codeResolver: null,
        codeRejecter: null,
        passwordResolver: null,
        passwordRejecter: null,
        authStageWaiter: null,
      };
      this.sessions.set(cleanId, s);
    }
    return s;
  }

  subscribe(ownerId: string, listener: (payload: SsePayload) => void): () => void {
    const sub: SseSubscription = { ownerId: ownerId.trim(), listener };
    this.subscriptions.add(sub);
    return () => {
      this.subscriptions.delete(sub);
    };
  }

  emit(ownerId: string, payload: SsePayload): void {
    const cleanId = ownerId.trim();
    for (const sub of this.subscriptions) {
      if (sub.ownerId !== cleanId) continue;
      try {
        sub.listener(payload);
      } catch {
        // Ignore disconnected stream listeners
      }
    }
  }

  getStatus(ownerId: string): UserbotStatus {
    const cleanId = ownerId.trim();
    const s = this.sessions.get(cleanId);
    const biz = getActiveBusinessConnectionForOwner(cleanId);

    if (s && s.authState !== 'disconnected') {
      return {
        authState: s.authState,
        accountLabel: s.accountLabel,
        errorMessage: s.errorMessage,
        mode: s.authState === 'connected' ? 'userbot' : biz ? 'business' : 'none',
        businessConnected: Boolean(biz),
      };
    }

    if (biz) {
      return {
        authState: 'connected',
        accountLabel: `💼 ${biz.userLabel || 'Telegram Business'}`,
        errorMessage: null,
        mode: 'business',
        businessConnected: true,
      };
    }

    return {
      authState: 'disconnected',
      accountLabel: null,
      errorMessage: null,
      mode: 'none',
      businessConnected: false,
    };
  }

  private setState(
    s: TenantSession,
    authState: UserbotAuthState,
    accountLabel: string | null = s.accountLabel,
    errorMessage: string | null = null
  ): void {
    s.authState = authState;
    s.accountLabel = accountLabel;
    s.errorMessage = errorMessage;
    if (s.authStageWaiter) {
      const resolve = s.authStageWaiter;
      s.authStageWaiter = null;
      resolve(authState);
    }
    this.emit(s.ownerId, {
      type: 'status',
      status: this.getStatus(s.ownerId),
    });
  }

  private waitForStageChange(s: TenantSession, timeoutMs = 15000): Promise<UserbotAuthState> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (s.authStageWaiter === onChange) {
          s.authStageWaiter = null;
        }
        resolve(s.authState);
      }, timeoutMs);

      const onChange = (state: UserbotAuthState) => {
        clearTimeout(timer);
        resolve(state);
      };
      s.authStageWaiter = onChange;
    });
  }

  async reconnectAllSavedSessions(): Promise<void> {
    const accounts = listAllConnectedUserAccounts();
    await Promise.allSettled(accounts.map((acc) => this.reconnectAccount(acc.ownerId)));
  }

  async reconnectAccount(ownerId: string): Promise<void> {
    const acc = ensureUserAccount(ownerId);
    if (!acc.apiId || !acc.apiHash || !acc.stringSession) {
      return;
    }

    const s = this.getOrCreateSession(acc.ownerId);
    try {
      this.setState(s, 'connecting', acc.accountLabel, null);
      const client = new TelegramClient(
        new StringSession(acc.stringSession),
        acc.apiId,
        acc.apiHash,
        { connectionRetries: 5 }
      );
      await client.connect();
      const authorized = await client.checkAuthorization();
      if (!authorized) {
        await client.disconnect();
        updateUserAccount(acc.ownerId, { stringSession: null, accountLabel: null });
        this.setState(
          s,
          'disconnected',
          null,
          'Сохранённая сессия истекла. Выполните повторный вход.'
        );
        return;
      }

      await this.attachAndActivate(s, client);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ошибка автоподключения сессии';
      this.setState(s, 'error', acc.accountLabel, message);
    }
  }

  async startAuth(
    ownerId: string,
    params: {
      apiId?: number;
      apiHash?: string;
      phone: string;
    }
  ): Promise<UserbotStatus> {
    const cleanOwnerId = ownerId.trim();
    const s = this.getOrCreateSession(cleanOwnerId);
    await this.cleanupPendingAuth(s);

    const acc = ensureUserAccount(cleanOwnerId);
    const effectiveApiId = params.apiId ?? acc.apiId;
    const effectiveApiHash = params.apiHash ?? acc.apiHash;

    if (!effectiveApiId || !effectiveApiHash) {
      this.setState(
        s,
        'error',
        null,
        'API ID и API Hash не настроены. Укажите собственные ключи с my.telegram.org.'
      );
      return this.getStatus(cleanOwnerId);
    }

    const patch: { phone: string; apiId?: number; apiHash?: string } = {
      phone: params.phone,
    };
    if (params.apiId) patch.apiId = params.apiId;
    if (params.apiHash) patch.apiHash = params.apiHash;
    updateUserAccount(cleanOwnerId, patch);

    this.setState(s, 'connecting', null, null);

    const client = new TelegramClient(
      new StringSession(''),
      effectiveApiId,
      effectiveApiHash,
      { connectionRetries: 5 }
    );
    s.client = client;

    const stagePromise = this.waitForStageChange(s, 18000);

    void client
      .start({
        phoneNumber: async () => params.phone,
        phoneCode: async () => {
          this.setState(s, 'awaiting_code', null, null);
          return new Promise<string>((resolve, reject) => {
            s.codeResolver = resolve;
            s.codeRejecter = reject;
          });
        },
        password: async () => {
          this.setState(s, 'awaiting_password', null, null);
          return new Promise<string>((resolve, reject) => {
            s.passwordResolver = resolve;
            s.passwordRejecter = reject;
          });
        },
        onError: async (err) => {
          const rawMsg = err instanceof Error ? err.message : 'Ошибка входа Telegram';
          const friendlyMsg =
            rawMsg.includes('published somewhere') || rawMsg.includes('API_ID_PUBLISHED')
              ? 'Эти публичные API ID и API Hash заблокированы Telegram.'
              : rawMsg.includes('API_ID_INVALID')
              ? 'Неверный API ID или API Hash.'
              : rawMsg.includes('PHONE_NUMBER_INVALID')
              ? 'Неверный формат номера телефона.'
              : rawMsg.includes('PHONE_CODE_EXPIRED') || rawMsg.includes('has expired')
              ? 'Код истёк (Telegram блокирует код, если отправить его в чат текстом). Повторите вход и наберите код кнопками на клавиатуре бота.'
              : rawMsg.includes('PHONE_CODE_INVALID')
              ? 'Неверный код подтверждения.'
              : rawMsg.includes('FLOOD_WAIT')
              ? 'Слишком много попыток входа. Подождите немного и повторите позже.'
              : rawMsg;

          this.setState(s, 'error', null, friendlyMsg);
          return true;
        },
      })
      .then(async () => {
        if (s.authState === 'error') return;
        const sessionStr = String(client.session.save() ?? '');
        if (sessionStr) {
          updateUserAccount(cleanOwnerId, { stringSession: sessionStr });
        }
        await this.attachAndActivate(s, client);
      })
      .catch((err) => {
        if (s.authState === 'error') return;
        const msg = err instanceof Error ? err.message : 'Не удалось авторизоваться в Telegram';
        this.setState(s, 'error', null, msg);
      });

    await stagePromise;
    return this.getStatus(cleanOwnerId);
  }

  async submitCode(ownerId: string, code: string): Promise<UserbotStatus> {
    const s = this.getOrCreateSession(ownerId);
    if (!s.codeResolver) {
      throw new Error('Ожидание кода подтверждения не активно');
    }
    const resolver = s.codeResolver;
    s.codeResolver = null;
    s.codeRejecter = null;

    const stagePromise = this.waitForStageChange(s, 15000);
    resolver(code.trim());
    await stagePromise;
    return this.getStatus(ownerId);
  }

  async submitPassword(ownerId: string, password: string): Promise<UserbotStatus> {
    const s = this.getOrCreateSession(ownerId);
    if (!s.passwordResolver) {
      throw new Error('Ожидание облачного пароля 2FA не активно');
    }
    const resolver = s.passwordResolver;
    s.passwordResolver = null;
    s.passwordRejecter = null;

    const stagePromise = this.waitForStageChange(s, 15000);
    resolver(password);
    await stagePromise;
    return this.getStatus(ownerId);
  }

  async disconnect(ownerId: string, clearSession = true): Promise<UserbotStatus> {
    const s = this.getOrCreateSession(ownerId);
    await this.cleanupPendingAuth(s);
    if (clearSession) {
      updateUserAccount(s.ownerId, { stringSession: null, accountLabel: null });
    }
    this.setState(s, 'disconnected', null, null);
    return this.getStatus(ownerId);
  }

  private async cleanupPendingAuth(s: TenantSession): Promise<void> {
    if (s.codeRejecter) {
      s.codeRejecter(new Error('Авторизация отменена'));
      s.codeResolver = null;
      s.codeRejecter = null;
    }
    if (s.passwordRejecter) {
      s.passwordRejecter(new Error('Авторизация отменена'));
      s.passwordResolver = null;
      s.passwordRejecter = null;
    }
    if (s.client) {
      try {
        await s.client.disconnect();
      } catch {
        // Ignore disconnect cleanup error
      }
      s.client = null;
    }
  }

  private async attachAndActivate(s: TenantSession, client: TelegramClient): Promise<void> {
    s.client = client;

    let label = 'Подключённый аккаунт';
    try {
      const me = await client.getMe();
      if (me && me instanceof Api.User) {
        const fullName = [me.firstName, me.lastName].filter(Boolean).join(' ').trim();
        label = me.username ? `${fullName || me.username} (@${me.username})` : fullName || label;
      }
    } catch {
      // Keep fallback label
    }

    updateUserAccount(s.ownerId, { accountLabel: label });

    client.addEventHandler(
      (evt) => {
        void this.handleNewMessage(s, evt as NewMessageEvent);
      },
      new NewMessage({})
    );

    client.addEventHandler(
      (evt) => {
        void this.handleEditedMessage(s, evt as EditedMessageEvent);
      },
      new EditedMessage({})
    );

    client.addEventHandler(
      (evt) => {
        void this.handleDeletedMessage(s, evt as DeletedMessageEvent);
      },
      new DeletedMessage({})
    );

    this.setState(s, 'connected', label, null);
  }

  private async resolveChatScope(
    s: TenantSession,
    event: NewMessageEvent | EditedMessageEvent
  ): Promise<{ chatId: string; chatTitle: string; chatType: ChatType } | null> {
    const ownerId = s.ownerId;
    const cfg = ensureUserAccount(ownerId);
    const message = event.message as Api.Message;
    const rawChatId = event.chatId ?? message.chatId;
    if (!rawChatId) return null;

    const chatId = rawChatId.toString();
    if (isChatExcluded(ownerId, chatId)) return null;

    if (event.isPrivate) {
      if (!cfg.trackPrivate) return null;
      let chatTitle = `Пользователь ${chatId}`;
      try {
        const chat = await event.getChat();
        if (chat instanceof Api.User) {
          if (chat.bot) return null;
          const name = [chat.firstName, chat.lastName].filter(Boolean).join(' ').trim();
          chatTitle = name || (chat.username ? `@${chat.username}` : chatTitle);
        }
      } catch {
        // Keep fallback
      }
      return { chatId, chatTitle, chatType: 'private' };
    }

    if (event.isGroup) {
      if (!cfg.trackGroups) return null;
      const effectiveMax = Math.min(49, Math.max(2, cfg.maxGroupMembers));
      try {
        const chat = await event.getChat();
        if (chat instanceof Api.Chat) {
          if (chat.deactivated || chat.left) return null;
          const count = chat.participantsCount;
          if (typeof count !== 'number' || count >= 50 || count > effectiveMax) {
            return null;
          }
          return {
            chatId,
            chatTitle: chat.title || `Группа ${chatId}`,
            chatType: 'group',
          };
        }

        if (chat instanceof Api.Channel) {
          if (chat.broadcast || !chat.megagroup || chat.gigagroup || chat.left) {
            return null;
          }
          let count: number | null =
            typeof chat.participantsCount === 'number' ? chat.participantsCount : null;

          if (count === null) {
            const cacheKey = `${ownerId}:${chatId}`;
            const cached = this.groupCountCache.get(cacheKey);
            if (cached && cached.expiresAt > Date.now()) {
              count = cached.count;
            } else if (s.client) {
              const full = await s.client.invoke(
                new Api.channels.GetFullChannel({ channel: chat })
              );
              if (
                full.fullChat instanceof Api.ChannelFull &&
                typeof full.fullChat.participantsCount === 'number'
              ) {
                count = full.fullChat.participantsCount;
                this.groupCountCache.set(cacheKey, {
                  count,
                  expiresAt: Date.now() + 5 * 60 * 1000,
                });
              }
            }
          }

          if (count === null || count >= 50 || count > effectiveMax) {
            return null;
          }

          return {
            chatId,
            chatTitle: chat.title || `Группа ${chatId}`,
            chatType: 'group',
          };
        }
      } catch {
        return null; // Fail-closed: never archive groups whose member count could not be verified
      }
      return null;
    }

    return null;
  }

  private extractMediaMeta(message: Api.Message): { mediaType: MediaType; mediaName: string | null } {
    const media = message.media;
    if (!media || media instanceof Api.MessageMediaEmpty) {
      return { mediaType: 'none', mediaName: null };
    }
    if (media instanceof Api.MessageMediaPhoto) {
      return { mediaType: 'photo', mediaName: null };
    }
    if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
      const attrs = media.document.attributes ?? [];
      let fileName: string | null = null;
      let isVoice = false;
      let isRound = false;
      let isVideo = false;
      let isSticker = false;

      for (const attr of attrs) {
        if (attr instanceof Api.DocumentAttributeFilename) {
          fileName = attr.fileName;
        } else if (attr instanceof Api.DocumentAttributeAudio) {
          if (attr.voice) isVoice = true;
        } else if (attr instanceof Api.DocumentAttributeVideo) {
          if (attr.roundMessage) isRound = true;
          else isVideo = true;
        } else if (attr instanceof Api.DocumentAttributeSticker) {
          isSticker = true;
        }
      }

      if (isVoice) return { mediaType: 'voice', mediaName: fileName };
      if (isRound) return { mediaType: 'video_note', mediaName: fileName };
      if (isSticker) return { mediaType: 'sticker', mediaName: fileName };
      if (isVideo) return { mediaType: 'video', mediaName: fileName };
      return { mediaType: 'document', mediaName: fileName };
    }
    return { mediaType: 'document', mediaName: null };
  }

  private async resolveSenderName(
    s: TenantSession,
    message: Api.Message,
    fallbackChatTitle: string
  ): Promise<{ senderId: string; senderName: string }> {
    const senderId = message.senderId ? message.senderId.toString() : 'self';
    if (message.out) {
      return { senderId, senderName: s.accountLabel || 'Вы' };
    }
    try {
      const sender = await message.getSender();
      if (sender instanceof Api.User) {
        const name = [sender.firstName, sender.lastName].filter(Boolean).join(' ').trim();
        return {
          senderId,
          senderName: name || (sender.username ? `@${sender.username}` : fallbackChatTitle),
        };
      }
    } catch {
      // Ignore entity lookup error
    }
    return { senderId, senderName: fallbackChatTitle };
  }

  private async handleNewMessage(s: TenantSession, event: NewMessageEvent): Promise<void> {
    try {
      const message = event.message as Api.Message;
      if (!message || !message.id) return;

      const scope = await this.resolveChatScope(s, event);
      if (!scope) return;

      const { senderId, senderName } = await this.resolveSenderName(s, message, scope.chatTitle);
      const { mediaType, mediaName } = this.extractMediaMeta(message);
      const content = message.message ?? '';

      const saved = saveMessage({
        ownerId: s.ownerId,
        tgMessageId: message.id,
        chatId: scope.chatId,
        chatTitle: scope.chatTitle,
        chatType: scope.chatType,
        senderId,
        senderName,
        direction: message.out ? 'outgoing' : 'incoming',
        content,
        mediaType,
        mediaName,
        createdAt: message.date || Math.floor(Date.now() / 1000),
      });

      this.emit(s.ownerId, { type: 'new_message', message: saved });
    } catch (err) {
      console.error(`[sveoSAVE] NewMessage error (${s.ownerId}):`, err);
    }
  }

  private async handleEditedMessage(s: TenantSession, event: EditedMessageEvent): Promise<void> {
    try {
      const message = event.message as Api.Message;
      if (!message || !message.id) return;

      const scope = await this.resolveChatScope(s, event);
      if (!scope) return;

      const existing = findMessage(s.ownerId, message.id, scope.chatId);
      const newContent = message.message ?? '';

      if (!existing) {
        const { senderId, senderName } = await this.resolveSenderName(s, message, scope.chatTitle);
        const { mediaType, mediaName } = this.extractMediaMeta(message);
        saveMessage({
          ownerId: s.ownerId,
          tgMessageId: message.id,
          chatId: scope.chatId,
          chatTitle: scope.chatTitle,
          chatType: scope.chatType,
          senderId,
          senderName,
          direction: message.out ? 'outgoing' : 'incoming',
          content: newContent,
          mediaType,
          mediaName,
          createdAt: message.date || Math.floor(Date.now() / 1000),
        });
        return;
      }

      if (existing.content === newContent) {
        return;
      }

      const occurredAt = message.editDate || Math.floor(Date.now() / 1000);
      markMessageEdited(s.ownerId, existing.id, newContent, occurredAt);

      const auditEvent = createAuditEvent({
        ownerId: s.ownerId,
        eventType: 'edited',
        tgMessageId: existing.tgMessageId,
        chatId: existing.chatId,
        chatTitle: existing.chatTitle,
        chatType: existing.chatType,
        authorName: existing.senderName,
        oldContent: existing.content,
        newContent,
        mediaType: existing.mediaType,
        mediaName: existing.mediaName,
        botNotified: false,
        botError: null,
        occurredAt,
      });

      const delivery = await sendAuditNotification(auditEvent);
      updateAuditBotStatus(s.ownerId, auditEvent.id, delivery.notified, delivery.error);
      auditEvent.botNotified = delivery.notified;
      auditEvent.botError = delivery.error;

      this.emit(s.ownerId, { type: 'audit_event', event: auditEvent });
    } catch (err) {
      console.error(`[sveoSAVE] EditedMessage error (${s.ownerId}):`, err);
    }
  }

  private async handleDeletedMessage(s: TenantSession, event: DeletedMessageEvent): Promise<void> {
    try {
      if (event.isChannel) return;
      const cfg = ensureUserAccount(s.ownerId);
      const deletedIds = event.deletedIds ?? [];
      for (const tgMsgId of deletedIds) {
        const existing = findMessage(s.ownerId, tgMsgId);
        if (!existing || existing.isDeleted) continue;
        if (existing.chatType === 'group' && !cfg.trackGroups) continue;
        if (existing.chatType === 'private' && !cfg.trackPrivate) continue;
        if (isChatExcluded(s.ownerId, existing.chatId)) continue;

        markMessageDeleted(s.ownerId, existing.id);

        const auditEvent = createAuditEvent({
          ownerId: s.ownerId,
          eventType: 'deleted',
          tgMessageId: existing.tgMessageId,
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
        });

        const delivery = await sendAuditNotification(auditEvent);
        updateAuditBotStatus(s.ownerId, auditEvent.id, delivery.notified, delivery.error);
        auditEvent.botNotified = delivery.notified;
        auditEvent.botError = delivery.error;

        this.emit(s.ownerId, { type: 'audit_event', event: auditEvent });
      }
    } catch (err) {
      console.error(`[sveoSAVE] DeletedMessage error (${s.ownerId}):`, err);
    }
  }
}

export const userbotManager = new UserbotManager();
