import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  FilePenLine,
  MessageSquarePlus,
  Paperclip,
  Search,
  Send,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import type { AuditEventRecord, ChatType } from '../types';
import {
  computeWordDiff,
  formatChatType,
  formatDateTime,
  formatMediaType,
  formatShortTime,
} from '../utils/format';

interface EventFeedViewProps {
  events: AuditEventRecord[];
  loading: boolean;
  onSimulate: (action: 'seed_dialog' | 'edit_latest' | 'delete_latest') => Promise<void>;
  simulating: boolean;
  onGoToSetup: () => void;
}

export function EventFeedView({
  events,
  loading,
  onSimulate,
  simulating,
  onGoToSetup,
}: EventFeedViewProps) {
  const [typeFilter, setTypeFilter] = useState<'all' | 'deleted' | 'edited'>('all');
  const [chatFilter, setChatFilter] = useState<'all' | ChatType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((evt) => {
      if (typeFilter !== 'all' && evt.eventType !== typeFilter) return false;
      if (chatFilter !== 'all' && evt.chatType !== chatFilter) return false;
      if (!q) return true;
      return (
        evt.chatTitle.toLowerCase().includes(q) ||
        evt.authorName.toLowerCase().includes(q) ||
        evt.oldContent.toLowerCase().includes(q) ||
        (evt.newContent ?? '').toLowerCase().includes(q) ||
        String(evt.tgMessageId).includes(q)
      );
    });
  }, [events, typeFilter, chatFilter, searchQuery]);

  const activeEvent = useMemo(() => {
    if (filtered.length === 0) return null;
    const found = filtered.find((e) => e.id === selectedId);
    return found ?? filtered[0];
  }, [filtered, selectedId]);

  const diffSegments = useMemo(() => {
    if (!activeEvent || activeEvent.eventType !== 'edited') return [];
    return computeWordDiff(activeEvent.oldContent, activeEvent.newContent ?? '');
  }, [activeEvent]);

  return (
    <div className="flex flex-col gap-5">
      {/* Sandbox & Quick Simulation Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">
            Проверка работы архива и уведомлений
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            События записываются в локальную SQLite-базу и при настроенном боте сразу отправляются в Telegram.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={simulating}
            onClick={() => void onSimulate('seed_dialog')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <MessageSquarePlus className="w-3.5 h-3.5 text-sky-600" />
            Новое сообщение
          </button>
          <button
            type="button"
            disabled={simulating}
            onClick={() => void onSimulate('edit_latest')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FilePenLine className="w-3.5 h-3.5 text-amber-600" />
            Изменить последнее
          </button>
          <button
            type="button"
            disabled={simulating}
            onClick={() => void onSimulate('delete_latest')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Удалить последнее
          </button>
        </div>
      </div>

      {/* Filters Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setTypeFilter('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                typeFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Все события
            </button>
            <button
              type="button"
              onClick={() => setTypeFilter('deleted')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                typeFilter === 'deleted'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Удалённые
            </button>
            <button
              type="button"
              onClick={() => setTypeFilter('edited')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                typeFilter === 'edited'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Изменённые
            </button>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setChatFilter('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                chatFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Все чаты
            </button>
            <button
              type="button"
              onClick={() => setChatFilter('private')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                chatFilter === 'private'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Личные
            </button>
            <button
              type="button"
              onClick={() => setChatFilter('group')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                chatFilter === 'group'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Группы
            </button>
          </div>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Поиск по тексту, автору или ID..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
          />
        </div>
      </div>

      {/* Main Master-Detail Workspace */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-3">
            {[1, 2, 3, 4].map((idx) => (
              <div key={idx} className="h-20 bg-slate-100 rounded-md animate-pulse" />
            ))}
          </div>
          <div className="lg:col-span-7 h-64 bg-slate-100 rounded-md animate-pulse" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg px-6 py-14 text-center">
          <p className="text-base font-semibold text-slate-900">
            {events.length === 0
              ? 'Зафиксированных удалений и правок пока нет'
              : 'По выбранным фильтрам ничего не найдено'}
          </p>
          <p className="text-sm text-slate-500 max-w-md mx-auto mt-2">
            {events.length === 0
              ? 'Подключите ваш аккаунт Telegram или создайте тестовую цепочку сообщений кнопками выше, чтобы проверить восстановление и diff.'
              : 'Попробуйте сбросить строку поиска или переключить фильтр событий.'}
          </p>
          {events.length === 0 && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={onGoToSetup}
                className="px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-md hover:bg-sky-700 transition-colors cursor-pointer"
              >
                Настроить подключение
              </button>
              <button
                type="button"
                disabled={simulating}
                onClick={() => void onSimulate('seed_dialog')}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 transition-colors cursor-pointer"
              >
                Добавить тестовое сообщение
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* Left Event List */}
          <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-slate-200 divide-y divide-slate-200 max-h-[640px] overflow-y-auto">
            {filtered.map((evt) => {
              const isSelected = activeEvent?.id === evt.id;
              const isDeleted = evt.eventType === 'deleted';
              const mediaLabel = formatMediaType(evt.mediaType, evt.mediaName);

              return (
                <button
                  key={evt.id}
                  type="button"
                  onClick={() => setSelectedId(evt.id)}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                    isSelected ? 'bg-sky-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                        isDeleted ? 'text-red-600' : 'text-amber-600'
                      }`}
                    >
                      {isDeleted ? (
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <FilePenLine className="w-3.5 h-3.5 shrink-0" />
                      )}
                      {isDeleted ? 'Удалено' : 'Изменено'}
                    </span>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      {formatShortTime(evt.occurredAt)}
                    </span>
                  </div>

                  <p className="text-sm font-semibold text-slate-900 mt-1 truncate">
                    {evt.chatTitle}
                  </p>

                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                    <span>{evt.authorName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatChatType(evt.chatType)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">#{evt.tgMessageId}</span>
                    {mediaLabel && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{mediaLabel}</span>
                      </>
                    )}
                  </div>

                  <p className="text-xs text-slate-600 mt-1.5 line-clamp-2">
                    {evt.oldContent || '(без текста, только вложение)'}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Right Diff & Recovery Inspector */}
          {activeEvent && (
            <div className="lg:col-span-7 p-6 flex flex-col gap-5">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    {activeEvent.eventType === 'deleted' ? (
                      <span className="inline-flex items-center gap-1.5 text-red-600">
                        <Trash2 className="w-4 h-4" />
                        Восстановленное сообщение
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-amber-600">
                        <FilePenLine className="w-4 h-4" />
                        История редактирования
                      </span>
                    )}
                  </div>
                  <h3 className="text-lg font-bold text-slate-900 mt-1">
                    {activeEvent.chatTitle}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                    <span>Автор: {activeEvent.authorName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatChatType(activeEvent.chatType)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">ID #{activeEvent.tgMessageId}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatDateTime(activeEvent.occurredAt)}
                    </span>
                  </div>
                </div>

                <div className="text-right">
                  {activeEvent.botNotified ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                      <CheckCircle2 className="w-4 h-4" />
                      Отправлено в sveoSAVE
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
                      <AlertCircle className="w-4 h-4 text-amber-600" />
                      {activeEvent.botError || 'Не отправлено в бота'}
                    </span>
                  )}
                </div>
              </div>

              {/* Media Metadata Line */}
              {activeEvent.mediaType !== 'none' && (
                <div className="flex items-center gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
                  <Paperclip className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>
                    Вложение: <strong className="font-medium">{formatMediaType(activeEvent.mediaType, activeEvent.mediaName)}</strong>
                  </span>
                </div>
              )}

              {/* Content / Diff */}
              {activeEvent.eventType === 'deleted' ? (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-500">
                    Оригинальный текст из архива SQLite
                  </p>
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-md text-sm text-slate-900 whitespace-pre-wrap leading-relaxed">
                    {activeEvent.oldContent || 'Текст отсутствовал (в сообщении было только вложение).'}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <p className="text-xs font-semibold text-slate-500 mb-1.5">
                      Наглядное сравнение изменений
                    </p>
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-md text-sm leading-relaxed whitespace-pre-wrap">
                      {diffSegments.map((seg, idx) => {
                        if (seg.type === 'removed') {
                          return (
                            <span
                              key={idx}
                              className="bg-red-100 text-red-800 line-through px-0.5 rounded-xs"
                            >
                              {seg.text}
                            </span>
                          );
                        }
                        if (seg.type === 'added') {
                          return (
                            <span
                              key={idx}
                              className="bg-emerald-100 text-emerald-900 font-medium px-0.5 rounded-xs"
                            >
                              {seg.text}
                            </span>
                          );
                        }
                        return <span key={idx}>{seg.text}</span>;
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
                    <div>
                      <p className="text-xs font-semibold text-red-700 mb-1">Было</p>
                      <div className="p-3 bg-white border border-slate-200 rounded-md text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                        {activeEvent.oldContent || '(пусто)'}
                      </div>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-emerald-700 mb-1">Стало</p>
                      <div className="p-3 bg-white border border-slate-200 rounded-md text-xs text-slate-900 whitespace-pre-wrap leading-relaxed">
                        {activeEvent.newContent || '(пусто)'}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Preview of exact Bot message */}
              <div className="pt-4 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <Send className="w-3.5 h-3.5" />
                  Зафиксировано в локальной БД SQLite
                </span>
                {!activeEvent.botNotified && (
                  <button
                    type="button"
                    onClick={onGoToSetup}
                    className="text-sky-600 hover:text-sky-700 font-medium cursor-pointer"
                  >
                    Подключить бота sveoSAVE →
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
