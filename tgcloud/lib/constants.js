export const MODES = Object.freeze({
  CAPTION: 'caption',
  MERGE: 'merge',
  SPOILER: 'spoiler',
});

export const BATCH_KINDS = Object.freeze({
  CAPTION: 'caption',
  MERGE: 'merge',
  SINGLE: 'single',
  SPOILER: 'spoiler',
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

export const SPOILER_MODE = Object.freeze({
  PRESERVE: 'preserve',
  ON: 'on',
  OFF: 'off',
});

export const MEDIA_FAMILIES = Object.freeze({
  VISUAL: 'visual',
  ANIMATION: 'animation',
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
  'spoiler',
  'done',
  'clear',
  'cancel',
  'status',
  'help',
]);
