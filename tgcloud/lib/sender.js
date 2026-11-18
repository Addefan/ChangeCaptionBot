import { api } from 'sdk';
import { buildSendMediaGroupPayload, resolveEffectiveCaption } from './album_builder.js';
import {
  isMessageMissingOrUneditableError,
  isNotModifiedError,
  safeClearInlineKeyboard,
} from './bot_errors.js';
import { CAPTION_STATE, MEDIA_FAMILIES } from './constants.js';
import { buildSentAlbumView } from './control_panel.js';
import {
  claimBatchForSending,
  getBatchWithItems,
  markBatchSent,
  revertBatchToCollecting,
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

  // Снимаем кнопки со старого контрольного сообщения, чтобы исключить повторное нажатие
  if (claimed.controlMessageId) {
    await safeClearInlineKeyboard(targetChatId, claimed.controlMessageId);
  }

  // Отправляем компактный контрол прямо под новым альбомом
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
        // Фолбэк: переотправляем альбом, если оригинал удалён или истекло окно редактирования
        const built = buildSendMediaGroupPayload(updatedBatch, before.items);
        const fallbackThreadId = updatedBatch.threadId ?? threadId;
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
    const fallbackThreadId = updatedBatch.threadId ?? threadId;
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
