import {
  BATCH_KINDS,
  CAPTION_STATE,
  MAX_ALBUM_ITEMS,
  MAX_CAPTION_LENGTH,
  MEDIA_FAMILIES,
  MIN_ALBUM_ITEMS,
  SPOILER_MODE,
} from './constants.js';

export function getOriginalCaptionFromItems(items) {
  for (const item of items) {
    if (typeof item.caption === 'string' && item.caption.length > 0) {
      return {
        caption: item.caption,
        captionEntities: Array.isArray(item.captionEntities) && item.captionEntities.length > 0
          ? item.captionEntities
          : null,
        showCaptionAboveMedia: Boolean(item.showCaptionAboveMedia),
      };
    }
  }
  return {
    caption: null,
    captionEntities: null,
    showCaptionAboveMedia: false,
  };
}

export function resolveEffectiveCaption(batch, items) {
  if (batch.captionState === CAPTION_STATE.CLEARED) {
    return {
      caption: null,
      captionEntities: null,
      showCaptionAboveMedia: false,
      source: 'cleared',
    };
  }

  if (batch.captionState === CAPTION_STATE.CUSTOM) {
    return {
      caption: batch.caption ?? null,
      captionEntities: Array.isArray(batch.captionEntities) && batch.captionEntities.length > 0
        ? batch.captionEntities
        : null,
      showCaptionAboveMedia: Boolean(batch.showCaptionAboveMedia),
      source: 'custom',
    };
  }

  if (batch.kind === BATCH_KINDS.MERGE || batch.kind === BATCH_KINDS.SPOILER) {
    const inherited = getOriginalCaptionFromItems(items);
    if (inherited.caption) {
      return {
        caption: inherited.caption,
        captionEntities: inherited.captionEntities,
        showCaptionAboveMedia: batch.captionAboveOverridden
          ? Boolean(batch.showCaptionAboveMedia)
          : inherited.showCaptionAboveMedia,
        source: 'inherited',
      };
    }
  }

  return {
    caption: null,
    captionEntities: null,
    showCaptionAboveMedia: Boolean(batch.showCaptionAboveMedia),
    source: 'none',
  };
}

export function resolveItemSpoiler(batch, item) {
  if (
    item.mediaFamily !== MEDIA_FAMILIES.VISUAL &&
    item.mediaFamily !== MEDIA_FAMILIES.ANIMATION
  ) {
    return false;
  }
  if (batch?.spoilerMode === SPOILER_MODE.ON) return true;
  if (batch?.spoilerMode === SPOILER_MODE.OFF) return false;
  return Boolean(item.hasSpoiler);
}

export function getBatchSpoilerSummary(batch, items) {
  const supportsSpoiler = items.some(
    (item) => item.mediaFamily === MEDIA_FAMILIES.VISUAL || item.mediaFamily === MEDIA_FAMILIES.ANIMATION,
  );
  if (!supportsSpoiler) {
    return {
      supported: false,
      allOn: false,
      someOn: false,
      statusText: 'не поддерживается для этого типа',
      buttonLabel: null,
      nextMode: SPOILER_MODE.PRESERVE,
    };
  }

  const flags = items.map((item) => resolveItemSpoiler(batch, item));
  const allOn = flags.length > 0 && flags.every(Boolean);
  const someOn = flags.some(Boolean);

  if (allOn) {
    return {
      supported: true,
      allOn: true,
      someOn: true,
      statusText: 'вкл (под спойлером)',
      buttonLabel: '👁 Убрать спойлер',
      nextMode: SPOILER_MODE.OFF,
    };
  }

  if (someOn) {
    return {
      supported: true,
      allOn: false,
      someOn: true,
      statusText: 'частично (как в оригинале)',
      buttonLabel: '🫣 Накрыть всё спойлером',
      nextMode: SPOILER_MODE.ON,
    };
  }

  return {
    supported: true,
    allOn: false,
    someOn: false,
    statusText: 'выкл',
    buttonLabel: '🫣 Накрыть спойлером',
    nextMode: SPOILER_MODE.ON,
  };
}

export function getCaptionCarrierIndex(mediaFamily, itemCount) {
  if (itemCount <= 0) return 0;
  if (mediaFamily === MEDIA_FAMILIES.DOCUMENT || mediaFamily === MEDIA_FAMILIES.AUDIO) {
    return itemCount - 1;
  }
  return 0;
}

function toInputMedia(item, captionPayload, useSpoiler) {
  const isVisualOrAnim =
    item.mediaFamily === MEDIA_FAMILIES.VISUAL || item.mediaFamily === MEDIA_FAMILIES.ANIMATION;
  let mediaObject;

  if (item.mediaType === 'live_photo') {
    if (item.photoFileId) {
      mediaObject = {
        type: 'live_photo',
        media: item.fileId,
        photo: item.photoFileId,
      };
    } else {
      mediaObject = {
        type: 'video',
        media: item.fileId,
      };
    }
  } else {
    mediaObject = {
      type: item.mediaType,
      media: item.fileId,
    };
  }

  if (isVisualOrAnim && useSpoiler) {
    mediaObject.has_spoiler = true;
  }

  if (captionPayload && captionPayload.caption) {
    mediaObject.caption = captionPayload.caption;
    if (captionPayload.captionEntities && captionPayload.captionEntities.length > 0) {
      mediaObject.caption_entities = captionPayload.captionEntities;
    }
    if (isVisualOrAnim && captionPayload.showCaptionAboveMedia) {
      mediaObject.show_caption_above_media = true;
    }
  }

  return mediaObject;
}

export function buildSingleInputMedia(item, hasSpoiler) {
  const captionPayload = item.caption
    ? {
        caption: item.caption,
        captionEntities: Array.isArray(item.captionEntities) ? item.captionEntities : null,
        showCaptionAboveMedia: Boolean(item.showCaptionAboveMedia),
      }
    : null;

  return toInputMedia(item, captionPayload, Boolean(hasSpoiler));
}

export function buildSendMediaGroupPayload(batch, items) {
  if (!Array.isArray(items) || items.length < MIN_ALBUM_ITEMS) {
    throw new Error(`Album must contain at least ${MIN_ALBUM_ITEMS} items`);
  }
  if (items.length > MAX_ALBUM_ITEMS) {
    throw new Error(`Album cannot exceed ${MAX_ALBUM_ITEMS} items`);
  }

  const family = batch.mediaFamily || items[0].mediaFamily;
  if (family === MEDIA_FAMILIES.ANIMATION) {
    throw new Error('Telegram Bot API does not allow animations in media groups');
  }
  for (const item of items) {
    if (item.mediaFamily !== family) {
      throw new Error(`Incompatible media family in batch: expected ${family}, got ${item.mediaFamily}`);
    }
  }

  const resolved = resolveEffectiveCaption(batch, items);
  if (resolved.caption && resolved.caption.length > MAX_CAPTION_LENGTH) {
    throw new Error(`Caption exceeds ${MAX_CAPTION_LENGTH} characters`);
  }

  const captionIndex = getCaptionCarrierIndex(family, items.length);
  const hasCaption = Boolean(resolved.caption && resolved.caption.length > 0);

  const media = items.map((item, idx) =>
    toInputMedia(
      item,
      idx === captionIndex && hasCaption ? resolved : null,
      resolveItemSpoiler(batch, item),
    ),
  );

  return {
    media,
    captionIndex,
    hasCaption,
    resolvedCaption: resolved,
  };
}
