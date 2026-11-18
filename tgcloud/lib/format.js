import { KNOWN_COMMANDS } from './constants.js';

const HTML_ESCAPE_RE = /[&<>"]/g;
const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function truncateText(text, maxLength) {
  const str = String(text ?? '');
  if (str.length <= maxLength) return str;
  if (maxLength <= 1) return str.slice(0, maxLength);
  return `${str.slice(0, maxLength - 1)}…`;
}

export function pluralizeRu(count, [one, few, many]) {
  const abs = Math.abs(count) % 100;
  const mod10 = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (mod10 > 1 && mod10 < 5) return few;
  if (mod10 === 1) return one;
  return many;
}

export function summarizeMediaItems(items) {
  const counts = {
    photo: 0,
    video: 0,
    live_photo: 0,
    animation: 0,
    document: 0,
    audio: 0,
  };

  for (const item of items) {
    if (Object.prototype.hasOwnProperty.call(counts, item.mediaType)) {
      counts[item.mediaType] += 1;
    }
  }

  const parts = [];
  if (counts.photo > 0) parts.push(`${counts.photo} фото`);
  if (counts.video > 0) parts.push(`${counts.video} видео`);
  if (counts.live_photo > 0) parts.push(`${counts.live_photo} Live Photo`);
  if (counts.animation > 0) parts.push(`${counts.animation} GIF`);
  if (counts.document > 0) {
    parts.push(`${counts.document} ${pluralizeRu(counts.document, ['документ', 'документа', 'документов'])}`);
  }
  if (counts.audio > 0) parts.push(`${counts.audio} аудио`);

  return parts.length > 0 ? parts.join(', ') : 'нет файлов';
}

export function formatCaptionPreview(caption, maxLength = 140) {
  if (!caption) return '<i>отсутствует</i>';
  const normalized = String(caption).replace(/\s+/g, ' ').trim();
  if (!normalized) return '<i>отсутствует</i>';
  return `«${escapeHtml(truncateText(normalized, maxLength))}»`;
}

export function formatFamilyLabel(family) {
  switch (family) {
    case 'visual':
      return 'фото/видео';
    case 'animation':
      return 'GIF';
    case 'document':
      return 'документы';
    case 'audio':
      return 'аудио';
    default:
      return 'медиа';
  }
}

export function extractCommand(message) {
  const text = message?.text;
  if (typeof text !== 'string' || !text.startsWith('/')) return null;

  const firstEntity = Array.isArray(message.entities)
    ? message.entities.find((e) => e.type === 'bot_command' && e.offset === 0)
    : null;

  const rawToken = firstEntity
    ? text.slice(0, firstEntity.length)
    : text.split(/\s+/, 1)[0];

  const match = /^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?$/.exec(rawToken);
  if (!match) return null;

  const name = match[1].toLowerCase();
  if (!KNOWN_COMMANDS.has(name)) return null;

  const args = text.slice(rawToken.length).trim();
  return { name, args };
}
