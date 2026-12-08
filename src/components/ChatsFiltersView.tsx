import { useState } from 'react';
import { Ban, Check, Plus, RotateCcw } from 'lucide-react';
import type { ChatSummary, ExcludedChat, MaskedConfig } from '../types';
import { formatChatType, formatDateTime } from '../utils/format';

interface ChatsFiltersViewProps {
  config: MaskedConfig;
  chats: ChatSummary[];
  excluded: ExcludedChat[];
  onSaveFilters: (filters: {
    retentionDays: number;
    trackPrivate: boolean;
    trackGroups: boolean;
    maxGroupMembers: number;
  }) => Promise<void>;
  onExcludeChat: (chatId: string, chatTitle: string, chatType: 'private' | 'group') => Promise<void>;
  onIncludeChat: (chatId: string) => Promise<void>;
}

export function ChatsFiltersView({
  config,
  chats,
  excluded,
  onSaveFilters,
  onExcludeChat,
  onIncludeChat,
}: ChatsFiltersViewProps) {
  const [retentionDays, setRetentionDays] = useState(config.retentionDays);
  const [trackPrivate, setTrackPrivate] = useState(config.trackPrivate);
  const [trackGroups, setTrackGroups] = useState(config.trackGroups);
  const [maxGroupMembers, setMaxGroupMembers] = useState(config.maxGroupMembers);
  const [saving, setSaving] = useState(false);

  const [manualChatId, setManualChatId] = useState('');
  const [manualChatTitle, setManualChatTitle] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveFilters({
        retentionDays,
        trackPrivate,
        trackGroups,
        maxGroupMembers,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleManualExclude = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualChatId.trim()) return;
    await onExcludeChat(
      manualChatId.trim(),
      manualChatTitle.trim() || `Чат ${manualChatId.trim()}`,
      'private'
    );
    setManualChatId('');
    setManualChatTitle('');
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Scope & Retention Settings */}
      <form
        onSubmit={(e) => void handleSave(e)}
        className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 flex flex-col gap-5 h-fit"
      >
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Область отслеживания и хранение
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Каналы и крупные супергруппы игнорируются автоматически для чистоты 14-дневного архива.
          </p>
        </div>

        <div className="space-y-3 border-t border-slate-200 pt-4">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={trackPrivate}
              onChange={(e) => setTrackPrivate(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-600"
            />
            <div>
              <span className="block text-sm font-medium text-slate-900">
                Личные чаты (ЛС)
              </span>
              <span className="block text-xs text-slate-500">
                Сохранять входящие и исходящие диалоги с людьми (боты исключаются).
              </span>
            </div>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={trackGroups}
              onChange={(e) => setTrackGroups(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-600"
            />
            <div>
              <span className="block text-sm font-medium text-slate-900">
                Малые группы (строго &lt; 50 участников)
              </span>
              <span className="block text-xs text-slate-500">
                Группы от 50 участников и более, а также каналы игнорируются автоматически.
              </span>
            </div>
          </label>
        </div>

        <div className="space-y-4 border-t border-slate-200 pt-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Лимит участников для групп (макс. 49)
            </label>
            <input
              type="number"
              min={2}
              max={49}
              value={Math.min(49, maxGroupMembers)}
              onChange={(e) => setMaxGroupMembers(Math.min(49, Math.max(2, Number(e.target.value) || 49)))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
            />
            <p className="text-xs text-slate-500 mt-1">
              Сохраняются только группы, где строго меньше 50 человек (текущий порог: до {Math.min(49, maxGroupMembers)}).
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Срок хранения истории в SQLite (дней)
            </label>
            <input
              type="number"
              min={1}
              max={30}
              value={retentionDays}
              onChange={(e) => setRetentionDays(Number(e.target.value) || 14)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
            />
            <p className="text-xs text-slate-500 mt-1">
              По умолчанию 14 дней. Старые сообщения удаляются автоматически.
            </p>
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 cursor-pointer"
        >
          <Check className="w-3.5 h-3.5" />
          {saving ? 'Сохранение...' : 'Сохранить фильтры'}
        </button>
      </form>

      {/* Active Chats & Exclusions */}
      <div className="lg:col-span-7 flex flex-col gap-5">
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-base font-bold text-slate-900">
              Активные чаты в архиве
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Вы можете исключить любой чат, чтобы sveoSAVE перестал сохранять его сообщения.
            </p>
          </div>

          {chats.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-slate-500">
              Пока нет записанных чатов.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {chats.map((chat) => (
                <div
                  key={chat.chatId}
                  className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-slate-50"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {chat.chatTitle}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                      <span>{formatChatType(chat.chatType)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{chat.messageCount} сообщ.</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">правок: {chat.editedCount}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">удалений: {chat.deletedCount}</span>
                    </div>
                  </div>

                  {chat.isExcluded ? (
                    <button
                      type="button"
                      onClick={() => void onIncludeChat(chat.chatId)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Вернуть
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void onExcludeChat(chat.chatId, chat.chatTitle, chat.chatType)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Ban className="w-3.5 h-3.5 text-slate-500" />
                      Исключить
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Manual Exclusion List */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Список исключений по ID</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Сообщения из этих чатов не сохраняются в SQLite и не вызывают уведомлений.
            </p>
          </div>

          <form onSubmit={(e) => void handleManualExclude(e)} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={manualChatId}
              onChange={(e) => setManualChatId(e.target.value)}
              placeholder="Chat ID (например, 123456789)"
              className="flex-1 min-w-[160px] px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            />
            <input
              type="text"
              value={manualChatTitle}
              onChange={(e) => setManualChatTitle(e.target.value)}
              placeholder="Название (необязательно)"
              className="flex-1 min-w-[160px] px-3 py-2 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Добавить
            </button>
          </form>

          {excluded.length > 0 && (
            <div className="divide-y divide-slate-200 border-t border-slate-200 pt-2">
              {excluded.map((item) => (
                <div key={item.chatId} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <span className="font-semibold text-slate-900">{item.chatTitle}</span>
                    <span className="text-slate-500 ml-2 font-mono tabular-nums">
                      ID {item.chatId} · {formatDateTime(item.addedAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onIncludeChat(item.chatId)}
                    className="text-sky-600 hover:text-sky-700 font-medium cursor-pointer"
                  >
                    Удалить из списка
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
