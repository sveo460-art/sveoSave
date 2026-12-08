import { useEffect, useState } from 'react';
import {
  AppWindow,
  Bot,
  BriefcaseBusiness,
  Check,
  CheckCircle2,
  Copy,
  LogOut,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type { MaskedConfig, UserbotStatus } from '../types';

interface SetupViewProps {
  config: MaskedConfig;
  userbot: UserbotStatus;
  onRefreshStatus: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  onSaveBot: (payload: { botToken: string; notifyChatId: string }) => Promise<void>;
  onTestBot: (payload: { botToken: string; notifyChatId: string }) => Promise<void>;
  onSaveMiniApp: (payload: { miniAppUrl: string; enabled: boolean }) => Promise<void>;
}

export function SetupView({
  config,
  userbot,
  onRefreshStatus,
  onDisconnect,
  onSaveBot,
  onTestBot,
  onSaveMiniApp,
}: SetupViewProps) {
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [copiedBot, setCopiedBot] = useState(false);

  const [botToken, setBotToken] = useState('');
  const [notifyChatId, setNotifyChatId] = useState(config.notifyChatId ?? config.ownerId ?? '');
  const [botBusy, setBotBusy] = useState(false);
  const [editingBot, setEditingBot] = useState(false);

  const hasSavedBot = config.hasBotToken && Boolean(config.notifyChatId || config.ownerId);
  const canEditGlobalBot = Boolean(config.isAdmin) || !config.hasBotToken;
  const botHandle = config.botUsername || '@XsveoX_official_bot';

  const [miniAppUrl, setMiniAppUrl] = useState(
    config.miniAppUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  );
  const [miniAppBusy, setMiniAppBusy] = useState(false);

  useEffect(() => {
    const nextChatId = config.notifyChatId || config.ownerId;
    if (nextChatId && !notifyChatId) {
      setNotifyChatId(nextChatId);
    }
    if (config.miniAppUrl) {
      setMiniAppUrl(config.miniAppUrl);
    }
  }, [config.miniAppUrl, config.notifyChatId, config.ownerId, notifyChatId]);

  const handleCopyBot = async () => {
    try {
      await navigator.clipboard.writeText(botHandle);
      setCopiedBot(true);
      window.setTimeout(() => setCopiedBot(false), 2000);
    } catch {
      // Ignore clipboard failures in restricted iframes
    }
  };

  const handleRefresh = async () => {
    setRefreshBusy(true);
    try {
      await onRefreshStatus();
    } finally {
      setRefreshBusy(false);
    }
  };

  const handleSaveBot = async (e: React.FormEvent) => {
    e.preventDefault();
    setBotBusy(true);
    try {
      await onSaveBot({ botToken, notifyChatId });
      setBotToken('');
      setEditingBot(false);
    } finally {
      setBotBusy(false);
    }
  };

  const handleTestBot = async () => {
    setBotBusy(true);
    try {
      await onTestBot({ botToken, notifyChatId });
      setBotToken('');
    } finally {
      setBotBusy(false);
    }
  };

  const handleMiniAppToggle = async (enabled: boolean) => {
    setMiniAppBusy(true);
    try {
      await onSaveMiniApp({ miniAppUrl, enabled });
    } finally {
      setMiniAppBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Column 1: Telegram Business Chat Automation */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col gap-5">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <div className="flex items-center gap-2">
                <BriefcaseBusiness className="w-4 h-4 text-sky-600" />
                <h2 className="text-base font-bold text-slate-900">
                  1. Подключение через «Автоматизацию чатов»
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Официальный режим Telegram Business — бот получает события ваших личных чатов без доступа к сессии и номеру телефона.
              </p>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-600 font-medium">Текущий статус:</span>
              {userbot.businessConnected ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Подключён ({userbot.accountLabel?.replace(/^💼\s*/, '') || 'Telegram Business'})
                </span>
              ) : userbot.mode === 'userbot' ? (
                <span className="font-semibold text-amber-700">
                  Активна старая MTProto-сессия ({userbot.accountLabel})
                </span>
              ) : (
                <span className="font-medium text-slate-600">Ожидает подключения в Telegram</span>
              )}
            </div>
            {userbot.errorMessage && (
              <p className="text-red-600 mt-2">{userbot.errorMessage}</p>
            )}
          </div>

          <div className="space-y-3 text-xs text-slate-700">
            <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
              <div className="min-w-0">
                <span className="text-slate-500 block text-[11px]">Имя бота для строки подключения:</span>
                <span className="font-mono font-semibold text-slate-900 text-sm">{botHandle}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyBot()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
              >
                {copiedBot ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedBot ? 'Скопировано' : 'Копировать'}
              </button>
            </div>

            <ol className="space-y-2 list-decimal list-inside text-slate-600 leading-relaxed">
              <li>
                Откройте в Telegram: <span className="font-semibold text-slate-800">Настройки → Telegram для бизнеса → Чат-боты</span> («Автоматизация чатов»).
              </li>
              <li>
                Вставьте <span className="font-mono text-slate-800">{botHandle}</span> в поле «Ссылка или @имя бота».
              </li>
              <li>
                Выберите <span className="font-semibold text-slate-800">«Все личные чаты, кроме...»</span> (или нужные чаты) и оставьте право на чтение сообщений.
              </li>
              <li>
                Сохраните настройки — архив и уведомления об удалениях и правках запустятся автоматически.
              </li>
            </ol>

            <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              Для работы «Автоматизации чатов» у аккаунта Telegram должна быть активна подписка Premium / Business, а у бота в @BotFather должен быть включён режим <span className="font-mono">Business Mode</span>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={refreshBusy}
              onClick={() => void handleRefresh()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshBusy ? 'animate-spin' : ''}`} />
              {refreshBusy ? 'Проверка...' : 'Проверить подключение'}
            </button>

            {userbot.mode === 'userbot' && (
              <button
                type="button"
                onClick={() => void onDisconnect()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-md hover:bg-red-100 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Отключить старую MTProto-сессию
              </button>
            )}
          </div>
        </div>

        {/* Column 2: sveoSAVE Notification Bot */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col gap-5">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <div className="flex items-center gap-2">
                <Bot className="w-4 h-4 text-sky-600" />
                <h2 className="text-base font-bold text-slate-900">
                  2. Бот уведомлений sveoSAVE
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Уведомления о ваших удалённых и изменённых сообщениях приходят только в ваш личный диалог с ботом.
              </p>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3 text-xs flex items-center justify-between gap-2">
            <span className="text-slate-600 font-medium">Состояние бота:</span>
            {hasSavedBot ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                <ShieldCheck className="w-3.5 h-3.5" />
                Активен {config.botUsername ? `(${config.botUsername})` : ''}
              </span>
            ) : (
              <span className="text-slate-600 font-medium">Не настроен</span>
            )}
          </div>

          {!canEditGlobalBot ? (
            <div className="space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-3 text-xs text-slate-600 space-y-1.5">
                <p>
                  Получатель уведомлений: <span className="font-mono font-semibold text-slate-800">{config.ownerId}</span>
                </p>
                <p>
                  Вы также можете управлять сессией, лентой и архивом прямо в диалоге с{' '}
                  <span className="font-mono text-slate-800">{config.botUsername || 'ботом'}</span>.
                </p>
              </div>
              <button
                type="button"
                disabled={botBusy}
                onClick={() => void handleTestBot()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {botBusy ? 'Отправка...' : 'Проверить доставку в мой чат'}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSaveBot(e)} className="space-y-4">
              {hasSavedBot && !editingBot ? (
                <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 text-xs">
                  <span className="text-slate-700 font-mono tabular-nums">
                    Токен {config.botTokenMasked} · Ваш Chat ID {config.ownerId}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingBot(true)}
                    className="text-sky-600 hover:text-sky-700 font-medium whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Изменить
                  </button>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Bot Token (от @BotFather)
                    </label>
                    <input
                      type="password"
                      value={botToken}
                      onChange={(e) => setBotToken(e.target.value)}
                      placeholder={
                        config.botTokenMasked
                          ? `Текущий: ${config.botTokenMasked} (оставьте пустым, чтобы не менять)`
                          : '1234567890:ABCdefGHIjklMNOpqrsTUVwxyz'
                      }
                      className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Telegram Chat ID администратора
                    </label>
                    <input
                      type="text"
                      value={notifyChatId}
                      onChange={(e) => setNotifyChatId(e.target.value)}
                      placeholder="Например: 123456789"
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
                    />
                  </div>
                </>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {(!hasSavedBot || editingBot) && (
                  <button
                    type="submit"
                    disabled={botBusy}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    Сохранить настройки
                  </button>
                )}
                <button
                  type="button"
                  disabled={botBusy}
                  onClick={() => void handleTestBot()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {botBusy ? 'Отправка...' : 'Проверить и отправить тест'}
                </button>
                {editingBot && hasSavedBot && (
                  <button
                    type="button"
                    onClick={() => setEditingBot(false)}
                    className="px-3 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-md hover:bg-slate-200 transition-colors cursor-pointer"
                  >
                    Скрыть
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Section 3: Admin-only Mini App Config */}
      {config.isAdmin && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col gap-5">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <div className="flex items-center gap-2">
                <AppWindow className="w-4 h-4 text-sky-600" />
                <h2 className="text-base font-bold text-slate-900">
                  3. Мини-приложение (Telegram Mini App) внутри бота
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Опциональная кнопка веб-панели в меню бота (требует доверенного SSL-сертификата без предупреждений WebView).
              </p>
            </div>
            <span className={`text-xs font-semibold ${config.miniAppEnabled ? 'text-emerald-700' : 'text-slate-500'}`}>
              {config.miniAppEnabled ? 'Включено в боте' : 'Выключено'}
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
            <div className="lg:col-span-8">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Публичный HTTPS-адрес веб-панели sveoSAVE
              </label>
              <input
                type="url"
                value={miniAppUrl}
                onChange={(e) => setMiniAppUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
              />
            </div>
            <div className="lg:col-span-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={miniAppBusy}
                onClick={() => void handleMiniAppToggle(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <AppWindow className="w-3.5 h-3.5" />
                {miniAppBusy ? 'Применение...' : 'Подключить Mini App'}
              </button>
              {config.miniAppEnabled && (
                <button
                  type="button"
                  disabled={miniAppBusy}
                  onClick={() => void handleMiniAppToggle(false)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Отключить
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
