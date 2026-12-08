import type { ChatType, MediaType } from '../types';

export function formatDateTime(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatShortTime(unixSec: number): string {
  const date = new Date(unixSec * 1000);
  const now = new Date();
  const isToday =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  if (isToday) {
    return date.toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

export function formatMediaType(mediaType: MediaType, mediaName?: string | null): string | null {
  if (mediaType === 'none') return null;
  const labels: Record<Exclude<MediaType, 'none'>, string> = {
    photo: 'Фото',
    voice: 'Голосовое',
    video_note: 'Видеосообщение',
    video: 'Видео',
    document: 'Документ',
    sticker: 'Стикер',
  };
  const base = labels[mediaType];
  return mediaName ? `${base}: ${mediaName}` : base;
}

export function formatChatType(chatType: ChatType): string {
  return chatType === 'group' ? 'Группа' : 'Личный чат';
}

export interface DiffSegment {
  type: 'same' | 'removed' | 'added';
  text: string;
}

export function computeWordDiff(oldText: string, newText: string): DiffSegment[] {
  const oldTokens = oldText.split(/(\s+)/);
  const newTokens = newText.split(/(\s+)/);

  const m = oldTokens.length;
  const n = newTokens.length;

  // Fallback for very long texts to keep UI instant
  if (m * n > 25000) {
    return [
      { type: 'removed', text: oldText },
      { type: 'added', text: newText },
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldTokens[i] === newTokens[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: DiffSegment[] = [];
  let i = 0;
  let j = 0;

  while (i < m && j < n) {
    if (oldTokens[i] === newTokens[j]) {
      pushSegment(result, 'same', oldTokens[i]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushSegment(result, 'removed', oldTokens[i]);
      i += 1;
    } else {
      pushSegment(result, 'added', newTokens[j]);
      j += 1;
    }
  }

  while (i < m) {
    pushSegment(result, 'removed', oldTokens[i]);
    i += 1;
  }
  while (j < n) {
    pushSegment(result, 'added', newTokens[j]);
    j += 1;
  }

  return result;
}

function pushSegment(arr: DiffSegment[], type: DiffSegment['type'], text: string): void {
  const prev = arr[arr.length - 1];
  if (prev && prev.type === type) {
    prev.text += text;
  } else {
    arr.push({ type, text });
  }
}
