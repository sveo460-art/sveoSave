import { useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
  Database,
  Eraser,
  Search,
  Trash2,
} from 'lucide-react';
import type { ArchivedMessage, ChatType, MediaType, RetentionStats } from '../types';
import {
  formatBytes,
  formatChatType,
  formatDateTime,
  formatMediaType,
} from '../utils/format';

interface ArchiveViewProps {
  messages: ArchivedMessage[];
  stats: RetentionStats;
  loading: boolean;
  onRefresh: (filters: {
    chatType: 'all' | ChatType;
    mediaType: 'all' | MediaType;
    deletedOnly: boolean;
    query: string;
  }) => void;
  onPurgeExpired: () => Promise<void>;
  onSeedExpired: () => Promise<void>;
  purging: boolean;
}

export function ArchiveView({
  messages,
  stats,
  loading,
  onRefresh,
  onPurgeExpired,
  onSeedExpired,
  purging,
}: ArchiveViewProps) {
  const [chatType, setChatType] = useState<'all' | ChatType>('all');
  const [mediaType, setMediaType] = useState<'all' | MediaType>('all');
  const [deletedOnly, setDeletedOnly] = useState(false);
  const [query, setQuery] = useState('');

  const applyFilter = (next: {
    chatType?: 'all' | ChatType;
    mediaType?: 'all' | MediaType;
    deletedOnly?: boolean;
    query?: string;
  }) => {
    const merged = {
      chatType: next.chatType ?? chatType,
      mediaType: next.mediaType ?? mediaType,
      deletedOnly: next.deletedOnly ?? deletedOnly,
      query: next.query ?? query,
    };
    if (next.chatType !== undefined) setChatType(next.chatType);
    if (next.mediaType !== undefined) setMediaType(next.mediaType);
    if (next.deletedOnly !== undefined) setDeletedOnly(next.deletedOnly);
    if (next.query !== undefined) setQuery(next.query);
    onRefresh(merged);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Retention Overview Strip */}
      <div className="bg-white border border-slate-200 rounded-lg grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Сообщений в архиве</p>
          <p className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {stats.totalMessages}
          </p>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            Активных: {stats.activeMessages}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Помечено удалёнными</p>
          <p className="text-xl font-bold font-mono tabular-nums text-red-600 mt-1">
            {stats.deletedMessages}
          </p>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            Правок: {stats.editedEvents}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Срок хранения SQLite</p>
          <p className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {stats.retentionDays} дн.
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Автоочистка каждый час</p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-500">Размер локальной БД</p>
          <p className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {formatBytes(stats.dbSizeBytes)}
          </p>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {stats.oldestRecordAt
              ? `С ${new Date(stats.oldestRecordAt * 1000).toLocaleDateString('ru-RU')}`
              : 'База пуста'}
          </p>
        </div>
      </div>

      {/* Controls & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['all', 'private', 'group'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => applyFilter({ chatType: t })}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  chatType === t
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t === 'all' ? 'Все чаты' : t === 'private' ? 'Личные' : 'Группы'}
              </button>
            ))}
          </div>

          <select
            value={mediaType}
            onChange={(e) => applyFilter({ mediaType: e.target.value as 'all' | MediaType })}
            aria-label="Фильтр по вложению"
            className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
          >
            <option value="all">Все типы контента</option>
            <option value="none">Только текст</option>
            <option value="photo">Фото</option>
            <option value="voice">Голосовые</option>
            <option value="video_note">Видеосообщения</option>
            <option value="video">Видео</option>
            <option value="document">Документы</option>
            <option value="sticker">Стикеры</option>
          </select>

          <button
            type="button"
            onClick={() => applyFilter({ deletedOnly: !deletedOnly })}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              deletedOnly
                ? 'bg-red-50 border-red-200 text-red-700'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            Только удалённые
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => applyFilter({ query: e.target.value })}
              placeholder="Поиск по архиву..."
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
            />
          </div>

          <button
            type="button"
            disabled={purging}
            onClick={() => void onSeedExpired()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Добавить тестовую запись возрастом 16 дней для проверки очистки"
          >
            <Clock className="w-3.5 h-3.5 text-slate-500" />
            Тест &gt;14 дн.
          </button>

          <button
            type="button"
            disabled={purging}
            onClick={() => void onPurgeExpired()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Eraser className="w-3.5 h-3.5" />
            Очистить старше {stats.retentionDays} дн.
          </button>
        </div>
      </div>

      {/* Dense SQLite Archive Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-2.5">
            {[1, 2, 3, 4, 5].map((row) => (
              <div key={row} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <Database className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm font-semibold text-slate-900">
              Записи в архиве не найдены
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Новые входящие и исходящие сообщения из личных чатов и групп появятся здесь автоматически.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-2.5 px-4 whitespace-nowrap">ID</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Чат и автор</th>
                  <th className="py-2.5 px-4">Текст / Подпись</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Статус</th>
                  <th className="py-2.5 px-4 whitespace-nowrap text-right">Дата</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {messages.map((msg) => {
                  const mediaLabel = formatMediaType(msg.mediaType, msg.mediaName);
                  return (
                    <tr
                      key={msg.id}
                      className={`hover:bg-slate-50 transition-colors ${
                        msg.isDeleted ? 'bg-red-50/30' : ''
                      }`}
                    >
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap align-top">
                        #{msg.tgMessageId}
                      </td>
                      <td className="py-2.5 px-4 align-top whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          {msg.direction === 'incoming' ? (
                            <ArrowDownLeft className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                          ) : (
                            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span className="max-w-[180px] truncate">{msg.chatTitle}</span>
                        </div>
                        <div className="text-slate-500 mt-0.5 flex items-center gap-1">
                          <span className="max-w-[140px] truncate">{msg.senderName}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatChatType(msg.chatType)}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-4 align-top max-w-md">
                        <p className="text-slate-800 whitespace-pre-wrap break-words line-clamp-3">
                          {msg.content || '(без текста)'}
                        </p>
                        {mediaLabel && (
                          <p className="text-slate-500 mt-0.5">
                            Вложение: {mediaLabel}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 px-4 align-top whitespace-nowrap">
                        {msg.isDeleted ? (
                          <span className="font-medium text-red-600">Удалено</span>
                        ) : msg.editedAt ? (
                          <span className="font-medium text-amber-600">Изменено</span>
                        ) : (
                          <span className="text-slate-500">В архиве</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 align-top whitespace-nowrap text-right font-mono tabular-nums text-slate-500">
                        {formatDateTime(msg.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
