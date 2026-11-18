import { api } from 'sdk';
import { getBatchSpoilerSummary, resolveEffectiveCaption } from './album_builder.js';
import {
  isNotModifiedError,
  safeAnswerCallback,
  safeClearInlineKeyboard,
} from './bot_errors.js';
import {
  BATCH_KINDS,
  BATCH_STATUS,
  CAPTION_STATE,
  MAX_ALBUM_ITEMS,
  MEDIA_FAMILIES,
  MIN_ALBUM_ITEMS,
  MODES,
  SPOILER_MODE,
} from './constants.js';
import {
  buildMainMenuMessage,
  buildSentAlbumView,
  catchupControlMessage,
  syncControlMessage,
} from './control_panel.js';
import { formatFamilyLabel } from './format.js';
import {
  clearSentCaption,
  executeEditSentAlbumCaption,
  executeSendAlbum,
  sendSingleSpoilerMedia,
  toggleSentSingleSpoiler,
} from './sender.js';
import {
  addItemToBatch,
  claimOrGetMergeBatch,
  getBatchWithItems,
  makeScopeKey,
  markBatchStatus,
  saveControlMessageId,
  setBatchSpoilerMode,
  setChatFocus,
  setChatMode,
  toggleShowCaptionAboveMedia,
  updateBatchCaption,
} from './store.js';

async function editCallbackMessage(message, { text, replyMarkup }) {
  try {
    await api.editMessageText({
      chat_id: message.chat.id,
      message_id: message.message_id,
      text,
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
  } catch (err) {
    if (!isNotModifiedError(err)) throw err;
  }
}

export async function handleCallbackQuery(callbackQuery) {
  const { id: callbackQueryId, from, message, data } = callbackQuery;
  if (!data || !message?.chat || !from?.id) {
    await safeAnswerCallback(callbackQueryId);
    return;
  }

  const chatId = message.chat.id;
  const userId = from.id;
  const scopeKey = makeScopeKey(chatId, userId);
  const threadId = message.is_topic_message && message.message_thread_id != null
    ? message.message_thread_id
    : null;

  const parts = data.split(':');
  const namespace = parts[0];

  if (namespace === 'mode') {
    const targetMode = parts[1];
    if (
      targetMode !== MODES.CAPTION &&
      targetMode !== MODES.MERGE &&
      targetMode !== MODES.SPOILER
    ) {
      await safeAnswerCallback(callbackQueryId, { text: 'Неизвестный режим.' });
      return;
    }

    await setChatMode(chatId, userId, targetMode);
    const view = buildMainMenuMessage(targetMode);
    await editCallbackMessage(message, view);
    const toast =
      targetMode === MODES.CAPTION
        ? 'Режим: Смена подписи'
        : targetMode === MODES.MERGE
          ? 'Режим: Объединение в альбом'
          : 'Режим: Спойлер';
    await safeAnswerCallback(callbackQueryId, { text: toast });
    return;
  }

  const action = parts[1];
  const batchId = Number.parseInt(parts[2], 10);
  if (!Number.isInteger(batchId)) {
    await safeAnswerCallback(callbackQueryId, { text: 'Устаревшая кнопка.' });
    return;
  }

  const batchData = await getBatchWithItems(batchId);
  if (!batchData) {
    await safeClearInlineKeyboard(chatId, message.message_id);
    await safeAnswerCallback(callbackQueryId, { text: 'Этот черновик уже удалён.', show_alert: true });
    return;
  }

  const { batch, items } = batchData;
  if (batch.scopeKey !== scopeKey) {
    await safeAnswerCallback(callbackQueryId, {
      text: 'Эта панель принадлежит другому пользователю.',
      show_alert: true,
    });
    return;
  }

  if (namespace === 'batch' && action === 'cancel') {
    if (batch.status === BATCH_STATUS.COLLECTING) {
      await markBatchStatus(batch.id, BATCH_STATUS.CANCELLED);
    }
    await setChatFocus(chatId, userId, {
      activeBatchId: null,
      awaitingCaptionForBatchId: null,
    });
    await editCallbackMessage(message, {
      text: batch.kind === BATCH_KINDS.MERGE ? '🧹 Сборка альбома очищена.' : '❌ Операция отменена.',
      replyMarkup: { inline_keyboard: [] },
    });
    await safeAnswerCallback(callbackQueryId, { text: 'Отменено.' });
    return;
  }

  if (namespace === 'cap') {
    if (action === 'clear') {
      if (batch.status !== BATCH_STATUS.COLLECTING) {
        await safeAnswerCallback(callbackQueryId, { text: 'Альбом уже обработан.' });
        return;
      }
      if (items.length < MIN_ALBUM_ITEMS) {
        await safeAnswerCallback(callbackQueryId, {
          text: 'Дождитесь загрузки всех элементов альбома (минимум 2).',
          show_alert: true,
        });
        return;
      }

      await updateBatchCaption(batch.id, {
        captionState: CAPTION_STATE.CLEARED,
        caption: null,
        captionEntities: null,
      });

      const sendResult = await executeSendAlbum({
        batchId: batch.id,
        chatId,
        userId,
        threadId,
      });

      if (!sendResult.ok) {
        await safeAnswerCallback(callbackQueryId, { text: 'Не удалось отправить альбом.', show_alert: true });
        return;
      }
      await safeAnswerCallback(callbackQueryId, { text: 'Подпись удалена, альбом отправлен!' });
      return;
    }

    if (action === 'above') {
      if (batch.status !== BATCH_STATUS.COLLECTING) {
        await safeAnswerCallback(callbackQueryId, { text: 'Альбом уже отправлен.' });
        return;
      }
      const updated = await toggleShowCaptionAboveMedia(batch.id);
      await catchupControlMessage(batch.id);
      await safeAnswerCallback(callbackQueryId, {
        text: updated?.showCaptionAboveMedia ? 'Текст будет над медиа' : 'Текст будет под медиа',
      });
      return;
    }

    if (action === 'spoiler') {
      if (batch.status !== BATCH_STATUS.COLLECTING) {
        await safeAnswerCallback(callbackQueryId, { text: 'Альбом уже отправлен.' });
        return;
      }
      const summary = getBatchSpoilerSummary(batch, items);
      if (!summary.supported) {
        await safeAnswerCallback(callbackQueryId, {
          text: 'Спойлер поддерживается только для фото и видео.',
          show_alert: true,
        });
        return;
      }
      await setBatchSpoilerMode(batch.id, summary.nextMode);
      await catchupControlMessage(batch.id);
      await safeAnswerCallback(callbackQueryId, {
        text: summary.nextMode === SPOILER_MODE.ON ? 'Спойлер включён' : 'Спойлер отключён',
      });
      return;
    }

    if (action === 'reedit') {
      if (batch.status !== BATCH_STATUS.SENT) {
        await safeAnswerCallback(callbackQueryId, { text: 'Сначала отправьте альбом.' });
        return;
      }
      await setChatFocus(chatId, userId, { awaitingCaptionForBatchId: batch.id });
      const resolved = resolveEffectiveCaption(batch, items);
      const view = buildSentAlbumView(batch, items, {
        hasCaption: Boolean(resolved.caption),
        awaitingReedit: true,
      });
      await editCallbackMessage(message, view);
      await safeAnswerCallback(callbackQueryId, { text: 'Отправьте новый текст подписи.' });
      return;
    }

    if (action === 'cancel_reedit') {
      await setChatFocus(chatId, userId, { awaitingCaptionForBatchId: null });
      const resolved = resolveEffectiveCaption(batch, items);
      const view = buildSentAlbumView(batch, items, {
        hasCaption: Boolean(resolved.caption),
        awaitingReedit: false,
      });
      await editCallbackMessage(message, view);
      await safeAnswerCallback(callbackQueryId, { text: 'Редактирование отменено.' });
      return;
    }

    if (action === 'clear_sent') {
      if (batch.status !== BATCH_STATUS.SENT) {
        await safeAnswerCallback(callbackQueryId, { text: 'Альбом не найден.' });
        return;
      }
      const res = await clearSentCaption({ batchId: batch.id, chatId, userId, threadId });
      const view = buildSentAlbumView(res.batch, res.items, { hasCaption: res.hasCaption });
      await editCallbackMessage(message, view);
      await safeAnswerCallback(callbackQueryId, { text: 'Подпись удалена!' });
      return;
    }

    if (action === 'above_sent') {
      if (batch.status !== BATCH_STATUS.SENT) {
        await safeAnswerCallback(callbackQueryId, { text: 'Альбом не найден.' });
        return;
      }
      if (batch.mediaFamily !== MEDIA_FAMILIES.VISUAL) {
        await safeAnswerCallback(callbackQueryId, { text: 'Доступно только для фото и видео.' });
        return;
      }
      await toggleShowCaptionAboveMedia(batch.id);
      const res = await executeEditSentAlbumCaption({
        batchId: batch.id,
        chatId,
        userId,
        threadId,
        toggleAbove: true,
      });
      const view = buildSentAlbumView(res.batch, res.items, { hasCaption: res.hasCaption });
      await editCallbackMessage(message, view);
      await safeAnswerCallback(callbackQueryId, {
        text: res.batch.showCaptionAboveMedia ? 'Подпись перенесена вверх' : 'Подпись перенесена вниз',
      });
      return;
    }
  }

  if (namespace === 'merge') {
    if (action === 'adopt') {
      if (batch.kind !== BATCH_KINDS.SINGLE || items.length === 0) {
        await safeAnswerCallback(callbackQueryId, { text: 'Файл уже недоступен.' });
        return;
      }

      const firstItem = items[0];
      if (firstItem.mediaFamily === MEDIA_FAMILIES.ANIMATION) {
        await safeAnswerCallback(callbackQueryId, {
          text: 'GIF нельзя объединить в альбом, но можно скрыть под спойлер.',
          show_alert: true,
        });
        return;
      }

      await setChatMode(chatId, userId, MODES.MERGE);
      const { batch: mergeBatch } = await claimOrGetMergeBatch({
        scopeKey,
        chatId,
        userId,
        threadId,
      });

      const addRes = await addItemToBatch({
        batch: mergeBatch,
        sourceMessageId: firstItem.sourceMessageId,
        sourceMediaGroupId: null,
        item: {
          mediaType: firstItem.mediaType,
          mediaFamily: firstItem.mediaFamily,
          fileId: firstItem.fileId,
          photoFileId: firstItem.photoFileId,
          hasSpoiler: firstItem.hasSpoiler,
          caption: firstItem.caption,
          captionEntities: firstItem.captionEntities,
          showCaptionAboveMedia: firstItem.showCaptionAboveMedia,
        },
        enforceMaxItems: MAX_ALBUM_ITEMS,
      });

      await markBatchStatus(batch.id, BATCH_STATUS.SUPERSEDED);

      if (addRes.status === 'incompatible_family') {
        await safeClearInlineKeyboard(chatId, message.message_id);
        await safeAnswerCallback(callbackQueryId, {
          text: `В активной сборке уже собраны ${formatFamilyLabel(addRes.expectedFamily)}. Очистите сборку или завершите её.`,
          show_alert: true,
        });
        return;
      }

      if (addRes.status === 'overflow') {
        await safeClearInlineKeyboard(chatId, message.message_id);
        await safeAnswerCallback(callbackQueryId, {
          text: `В текущей сборке уже максимум ${MAX_ALBUM_ITEMS} файлов.`,
          show_alert: true,
        });
        return;
      }

      await setChatFocus(chatId, userId, { activeBatchId: mergeBatch.id });

      if (!mergeBatch.controlMessageId) {
        await saveControlMessageId(mergeBatch.id, message.message_id, 0);
        await catchupControlMessage(mergeBatch.id);
      } else {
        await safeClearInlineKeyboard(chatId, message.message_id);
        await syncControlMessage(mergeBatch.id);
      }

      await safeAnswerCallback(callbackQueryId, { text: 'Файл добавлен в сборку!' });
      return;
    }

    if (batch.status !== BATCH_STATUS.COLLECTING) {
      await safeAnswerCallback(callbackQueryId, { text: 'Эта сборка уже завершена.' });
      return;
    }

    if (action === 'send') {
      if (items.length < MIN_ALBUM_ITEMS) {
        await safeAnswerCallback(callbackQueryId, {
          text: `Для альбома нужно минимум 2 файла (сейчас: ${items.length}).`,
          show_alert: true,
        });
        return;
      }

      const sendResult = await executeSendAlbum({
        batchId: batch.id,
        chatId,
        userId,
        threadId,
      });

      if (!sendResult.ok) {
        await safeAnswerCallback(callbackQueryId, {
          text: 'Сборка уже отправляется.',
        });
        return;
      }

      await safeAnswerCallback(callbackQueryId, { text: 'Альбом объединён и отправлен!' });
      return;
    }

    if (action === 'ask_cap') {
      await setChatFocus(chatId, userId, {
        activeBatchId: batch.id,
        awaitingCaptionForBatchId: batch.id,
      });
      await catchupControlMessage(batch.id, { awaitingCaption: true });
      await safeAnswerCallback(callbackQueryId, { text: 'Отправьте текст подписи следующим сообщением.' });
      return;
    }

    if (action === 'clear_cap') {
      await updateBatchCaption(batch.id, {
        captionState: CAPTION_STATE.CLEARED,
        caption: null,
        captionEntities: null,
      });
      await setChatFocus(chatId, userId, { awaitingCaptionForBatchId: null });
      await catchupControlMessage(batch.id);
      await safeAnswerCallback(callbackQueryId, { text: 'Подпись убрана.' });
      return;
    }

    if (action === 'above') {
      const updated = await toggleShowCaptionAboveMedia(batch.id);
      await catchupControlMessage(batch.id);
      await safeAnswerCallback(callbackQueryId, {
        text: updated?.showCaptionAboveMedia ? 'Текст будет над медиа' : 'Текст будет под медиа',
      });
      return;
    }

    if (action === 'spoiler') {
      const summary = getBatchSpoilerSummary(batch, items);
      if (!summary.supported) {
        await safeAnswerCallback(callbackQueryId, {
          text: 'Спойлер поддерживается только для фото и видео.',
          show_alert: true,
        });
        return;
      }
      await setBatchSpoilerMode(batch.id, summary.nextMode);
      await catchupControlMessage(batch.id);
      await safeAnswerCallback(callbackQueryId, {
        text: summary.nextMode === SPOILER_MODE.ON ? 'Спойлер включён' : 'Спойлер отключён',
      });
      return;
    }
  }

  if (namespace === 'sp') {
    if (action === 'adopt') {
      if (batch.kind !== BATCH_KINDS.SINGLE || items.length === 0) {
        await safeAnswerCallback(callbackQueryId, { text: 'Файл уже недоступен.' });
        return;
      }

      const item = items[0];
      if (
        item.mediaFamily !== MEDIA_FAMILIES.VISUAL &&
        item.mediaFamily !== MEDIA_FAMILIES.ANIMATION
      ) {
        await safeAnswerCallback(callbackQueryId, {
          text: 'Документы и аудио нельзя скрыть под спойлер.',
          show_alert: true,
        });
        return;
      }

      const nextSpoiler = !item.hasSpoiler;
      await sendSingleSpoilerMedia({
        batch,
        item,
        chatId,
        threadId,
        hasSpoiler: nextSpoiler,
      });
      await editCallbackMessage(message, {
        text: nextSpoiler ? '✅ Медиа скрыто под спойлер (ниже).' : '✅ Спойлер снят (ниже).',
        replyMarkup: { inline_keyboard: [] },
      });
      await safeAnswerCallback(callbackQueryId, {
        text: nextSpoiler ? 'Скрыто под спойлер!' : 'Спойлер снят!',
      });
      return;
    }

    if (action === 'send_on' || action === 'send_off') {
      if (batch.status !== BATCH_STATUS.COLLECTING) {
        await safeAnswerCallback(callbackQueryId, { text: 'Альбом уже отправлен.' });
        return;
      }
      if (items.length < MIN_ALBUM_ITEMS) {
        await safeAnswerCallback(callbackQueryId, {
          text: 'Дождитесь загрузки всех элементов альбома (минимум 2).',
          show_alert: true,
        });
        return;
      }

      const targetSpoiler = action === 'send_on' ? SPOILER_MODE.ON : SPOILER_MODE.OFF;
      await setBatchSpoilerMode(batch.id, targetSpoiler);

      const sendResult = await executeSendAlbum({
        batchId: batch.id,
        chatId,
        userId,
        threadId,
      });

      if (!sendResult.ok) {
        await safeAnswerCallback(callbackQueryId, { text: 'Альбом уже отправляется.' });
        return;
      }

      await safeAnswerCallback(callbackQueryId, {
        text: action === 'send_on' ? 'Отправлено со спойлером!' : 'Отправлено без спойлера!',
      });
      return;
    }

    if (action === 'toggle_sent') {
      if (batch.status !== BATCH_STATUS.SENT) {
        await safeAnswerCallback(callbackQueryId, { text: 'Сообщение ещё не отправлено.' });
        return;
      }
      const res = await toggleSentSingleSpoiler({ batchId: batch.id, chatId, threadId });
      if (!res.ok) {
        await safeAnswerCallback(callbackQueryId, { text: 'Не удалось обновить спойлер.', show_alert: true });
        return;
      }
      await safeAnswerCallback(callbackQueryId, {
        text: res.hasSpoiler ? 'Спойлер включён' : 'Спойлер убран',
      });
      return;
    }
  }

  await safeAnswerCallback(callbackQueryId);
}
