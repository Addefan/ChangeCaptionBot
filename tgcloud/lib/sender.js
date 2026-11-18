import { api } from 'sdk';
import {
  buildSendMediaGroupPayload,
  buildSingleInputMedia,
  resolveEffectiveCaption,
} from './album_builder.js';
import {
  isMessageMissingOrUneditableError,
  isNotModifiedError,
  safeClearInlineKeyboard,
} from './bot_errors.js';
import { CAPTION_STATE, MEDIA_FAMILIES, SPOILER_MODE } from './constants.js';
import { buildSentAlbumView, buildSingleSpoilerKeyboard } from './control_panel.js';
import {
  claimBatchForSending,
  getBatchWithItems,
  markBatchSent,
  revertBatchToCollecting,
  setBatchSpoilerMode,
  setChatFocus,
  updateBatchCaption,
  updateBatchSentCaptionMessage,
} from './store.js';

export async function executeSendAlbum({ batchId, chatId, userId, threadId }) {
  const claimed = await claimBatchForSending(batchId);
  if (!claimed) {
    return { ok: false, reason: 'already_processing_or_sent' };
  }

  const data = await getBatchWithItems(batchId);
  if (!data || data.items.length < 2) {
    await revertBatchToCollecting(batchId);
    return { ok: false, reason: 'too_few_items', count: data?.items.length ?? 0 };
  }

  const targetChatId = claimed.chatId ?? chatId;
  const targetThreadId = claimed.threadId ?? threadId;

  let built;
  try {
    built = buildSendMediaGroupPayload(data.batch, data.items);
  } catch (err) {
    await revertBatchToCollecting(batchId);
    throw err;
  }

  let sentMessages;
  try {
    sentMessages = await api.sendMediaGroup({
      chat_id: targetChatId,
      ...(targetThreadId != null ? { message_thread_id: targetThreadId } : {}),
      media: built.media,
    });
  } catch (err) {
    await revertBatchToCollecting(batchId);
    throw err;
  }

  const captionMessage = sentMessages[built.captionIndex] ?? sentMessages[0];
  const sentCaptionMessageId = captionMessage?.message_id ?? null;

  const updatedBatch = await markBatchSent(batchId, {
    sentChatId: targetChatId,
    sentCaptionMessageId,
  });

  await setChatFocus(targetChatId, userId, {
    activeBatchId: null,
    awaitingCaptionForBatchId: null,
  });

  if (claimed.controlMessageId) {
    await safeClearInlineKeyboard(targetChatId, claimed.controlMessageId);
  }

  const view = buildSentAlbumView(updatedBatch, data.items, {
    hasCaption: built.hasCaption,
  });
  const notice = await api.sendMessage({
    chat_id: targetChatId,
    ...(targetThreadId != null ? { message_thread_id: targetThreadId } : {}),
    text: view.text,
    parse_mode: 'HTML',
    reply_markup: view.replyMarkup,
  });

  return {
    ok: true,
    batch: updatedBatch,
    sentMessages,
    noticeMessageId: notice.message_id,
    hasCaption: built.hasCaption,
  };
}

export async function executeEditSentAlbumCaption({
  batchId,
  chatId,
  userId,
  threadId,
  captionState,
  caption,
  captionEntities,
  toggleAbove = false,
}) {
  const before = await getBatchWithItems(batchId);
  if (!before) return { ok: false, reason: 'not_found' };

  let updatedBatch = before.batch;
  if (!toggleAbove) {
    updatedBatch = await updateBatchCaption(batchId, {
      captionState,
      caption,
      captionEntities,
    });
  }

  const resolved = resolveEffectiveCaption(updatedBatch, before.items);
  const hasCaption = Boolean(resolved.caption && resolved.caption.length > 0);
  const targetChatId = updatedBatch.sentChatId ?? chatId;
  const targetMessageId = updatedBatch.sentCaptionMessageId;
  const fallbackThreadId = updatedBatch.threadId ?? threadId;

  let modeUsed = 'edited';

  if (targetMessageId) {
    try {
      const params = {
        chat_id: targetChatId,
        message_id: targetMessageId,
        caption: hasCaption ? resolved.caption : '',
      };

      if (hasCaption && resolved.captionEntities?.length) {
        params.caption_entities = resolved.captionEntities;
      }
      if (hasCaption && updatedBatch.mediaFamily === MEDIA_FAMILIES.VISUAL) {
        params.show_caption_above_media = Boolean(resolved.showCaptionAboveMedia);
      }

      await api.editMessageCaption(params);
    } catch (err) {
      if (isNotModifiedError(err)) {
        modeUsed = 'not_modified';
      } else if (isMessageMissingOrUneditableError(err)) {
        const built = buildSendMediaGroupPayload(updatedBatch, before.items);
        const resent = await api.sendMediaGroup({
          chat_id: targetChatId,
          ...(fallbackThreadId != null ? { message_thread_id: fallbackThreadId } : {}),
          media: built.media,
        });
        const newCarrier = resent[built.captionIndex] ?? resent[0];
        if (newCarrier?.message_id) {
          await updateBatchSentCaptionMessage(batchId, newCarrier.message_id);
        }
        modeUsed = 'resent';
      } else {
        throw err;
      }
    }
  } else {
    const built = buildSendMediaGroupPayload(updatedBatch, before.items);
    const resent = await api.sendMediaGroup({
      chat_id: targetChatId,
      ...(fallbackThreadId != null ? { message_thread_id: fallbackThreadId } : {}),
      media: built.media,
    });
    const newCarrier = resent[built.captionIndex] ?? resent[0];
    if (newCarrier?.message_id) {
      await updateBatchSentCaptionMessage(batchId, newCarrier.message_id);
    }
    modeUsed = 'resent';
  }

  await setChatFocus(chatId, userId, {
    awaitingCaptionForBatchId: null,
  });

  const latest = await getBatchWithItems(batchId);
  return {
    ok: true,
    modeUsed,
    hasCaption,
    batch: latest.batch,
    items: latest.items,
  };
}

export async function clearSentCaption({ batchId, chatId, userId, threadId }) {
  return executeEditSentAlbumCaption({
    batchId,
    chatId,
    userId,
    threadId,
    captionState: CAPTION_STATE.CLEARED,
    caption: null,
    captionEntities: null,
  });
}

async function callSingleSendMethod({ chatId, threadId, item, hasSpoiler, replyMarkup }) {
  const base = {
    chat_id: chatId,
    ...(threadId != null ? { message_thread_id: threadId } : {}),
    ...(hasSpoiler ? { has_spoiler: true } : {}),
    ...(item.caption ? { caption: item.caption } : {}),
    ...(item.caption && item.captionEntities?.length ? { caption_entities: item.captionEntities } : {}),
    ...(item.caption && item.showCaptionAboveMedia ? { show_caption_above_media: true } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  };

  switch (item.mediaType) {
    case 'photo':
      return api.sendPhoto({ ...base, photo: item.fileId });
    case 'video':
      return api.sendVideo({ ...base, video: item.fileId });
    case 'animation':
      return api.sendAnimation({ ...base, animation: item.fileId });
    case 'live_photo':
      if (item.photoFileId) {
        return api.sendLivePhoto({ ...base, live_photo: item.fileId, photo: item.photoFileId });
      }
      return api.sendVideo({ ...base, video: item.fileId });
    default:
      throw new Error(`Unsupported single spoiler mediaType: ${item.mediaType}`);
  }
}

export async function sendSingleSpoilerMedia({ batch, item, chatId, threadId, hasSpoiler }) {
  const targetChatId = batch.chatId ?? chatId;
  const targetThreadId = batch.threadId ?? threadId;
  const replyMarkup = buildSingleSpoilerKeyboard(batch.id, hasSpoiler);

  const sent = await callSingleSendMethod({
    chatId: targetChatId,
    threadId: targetThreadId,
    item,
    hasSpoiler,
    replyMarkup,
  });

  await setBatchSpoilerMode(batch.id, hasSpoiler ? SPOILER_MODE.ON : SPOILER_MODE.OFF);
  await markBatchSent(batch.id, {
    sentChatId: targetChatId,
    sentCaptionMessageId: sent.message_id,
  });

  return sent;
}

export async function toggleSentSingleSpoiler({ batchId, chatId, threadId }) {
  const data = await getBatchWithItems(batchId);
  if (!data || data.items.length === 0) return { ok: false, reason: 'not_found' };

  const { batch, items } = data;
  const item = items[0];
  const nextSpoiler = batch.spoilerMode !== SPOILER_MODE.ON;
  const nextMode = nextSpoiler ? SPOILER_MODE.ON : SPOILER_MODE.OFF;
  const targetChatId = batch.sentChatId ?? chatId;
  const replyMarkup = buildSingleSpoilerKeyboard(batch.id, nextSpoiler);

  if (batch.sentCaptionMessageId) {
    try {
      await api.editMessageMedia({
        chat_id: targetChatId,
        message_id: batch.sentCaptionMessageId,
        media: buildSingleInputMedia(item, nextSpoiler),
        reply_markup: replyMarkup,
      });
      await setBatchSpoilerMode(batch.id, nextMode);
      return { ok: true, hasSpoiler: nextSpoiler, modeUsed: 'edited' };
    } catch (err) {
      if (isNotModifiedError(err)) {
        await setBatchSpoilerMode(batch.id, nextMode);
        return { ok: true, hasSpoiler: nextSpoiler, modeUsed: 'not_modified' };
      }
      if (!isMessageMissingOrUneditableError(err)) {
        throw err;
      }
    }
  }

  await sendSingleSpoilerMedia({
    batch,
    item,
    chatId: targetChatId,
    threadId: batch.threadId ?? threadId,
    hasSpoiler: nextSpoiler,
  });
  return { ok: true, hasSpoiler: nextSpoiler, modeUsed: 'resent' };
}
