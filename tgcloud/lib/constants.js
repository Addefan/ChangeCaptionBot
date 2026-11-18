export const MODES = Object.freeze({
  CAPTION: 'caption',
  MERGE: 'merge',
});

export const BATCH_KINDS = Object.freeze({
  CAPTION: 'caption',
  MERGE: 'merge',
  SINGLE: 'single',
});

export const BATCH_STATUS = Object.freeze({
  COLLECTING: 'collecting',
  SENDING: 'sending',
  SENT: 'sent',
  CANCELLED: 'cancelled',
  SUPERSEDED: 'superseded',
});

export const CAPTION_STATE = Object.freeze({
  UNSET: 'unset',
  CUSTOM: 'custom',
  CLEARED: 'cleared',
});

export const MEDIA_FAMILIES = Object.freeze({
  VISUAL: 'visual',
  DOCUMENT: 'document',
  AUDIO: 'audio',
});

export const MIN_ALBUM_ITEMS = 2;
export const MAX_ALBUM_ITEMS = 10;
export const MAX_CAPTION_LENGTH = 1024;

export const CONTROL_CLAIM_TTL_MS = 10_000;
export const PRUNE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const KNOWN_COMMANDS = new Set([
  'start',
  'caption',
  'merge',
  'done',
  'clear',
  'cancel',
  'status',
  'help',
]);
