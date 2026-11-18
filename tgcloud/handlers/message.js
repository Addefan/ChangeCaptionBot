import { api } from 'sdk';
import { safeClearInlineKeyboard } from '../lib/bot_errors.js';
import { handleCommand } from '../lib/commands.js';
import {
  BATCH_KINDS,
  BATCH_STATUS,
  CAPTION_STATE,
  MAX_ALBUM_ITEMS,
  MAX_CAPTION_LENGTH,
  MEDIA_FAMILIES,
  MIN_ALBUM_ITEMS,
  MODES,
  SPOILER_MODE,
} from '../lib/constants.js';
import {
  buildSentAlbumView,
  reanchorControlMessage,
  syncControlMessage,
} from '../lib/control_panel.js';
import { extractCommand, formatFamilyLabel } from '../lib/format.js';
import { extractMediaFromMessage, extractThreadId } from '../lib/media.js';
import {
  executeEditSentAlbumCaption,
  executeSendAlbum,
  sendSingleSpoilerMedia,
} from '../lib/sender.js';
import {
  addItemToBatch,
  claimOrGetCaptionBatch,
  claimOrGetMergeBatch,
  claimOrGetSpoilerBatch,
  claimOverflowWarning,
  createSingleHintBatch,
  createSingleMediaBatch,
  getActiveMergeBatch,
  getBatchWithItems,
  getOrCreateChatState,
  makeScopeKey,
  pruneOldBatches,
  setChatFocus,
  supersedeOtherBatchesByKind,
  updateBatchCaption,
} from '../lib/store.js';

async function sendTextNotice(chatId, threadId, text, replyMarkup) {
  return api.sendMessage({
    chat_id: chatId,
    ...(threadId != null ? { message_thread_id: threadId } : {}),
    text,
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

async function handleAnimationOutsideSpoilerMode({ message, extracted, state, chatId, userId, threadId }) {
  const hintBatch = await createSingleHintBatch({
    scopeKey: state.scopeKey,
    chatId,
    userId,
    threadId,
    sourceMessageId: message.message_id,
    item: extracted.item,
  });

  await sendTextNotice(
    chatId,
    threadId,
    [
      '⚠️ <b>GIF-анимации</b> Telegram Bot API не разрешает включать в альбомы.',
      '',
      'Но вы можете сразу накрыть этот GIF спойлером или перейти в режим <b>🫣 Спойлер</b>.',
    ].join('\n'),
    {
      inline_keyboard: [
        [{ text: '🫣 Скрыть этот GIF под спойлер', callback_data: `sp:adopt:${hintBatch.id}` }],
        [{ text: '🫣 Включить режим спойлера', callback_data: 'mode:spoiler' }],
      ],
    },
  );
}

async function handleCaptionModeMedia({ message, extracted, state, chatId, userId, threadId }) {
  const scopeKey = state.scopeKey;

  if (extracted.item.mediaFamily === MEDIA_FAMILIES.ANIMATION) {
    await handleAnimationOutsideSpoilerMode({ message, extracted, state, chatId, userId, threadId });
    return;
  }

  if (!message.media_group_id) {
    const singleBatch = await createSingleHintBatch({
      scopeKey,
      chatId,
      userId,
      threadId,
      sourceMessageId: message.message_id,
      item: extracted.item,
    });

    const buttons = [
      [{ text: '➕ Добавить этот файл в объединение', callback_data: `merge:adopt:${singleBatch.id}` }],
    ];
    if (extracted.item.mediaFamily === MEDIA_FAMILIES.VISUAL) {
      buttons.push([
        {
          text: extracted.item.hasSpoiler ? '👁 Снять спойлер с файла' : '🫣 Скрыть этот файл под спойлер',
          callback_data: `sp:adopt:${singleBatch.id}`,
        },
      ]);
    }
    buttons.push([{ text: '🖼 Включить режим объединения', callback_data: 'mode:merge' }]);

    await sendTextNotice(
      chatId,
      threadId,
      [
        'ℹ️ Вы отправили <b>1 файл</b> в режиме <b>«Смена подписи»</b>.',
        '',
        'Для смены подписи нужен альбом (от 2 файлов, отправленных вместе).',
        'Выберите действие для этого файла ниже или отправьте готовый альбом.',
      ].join('\n'),
      { inline_keyboard: buttons },
    );
    return;
  }

  const { batch, isCreator } = await claimOrGetCaptionBatch({
    scopeKey,
    chatId,
    userId,
    threadId,
    mediaGroupId: message.media_group_id,
  });

  if (isCreator) {
    const superseded = await supersedeOtherBatchesByKind(scopeKey, BATCH_KINDS.CAPTION, batch.id);
    for (const oldBatch of superseded) {
      if (oldBatch.controlMessageId) {
        await safeClearInlineKeyboard(chatId, oldBatch.controlMessageId);
      }
    }
    await pruneOldBatches();
  }

  if (!batch || batch.status !== BATCH_STATUS.COLLECTING) {
    return;
  }

  await setChatFocus(chatId, userId, {
    activeBatchId: batch.id,
    awaitingCaptionForBatchId: batch.id,
  });

  const addRes = await addItemToBatch({
    batch,
    sourceMessageId: message.message_id,
    sourceMediaGroupId: message.media_group_id,
    item: extracted.item,
    enforceMaxItems: MAX_ALBUM_ITEMS,
  });

  if (addRes.status === 'incompatible_family') {
    await sendTextNotice(
      chatId,
      threadId,
      `⚠️ Элемент пропущен: в одном альбоме нельзя смешивать <b>${formatFamilyLabel(addRes.expectedFamily)}</b> и <b>${formatFamilyLabel(addRes.actualFamily)}</b>.`,
    );
    return;
  }

  await syncControlMessage(batch.id);
}

async function handleMergeModeMedia({ message, extracted, state, chatId, userId, threadId }) {
  const scopeKey = state.scopeKey;

  if (extracted.item.mediaFamily === MEDIA_FAMILIES.ANIMATION) {
    await handleAnimationOutsideSpoilerMode({ message, extracted, state, chatId, userId, threadId });
    return;
  }

  const { batch, isCreator } = await claimOrGetMergeBatch({
    scopeKey,
    chatId,
    userId,
    threadId,
  });

  if (isCreator) {
    await pruneOldBatches();
  }

  if (!batch || batch.status !== BATCH_STATUS.COLLECTING) {
    return;
  }

  await setChatFocus(chatId, userId, { activeBatchId: batch.id });

  const addRes = await addItemToBatch({
    batch,
    sourceMessageId: message.message_id,
    sourceMediaGroupId: message.media_group_id ?? null,
    item: extracted.item,
    enforceMaxItems: MAX_ALBUM_ITEMS,
  });

  if (addRes.status === 'incompatible_family') {
    const warningKey = `family:${addRes.actualFamily}:${message.media_group_id ?? message.message_id}`;
    if (await claimOverflowWarning(batch.id, warningKey)) {
      await sendTextNotice(
        chatId,
        threadId,
        [
          `⚠️ Файл не добавлен: в текущей сборке находятся <b>${formatFamilyLabel(addRes.expectedFamily)}</b>, а вы отправили <b>${formatFamilyLabel(addRes.actualFamily)}</b>.`,
          'Telegram разрешает смешивать только фото, видео и Live Photo. Завершите или очистите текущую сборку (/clear).',
        ].join('\n'),
      );
    }
    return;
  }

  if (addRes.status === 'overflow' || addRes.status === 'added_with_overflow') {
    const warningKey = `limit:${message.media_group_id ?? 'single'}`;
    if (await claimOverflowWarning(batch.id, warningKey)) {
      await sendTextNotice(
        chatId,
        threadId,
        `⚠️ Telegram ограничивает один альбом максимум <b>${MAX_ALBUM_ITEMS} элементами</b>. В сборку вошли первые 10 файлов, остальные были пропущены.`,
      );
    }
  }

  await syncControlMessage(batch.id);
}

async function handleSpoilerModeMedia({ message, extracted, state, chatId, userId, threadId }) {
  const scopeKey = state.scopeKey;
  const item = extracted.item;

  if (
    item.mediaFamily !== MEDIA_FAMILIES.VISUAL &&
    item.mediaFamily !== MEDIA_FAMILIES.ANIMATION
  ) {
    await sendTextNotice(
      chatId,
      threadId,
      '⚠️ В Telegram спойлер поддерживается только для фото, видео, Live Photo и GIF (документы и аудио под спойлер скрыть нельзя).',
    );
    return;
  }

  // Одиночное медиа — мгновенный спойлер (или снятие, если уже под спойлером) в 1 шаг
  if (!message.media_group_id || item.mediaFamily === MEDIA_FAMILIES.ANIMATION) {
    const nextSpoiler = !item.hasSpoiler;
    const { batch, item: savedItem } = await createSingleMediaBatch({
      scopeKey,
      chatId,
      userId,
      threadId,
      sourceMessageId: message.message_id,
      item,
      kind: BATCH_KINDS.SPOILER,
      status: BATCH_STATUS.COLLECTING,
      spoilerMode: nextSpoiler ? SPOILER_MODE.ON : SPOILER_MODE.OFF,
    });

    await sendSingleSpoilerMedia({
      batch,
      item: savedItem,
      chatId,
      threadId,
      hasSpoiler: nextSpoiler,
    });
    return;
  }

  // Альбом (2–10 файлов)
  const { batch, isCreator } = await claimOrGetSpoilerBatch({
    scopeKey,
    chatId,
    userId,
    threadId,
    mediaGroupId: message.media_group_id,
  });

  if (isCreator) {
    const superseded = await supersedeOtherBatchesByKind(scopeKey, BATCH_KINDS.SPOILER, batch.id);
    for (const oldBatch of superseded) {
      if (oldBatch.controlMessageId) {
        await safeClearInlineKeyboard(chatId, oldBatch.controlMessageId);
      }
    }
    await pruneOldBatches();
  }

  if (!batch || batch.status !== BATCH_STATUS.COLLECTING) {
    return;
  }

  await setChatFocus(chatId, userId, { activeBatchId: batch.id });

  const addRes = await addItemToBatch({
    batch,
    sourceMessageId: message.message_id,
    sourceMediaGroupId: message.media_group_id,
    item,
    enforceMaxItems: MAX_ALBUM_ITEMS,
  });

  if (addRes.status === 'incompatible_family') {
    await sendTextNotice(
      chatId,
      threadId,
      `⚠️ Элемент пропущен: в одном альбоме нельзя смешивать <b>${formatFamilyLabel(addRes.expectedFamily)}</b> и <b>${formatFamilyLabel(addRes.actualFamily)}</b>.`,
    );
    return;
  }

  await syncControlMessage(batch.id);
}

async function handleTextMessage({ message, state, chatId, userId, threadId }) {
  const rawText = message.text;
  if (typeof rawText !== 'string' || rawText.trim().length === 0) return;

  const scopeKey = makeScopeKey(chatId, userId);

  if (rawText.length > MAX_CAPTION_LENGTH) {
    await sendTextNotice(
      chatId,
      threadId,
      `⚠️ Слишком длинная подпись: <b>${rawText.length}</b> символов (лимит Telegram для подписи к альбому — <b>${MAX_CAPTION_LENGTH}</b>). Сократите текст и отправьте снова.`,
    );
    return;
  }

  const textEntities = Array.isArray(message.entities) && message.entities.length > 0
    ? message.entities
    : null;

  if (state.awaitingCaptionForBatchId) {
    const targetData = await getBatchWithItems(state.awaitingCaptionForBatchId);
    if (targetData) {
      const { batch, items } = targetData;

      if (batch.kind === BATCH_KINDS.CAPTION && batch.status === BATCH_STATUS.COLLECTING) {
        if (items.length < MIN_ALBUM_ITEMS) {
          await sendTextNotice(
            chatId,
            threadId,
            '⏳ Альбом должен содержать минимум 2 файла. Подождите окончания загрузки или отправьте альбом заново.',
          );
          return;
        }

        await updateBatchCaption(batch.id, {
          captionState: CAPTION_STATE.CUSTOM,
          caption: rawText,
          captionEntities: textEntities,
        });

        await executeSendAlbum({
          batchId: batch.id,
          chatId,
          userId,
          threadId,
        });
        return;
      }

      if (batch.status === BATCH_STATUS.SENT) {
        const res = await executeEditSentAlbumCaption({
          batchId: batch.id,
          chatId,
          userId,
          threadId,
          captionState: CAPTION_STATE.CUSTOM,
          caption: rawText,
          captionEntities: textEntities,
        });

        const view = buildSentAlbumView(res.batch, res.items, {
          hasCaption: res.hasCaption,
          awaitingReedit: false,
        });
        await sendTextNotice(chatId, threadId, view.text, view.replyMarkup);
        return;
      }

      if (batch.kind === BATCH_KINDS.MERGE && batch.status === BATCH_STATUS.COLLECTING) {
        await updateBatchCaption(batch.id, {
          captionState: CAPTION_STATE.CUSTOM,
          caption: rawText,
          captionEntities: textEntities,
        });
        await setChatFocus(chatId, userId, { awaitingCaptionForBatchId: null });
        await reanchorControlMessage(batch.id);
        return;
      }
    }
  }

  if (state.mode === MODES.MERGE) {
    const activeMerge = await getActiveMergeBatch(scopeKey);
    if (activeMerge) {
      await updateBatchCaption(activeMerge.batch.id, {
        captionState: CAPTION_STATE.CUSTOM,
        caption: rawText,
        captionEntities: textEntities,
      });
      await setChatFocus(chatId, userId, { awaitingCaptionForBatchId: null });
      await reanchorControlMessage(activeMerge.batch.id);
      return;
    }

    await sendTextNotice(
      chatId,
      threadId,
      '🖼 Сейчас активен режим <b>«Объединение в альбом»</b>.\nСначала отправьте 2–10 фото/видео, а затем текст для общей подписи.',
    );
    return;
  }

  if (state.mode === MODES.SPOILER) {
    await sendTextNotice(
      chatId,
      threadId,
      '🫣 Сейчас активен режим <b>«Спойлер»</b>.\nОтправьте фото, видео, Live Photo, GIF или альбом — и бот скроет их под спойлер.',
    );
    return;
  }

  await sendTextNotice(
    chatId,
    threadId,
    '📝 Сейчас активен режим <b>«Смена подписи»</b>.\nОтправьте альбом (от 2 фото/видео вместе), чтобы заменить у него подпись.',
  );
}

export default async function handleMessage(payload, ctx) {
  const message = payload?.chat ? payload : payload?.message ?? ctx?.update?.message;
  if (!message || !message.chat) return;
  if (message.from?.is_bot) return;

  const chatId = message.chat.id;
  const userId = message.from?.id ?? message.sender_chat?.id ?? chatId;
  const threadId = extractThreadId(message);

  try {
    const command = extractCommand(message);
    if (command) {
      await handleCommand({ command, message, chatId, userId, threadId });
      return;
    }

    const state = await getOrCreateChatState(chatId, userId);

    const extracted = extractMediaFromMessage(message);
    if (extracted) {
      if (!extracted.supported) {
        await sendTextNotice(chatId, threadId, `⚠️ ${extracted.unsupportedReason}`);
        return;
      }

      if (state.mode === MODES.CAPTION) {
        await handleCaptionModeMedia({ message, extracted, state, chatId, userId, threadId });
      } else if (state.mode === MODES.MERGE) {
        await handleMergeModeMedia({ message, extracted, state, chatId, userId, threadId });
      } else {
        await handleSpoilerModeMedia({ message, extracted, state, chatId, userId, threadId });
      }
      return;
    }

    if (typeof message.text === 'string') {
      await handleTextMessage({ message, state, chatId, userId, threadId });
    }
  } catch (err) {
    console.error('[message handler error]', err);
    try {
      await sendTextNotice(
        chatId,
        threadId,
        '⚠️ Произошла ошибка при обработке сообщения. Попробуйте повторить действие или отправьте /clear.',
      );
    } catch (notifyErr) {
      console.error('[failed to send error notice]', notifyErr);
    }
  }
}
