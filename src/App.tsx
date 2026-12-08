import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Database,
  KeyRound,
  LogOut,
  Menu,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { ArchiveView } from './components/ArchiveView';
import { ChatsFiltersView } from './components/ChatsFiltersView';
import { EventFeedView } from './components/EventFeedView';
import { SetupView } from './components/SetupView';
import type {
  ArchivedMessage,
  AuditEventRecord,
  ChatSummary,
  ChatType,
  ExcludedChat,
  MaskedConfig,
  MediaType,
  RetentionStats,
  SystemStatusResponse,
  UserbotStatus,
} from './types';

type NavTab = 'events' | 'archive' | 'chats' | 'setup';

const TAB_LABELS: Record<NavTab, string> = {
  events: 'Лента событий',
  archive: 'Архив (14 дней)',
  chats: 'Чаты и фильтры',
  setup: 'Подключение и бот',
};

const EMPTY_CONFIG: MaskedConfig = {
  ownerId: '',
  isAdmin: false,
  hasApiId: false,
  apiIdMasked: null,
  hasApiHash: false,
  phoneMasked: null,
  hasSession: false,
  hasBotToken: false,
  botTokenMasked: null,
  notifyChatId: null,
  botUsername: null,
  miniAppUrl: null,
  miniAppEnabled: false,
  retentionDays: 14,
  trackPrivate: true,
  trackGroups: true,
  maxGroupMembers: 49,
};

const EMPTY_USERBOT: UserbotStatus = {
  authState: 'disconnected',
  accountLabel: null,
  errorMessage: null,
};

const EMPTY_STATS: RetentionStats = {
  retentionDays: 14,
  totalMessages: 0,
  activeMessages: 0,
  deletedMessages: 0,
  totalEvents: 0,
  editedEvents: 0,
  deletedEvents: 0,
  oldestRecordAt: null,
  dbSizeBytes: 0,
  lastPurgeAt: null,
  lastPurgedCount: 0,
};

export default function App() {
  // Auth token lives strictly in React memory (no localStorage/sessionStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authOwnerId, setAuthOwnerId] = useState<string | null>(null);
  const [publicBotUsername, setPublicBotUsername] = useState<string | null>(null);

  const [loginChatId, setLoginChatId] = useState('');
  const [loginCode, setLoginCode] = useState('');
  const [loginStep, setLoginStep] = useState<'chat_id' | 'code'>('chat_id');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('events');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [config, setConfig] = useState<MaskedConfig>(EMPTY_CONFIG);
  const [userbot, setUserbot] = useState<UserbotStatus>(EMPTY_USERBOT);
  const [stats, setStats] = useState<RetentionStats>(EMPTY_STATS);

  const [events, setEvents] = useState<AuditEventRecord[]>([]);
  const [messages, setMessages] = useState<ArchivedMessage[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [excluded, setExcluded] = useState<ExcludedChat[]>([]);

  const [loadingEvents, setLoadingEvents] = useState(false);
  const [loadingArchive, setLoadingArchive] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [purging, setPurging] = useState(false);

  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const resetClientSession = useCallback(() => {
    setAuthToken(null);
    setAuthOwnerId(null);
    setConfig(EMPTY_CONFIG);
    setUserbot(EMPTY_USERBOT);
    setStats(EMPTY_STATS);
    setEvents([]);
    setMessages([]);
    setChats([]);
    setExcluded([]);
    setLoginCode('');
    setLoginStep('chat_id');
  }, []);

  const apiFetch = useCallback(
    async (input: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401 && authToken) {
        resetClientSession();
      }
      return res;
    },
    [authToken, resetClientSession]
  );

  useEffect(() => {
    void fetch('/api/auth/public-info')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { botUsername?: string | null } | null) => {
        if (data?.botUsername) setPublicBotUsername(data.botUsername);
      })
      .catch(() => {
        // Ignore transient startup error
      });
  }, []);

  const fetchStatus = useCallback(async () => {
    if (!authToken) return;
    const res = await apiFetch('/api/status');
    if (!res.ok) return;
    const data = (await res.json()) as SystemStatusResponse;
    setConfig(data.config);
    setUserbot(data.userbot);
    setStats(data.stats);
  }, [apiFetch, authToken]);

  const fetchAuditEvents = useCallback(async () => {
    if (!authToken) return;
    setLoadingEvents(true);
    try {
      const res = await apiFetch('/api/audit-events');
      if (!res.ok) return;
      const data = (await res.json()) as { events: AuditEventRecord[] };
      setEvents(data.events);
    } finally {
      setLoadingEvents(false);
    }
  }, [apiFetch, authToken]);

  const fetchMessages = useCallback(
    async (
      filters: {
        chatType: 'all' | ChatType;
        mediaType: 'all' | MediaType;
        deletedOnly: boolean;
        query: string;
      } = { chatType: 'all', mediaType: 'all', deletedOnly: false, query: '' }
    ) => {
      if (!authToken) return;
      setLoadingArchive(true);
      try {
        const params = new URLSearchParams();
        if (filters.chatType !== 'all') params.set('chatType', filters.chatType);
        if (filters.mediaType !== 'all') params.set('mediaType', filters.mediaType);
        if (filters.deletedOnly) params.set('deletedOnly', '1');
        if (filters.query.trim()) params.set('q', filters.query.trim());

        const res = await apiFetch(`/api/messages?${params.toString()}`);
        if (!res.ok) return;
        const data = (await res.json()) as { messages: ArchivedMessage[] };
        setMessages(data.messages);
      } finally {
        setLoadingArchive(false);
      }
    },
    [apiFetch, authToken]
  );

  const fetchChats = useCallback(async () => {
    if (!authToken) return;
    const res = await apiFetch('/api/chats');
    if (!res.ok) return;
    const data = (await res.json()) as { chats: ChatSummary[]; excluded: ExcludedChat[] };
    setChats(data.chats);
    setExcluded(data.excluded);
  }, [apiFetch, authToken]);

  useEffect(() => {
    if (!authToken) return;

    void fetchStatus();
    void fetchAuditEvents();
    void fetchMessages();
    void fetchChats();

    let sse: EventSource | null = null;
    let cancelled = false;

    const connectSse = async () => {
      try {
        const res = await apiFetch('/api/auth/sse-ticket', { method: 'POST' });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { ticket?: string };
        if (!data.ticket || cancelled) return;

        sse = new EventSource(`/api/events?ticket=${encodeURIComponent(data.ticket)}`);
        sse.onmessage = (msg) => {
          try {
            const payload = JSON.parse(msg.data) as {
              type: string;
              status?: UserbotStatus;
              message?: ArchivedMessage;
              event?: AuditEventRecord;
            };
            if (payload.type === 'status' && payload.status) {
              setUserbot(payload.status);
            } else if (payload.type === 'new_message' && payload.message) {
              setMessages((prev) => [payload.message!, ...prev].slice(0, 200));
              void fetchStatus();
              void fetchChats();
            } else if (payload.type === 'audit_event' && payload.event) {
              setEvents((prev) => [payload.event!, ...prev].slice(0, 150));
              void fetchStatus();
              void fetchMessages();
              void fetchChats();
            } else if (payload.type === 'retention_purge') {
              void fetchStatus();
              void fetchAuditEvents();
              void fetchMessages();
              void fetchChats();
            }
          } catch {
            // Ignore malformed SSE packets
          }
        };
      } catch {
        // Ignore transient SSE ticket failures
      }
    };

    void connectSse();

    return () => {
      cancelled = true;
      sse?.close();
    };
  }, [apiFetch, authToken, fetchAuditEvents, fetchChats, fetchMessages, fetchStatus]);

  const handleRequestLoginCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch('/api/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId: loginChatId.trim() }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        botUsername?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setLoginError(data.error || 'Не удалось отправить код в Telegram');
        return;
      }
      if (data.botUsername) setPublicBotUsername(data.botUsername);
      setLoginStep('code');
    } catch {
      setLoginError('Сетевая ошибка при запросе кода');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleVerifyLoginCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch('/api/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId: loginChatId.trim(), code: loginCode.trim() }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        token?: string;
        ownerId?: string;
        error?: string;
      };
      if (!res.ok || !data.token || !data.ownerId) {
        setLoginError(data.error || 'Неверный код подтверждения');
        return;
      }
      setAuthOwnerId(data.ownerId);
      setAuthToken(data.token);
      setLoginCode('');
      setLoginStep('chat_id');
    } catch {
      setLoginError('Сетевая ошибка при проверке кода');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleWebLogout = async () => {
    if (authToken) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      }).catch(() => {});
    }
    resetClientSession();
  };

  const handleSimulate = async (action: 'seed_dialog' | 'edit_latest' | 'delete_latest') => {
    setSimulating(true);
    try {
      const res = await apiFetch('/api/sandbox/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        stats?: RetentionStats;
        event?: AuditEventRecord;
      };
      if (!res.ok) {
        showToast('err', data.error || 'Не удалось выполнить тестовое действие');
        return;
      }
      if (data.stats) setStats(data.stats);
      if (action === 'seed_dialog') {
        showToast('ok', 'Тестовое сообщение сохранено в SQLite');
      } else if (action === 'edit_latest') {
        showToast(
          'ok',
          data.event?.botNotified
            ? 'Правка зафиксирована и отправлена в ваш чат с ботом'
            : 'Правка зафиксирована в SQLite'
        );
      } else {
        showToast(
          'ok',
          data.event?.botNotified
            ? 'Удаление зафиксировано, оригинал отправлен в ваш чат с ботом'
            : 'Удаление зафиксировано, оригинал восстановлен в ленте'
        );
      }
    } finally {
      setSimulating(false);
    }
  };

  const handleSeedExpired = async () => {
    setPurging(true);
    try {
      const res = await apiFetch('/api/sandbox/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'seed_expired' }),
      });
      if (res.ok) {
        showToast('ok', 'Добавлена тестовая запись возрастом 16 дней');
        await fetchMessages();
        await fetchStatus();
      }
    } finally {
      setPurging(false);
    }
  };

  const handlePurgeExpired = async () => {
    setPurging(true);
    try {
      const res = await apiFetch('/api/retention/purge', { method: 'POST' });
      const data = (await res.json()) as {
        deletedMessages: number;
        deletedEvents: number;
        stats: RetentionStats;
      };
      if (res.ok) {
        setStats(data.stats);
        const total = data.deletedMessages + data.deletedEvents;
        showToast(
          'ok',
          total > 0
            ? `Очистка выполнена: удалено ${total} устаревших записей`
            : 'Устаревших записей старше срока хранения не обнаружено'
        );
        await fetchMessages();
        await fetchAuditEvents();
        await fetchChats();
      }
    } finally {
      setPurging(false);
    }
  };

  const handleSaveFilters = async (filters: {
    retentionDays: number;
    trackPrivate: boolean;
    trackGroups: boolean;
    maxGroupMembers: number;
  }) => {
    const res = await apiFetch('/api/config/filters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(filters),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      config?: MaskedConfig;
      stats?: RetentionStats;
      error?: string;
    };
    if (!res.ok) {
      showToast('err', data.error || 'Ошибка сохранения фильтров');
      return;
    }
    if (data.config) setConfig(data.config);
    if (data.stats) setStats(data.stats);
    showToast('ok', 'Параметры отслеживания и хранения обновлены');
  };

  const handleExcludeChat = async (chatId: string, chatTitle: string, chatType: ChatType) => {
    const res = await apiFetch('/api/chats/exclude', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId, chatTitle, chatType }),
    });
    if (res.ok) {
      showToast('ok', `Чат «${chatTitle}» добавлен в исключения`);
      await fetchChats();
    }
  };

  const handleIncludeChat = async (chatId: string) => {
    const res = await apiFetch(`/api/chats/exclude/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      showToast('ok', 'Чат возвращён в отслеживание');
      await fetchChats();
    }
  };

  const handleDisconnect = async () => {
    const res = await apiFetch('/api/userbot/disconnect', { method: 'POST' });
    const data = (await res.json()) as { status?: UserbotStatus; config?: MaskedConfig };
    if (data.status) setUserbot(data.status);
    if (data.config) setConfig(data.config);
    showToast('ok', 'Старая MTProto-сессия отключена');
  };

  const handleSaveBot = async (payload: { botToken: string; notifyChatId: string }) => {
    const res = await apiFetch('/api/config/bot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { config?: MaskedConfig; error?: string };
    if (!res.ok) {
      showToast('err', data.error || 'Не удалось сохранить настройки бота');
      return;
    }
    if (data.config) setConfig(data.config);
    showToast('ok', 'Настройки бота sveoSAVE сохранены');
  };

  const handleTestBot = async (payload: { botToken: string; notifyChatId: string }) => {
    const res = await apiFetch('/api/config/bot/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      botUsername?: string;
      config?: MaskedConfig;
      error?: string;
    };
    if (!res.ok) {
      showToast('err', data.error || 'Ошибка проверки бота');
      return;
    }
    if (data.config) setConfig(data.config);
    showToast('ok', `Тестовое сообщение отправлено через ${data.botUsername || 'sveoSAVE'}`);
  };

  const handleSaveMiniApp = async (payload: { miniAppUrl: string; enabled: boolean }) => {
    const res = await apiFetch('/api/config/mini-app', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { ok?: boolean; config?: MaskedConfig; error?: string };
    if (!res.ok) {
      showToast('err', data.error || 'Не удалось настроить Mini App в боте');
      return;
    }
    if (data.config) setConfig(data.config);
    showToast(
      'ok',
      payload.enabled
        ? 'Кнопка Mini App установлена в боте sveoSAVE'
        : 'Кнопка Mini App отключена'
    );
  };

  if (!authToken) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-7 space-y-6">
          <div className="space-y-2 border-b border-slate-200 pb-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xl font-bold tracking-tight text-slate-900 font-display">
                sveoSAVE
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <ShieldCheck className="w-4 h-4 text-sky-600" />
                Личный доступ
              </span>
            </div>
            <p className="text-sm text-slate-600">
              Войдите по вашему Telegram Chat ID. Сессия, архив сообщений и события полностью изолированы для каждого аккаунта.
            </p>
          </div>

          {loginError && (
            <div className="px-3.5 py-2.5 rounded-md border border-red-200 bg-red-50 text-xs font-medium text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{loginError}</span>
            </div>
          )}

          {loginStep === 'chat_id' ? (
            <form onSubmit={(e) => void handleRequestLoginCode(e)} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Ваш Telegram Chat ID
                </label>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  value={loginChatId}
                  onChange={(e) => setLoginChatId(e.target.value)}
                  placeholder="Например: 8818749854"
                  className="w-full px-3 py-2.5 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
                />
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs text-slate-600 space-y-1">
                <p className="font-semibold text-slate-700 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                  Как узнать свой Chat ID?
                </p>
                <p>
                  Откройте{' '}
                  <span className="font-mono text-slate-800">
                    {publicBotUsername || '@XsveoX_official_bot'}
                  </span>{' '}
                  в Telegram и отправьте <span className="font-mono">/start</span> — бот сразу покажет ваш ID.
                </p>
              </div>

              <button
                type="submit"
                disabled={loginBusy}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {loginBusy ? 'Отправка кода...' : 'Получить код в Telegram'}
              </button>
            </form>
          ) : (
            <form onSubmit={(e) => void handleVerifyLoginCode(e)} className="space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 text-xs text-slate-600">
                Одноразовый 6-значный код отправлен в личный диалог с{' '}
                <span className="font-mono font-semibold text-slate-800">
                  {publicBotUsername || 'ботом sveoSAVE'}
                </span>{' '}
                для ID <span className="font-mono font-semibold text-slate-800">{loginChatId}</span>.
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Код из Telegram
                </label>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  autoFocus
                  value={loginCode}
                  onChange={(e) => setLoginCode(e.target.value)}
                  placeholder="6 цифр"
                  className="w-full px-3 py-2.5 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={loginBusy}
                  className="flex-1 px-4 py-2.5 text-xs font-semibold text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {loginBusy ? 'Проверка...' : 'Войти в кабинет'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoginStep('chat_id');
                    setLoginCode('');
                    setLoginError(null);
                  }}
                  className="px-3.5 py-2.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 transition-colors cursor-pointer"
                >
                  Другой ID
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: NavTab; label: string; icon: typeof Activity; count?: number }> = [
    { id: 'events', label: 'Лента событий', icon: Activity, count: stats.totalEvents },
    { id: 'archive', label: 'Архив (14 дней)', icon: Database, count: stats.totalMessages },
    { id: 'chats', label: 'Чаты и фильтры', icon: SlidersHorizontal },
    { id: 'setup', label: 'Подключение и бот', icon: Settings },
  ];

  const userbotConnected = userbot.authState === 'connected';
  const botConfigured = config.hasBotToken && Boolean(config.ownerId || authOwnerId);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar (260px) */}
      <aside className="hidden lg:flex lg:w-[260px] lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200">
        <div className="h-16 px-6 flex items-center justify-between border-b border-slate-200">
          <span className="text-lg font-bold tracking-tight text-slate-900 font-display whitespace-nowrap shrink-0">
            sveoSAVE
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-400">
            #{authOwnerId}
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-50 text-sky-700'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span className="text-xs font-mono tabular-nums text-slate-400 ml-2">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Режим:</span>
            <span className={`font-medium ${userbotConnected ? 'text-emerald-700' : 'text-slate-700'}`}>
              {userbot.mode === 'business'
                ? 'Автоматизация чатов'
                : userbotConnected
                ? 'MTProto-сессия'
                : 'Не подключён'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Бот свеоSAVE:</span>
            <span className={`font-medium ${botConfigured ? 'text-emerald-700' : 'text-slate-700'}`}>
              {botConfigured ? 'Готов' : 'Не настроен'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500">Окно SQLite:</span>
            <span className="font-mono tabular-nums text-slate-700">
              {stats.retentionDays} дн.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleWebLogout()}
            className="w-full mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-md hover:bg-slate-200 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Сменить аккаунт
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-full bg-white h-full flex flex-col border-r border-slate-200 z-50">
            <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold tracking-tight text-slate-900 font-display">
                sveoSAVE
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900"
                aria-label="Закрыть меню"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-md ${
                      active ? 'bg-sky-50 text-sky-700' : 'text-slate-600'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </span>
                    {typeof item.count === 'number' && (
                      <span className="text-xs font-mono tabular-nums text-slate-400">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  void handleWebLogout();
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-md"
              >
                <LogOut className="w-3.5 h-3.5" />
                Сменить аккаунт (#{authOwnerId})
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-[260px] flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 text-slate-600 hover:text-slate-900"
              aria-label="Открыть меню"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-semibold text-slate-500 whitespace-nowrap shrink-0">
                sveoSAVE
              </span>
              <span className="text-slate-300" aria-hidden="true">/</span>
              <h1 className="font-semibold text-slate-900 truncate">
                {TAB_LABELS[activeTab]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('setup')}
              className="px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {userbotConnected ? 'Настройки подключения' : 'Подключить Telegram'}
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1240px] w-full mx-auto">
          {toast && (
            <div
              role="status"
              className={`mb-5 px-4 py-3 rounded-md border text-xs font-medium flex items-center justify-between gap-3 ${
                toast.kind === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <span className="flex items-center gap-2">
                {toast.kind === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                {toast.text}
              </span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-current opacity-70 hover:opacity-100 cursor-pointer"
                aria-label="Скрыть уведомление"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {activeTab === 'events' && (
            <EventFeedView
              events={events}
              loading={loadingEvents}
              onSimulate={handleSimulate}
              simulating={simulating}
              onGoToSetup={() => setActiveTab('setup')}
            />
          )}

          {activeTab === 'archive' && (
            <ArchiveView
              messages={messages}
              stats={stats}
              loading={loadingArchive}
              onRefresh={(filters) => void fetchMessages(filters)}
              onPurgeExpired={handlePurgeExpired}
              onSeedExpired={handleSeedExpired}
              purging={purging}
            />
          )}

          {activeTab === 'chats' && (
            <ChatsFiltersView
              config={config}
              chats={chats}
              excluded={excluded}
              onSaveFilters={handleSaveFilters}
              onExcludeChat={handleExcludeChat}
              onIncludeChat={handleIncludeChat}
            />
          )}

          {activeTab === 'setup' && (
            <SetupView
              config={config}
              userbot={userbot}
              onRefreshStatus={fetchStatus}
              onDisconnect={handleDisconnect}
              onSaveBot={handleSaveBot}
              onTestBot={handleTestBot}
              onSaveMiniApp={handleSaveMiniApp}
            />
          )}
        </main>
      </div>
    </div>
  );
}
