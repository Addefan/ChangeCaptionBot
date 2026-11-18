import { MEDIA_FAMILIES } from './constants.js';

export function extractThreadId(message) {
  if (!message) return null;
  if (message.is_topic_message && message.message_thread_id != null) {
    return message.message_thread_id;
  }
  return null;
}

export function extractMediaFromMessage(message) {
  if (!message || typeof message !== 'object') return null;

  const caption = typeof message.caption === 'string' && message.caption.length > 0
    ? message.caption
    : null;
  const captionEntities = caption && Array.isArray(message.caption_entities) && message.caption_entities.length > 0
    ? message.caption_entities
    : null;
  const hasSpoiler = Boolean(message.has_media_spoiler);
  const showCaptionAboveMedia = Boolean(message.show_caption_above_media);

  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const largest = message.photo[message.photo.length - 1];
    if (largest?.file_id) {
      return {
        supported: true,
        item: {
          mediaType: 'photo',
          mediaFamily: MEDIA_FAMILIES.VISUAL,
          fileId: largest.file_id,
          photoFileId: null,
          hasSpoiler,
          caption,
          captionEntities,
          showCaptionAboveMedia,
        },
      };
    }
  }

  if (message.video?.file_id) {
    return {
      supported: true,
      item: {
        mediaType: 'video',
        mediaFamily: MEDIA_FAMILIES.VISUAL,
        fileId: message.video.file_id,
        photoFileId: null,
        hasSpoiler,
        caption,
        captionEntities,
        showCaptionAboveMedia,
      },
    };
  }

  if (message.live_photo?.file_id) {
    const staticPhoto = Array.isArray(message.live_photo.photo) && message.live_photo.photo.length > 0
      ? message.live_photo.photo[message.live_photo.photo.length - 1].file_id
      : null;

    return {
      supported: true,
      item: {
        mediaType: 'live_photo',
        mediaFamily: MEDIA_FAMILIES.VISUAL,
        fileId: message.live_photo.file_id,
        photoFileId: staticPhoto,
        hasSpoiler,
        caption,
        captionEntities,
        showCaptionAboveMedia,
      },
    };
  }

  if (message.animation?.file_id) {
    return {
      supported: true,
      item: {
        mediaType: 'animation',
        mediaFamily: MEDIA_FAMILIES.ANIMATION,
        fileId: message.animation.file_id,
        photoFileId: null,
        hasSpoiler,
        caption,
        captionEntities,
        showCaptionAboveMedia,
      },
    };
  }

  if (message.document?.file_id) {
    return {
      supported: true,
      item: {
        mediaType: 'document',
        mediaFamily: MEDIA_FAMILIES.DOCUMENT,
        fileId: message.document.file_id,
        photoFileId: null,
        hasSpoiler: false,
        caption,
        captionEntities,
        showCaptionAboveMedia: false,
      },
    };
  }

  if (message.audio?.file_id) {
    return {
      supported: true,
      item: {
        mediaType: 'audio',
        mediaFamily: MEDIA_FAMILIES.AUDIO,
        fileId: message.audio.file_id,
        photoFileId: null,
        hasSpoiler: false,
        caption,
        captionEntities,
        showCaptionAboveMedia: false,
      },
    };
  }

  if (message.sticker) {
    return {
      supported: false,
      unsupportedReason: 'Стикеры нельзя объединить в альбом или скрыть под спойлер.',
    };
  }
  if (message.voice) {
    return {
      supported: false,
      unsupportedReason: 'Голосовые сообщения нельзя объединить в альбом или скрыть под спойлер.',
    };
  }
  if (message.video_note) {
    return {
      supported: false,
      unsupportedReason: 'Видеосообщения (кружки) нельзя объединить в альбом или скрыть под спойлер.',
    };
  }
  if (message.paid_media) {
    return {
      supported: false,
      unsupportedReason: 'Платные медиа нельзя пересобрать этим способом.',
    };
  }

  return null;
}
