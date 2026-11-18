import { api } from 'sdk';
import {
  getBatchSpoilerSummary,
  getOriginalCaptionFromItems,
  resolveEffectiveCaption,
} from './album_builder.js';
import {
  isBlockedOrForbiddenError,
  isMessageMissingOrUneditableError,
  isNotModifiedError,
  safeClearInlineKeyboard,
} from './bot_errors.js';
import {
  BATCH_KINDS,
  BATCH_STATUS,
  MAX_ALBUM_ITEMS,
  MEDIA_FAMILIES,
  MIN_ALBUM_ITEMS,
  MODES,
} from './constants.js';
import { formatCaptionPreview, formatFamilyLabel, summarizeMediaItems } from './format.js';
import {
  advanceRenderedRevision,
  claimControlMessageCreation,
  getBatchWithItems,
  releaseControlClaim,
  saveControlMessageId,
} from './store.js';

export function buildMainMenuMessage(currentMode) {
  const isCaption = currentMode === MODES.CAPTION;
  const isMerge = currentMode === MODES.MERGE;
  const isSpoiler = currentMode === MODES.SPOILER;

  const modeLabel = isCaption
    ? '📝 Смена подписи к альбому'
    : isMerge
      ? '🖼 Объединение в альбом'
      : '🫣 Спойлер';

  const text = [
    '<b>Альбом-мастер бот</b>',
    '',
    `Активный режим: <b>${modeLabel}</b>`,
    '',
    '<b>Доступные функции:</b>',
    '1️⃣ <b>Смена подписи</b> (/caption) — отправьте альбом (2–10 фото/видео) и затем напишите новую подпись. Можно удалить подпись, перенести её вверх или накрыть альбом спойлером.',
    '2️⃣ <b>Объединение в альбом</b> (/merge) — отправляйте отдельные фото, видео или готовые альбомы, а бот соберёт их в одно сообщение (до 10 файлов) и при желании скроет под спойлер.',
    '3️⃣ <b>Спойлер</b> (/spoiler) — мгновенно скрывает под спойлер (или снимает его) с фото, видео, Live Photo, GIF или целого альбома, сохраняя исходную подпись.',
  ].join('\n');

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: `${isCaption ? '✅ ' : ''}📝 Смена подписи`,
          callback_data: 'mode:caption',
        },
        {
          text: `${isMerge ? '✅ ' : ''}🖼 Объединение`,
          callback_data: 'mode:merge',
        },
      ],
      [
        {
          text: `${isSpoiler ? '✅ ' : ''}🫣 Спойлер`,
          callback_data: 'mode:spoiler',
        },
      ],
    ],
  };

  return { text, replyMarkup };
}

export function buildSingleSpoilerKeyboard(batchId, hasSpoiler) {
  return {
    inline_keyboard: [
      [
        {
          text: hasSpoiler ? '👁 Убрать спойлер' : '🫣 Вернуть спойлер',
          callback_data: `sp:toggle_sent:${batchId}`,
        },
      ],
    ],
  };
}

export function buildCaptionCollectingView(batch, items) {
  const original = getOriginalCaptionFromItems(items);
  const summary = summarizeMediaItems(items);
  const count = items.length;
  const isVisual = batch.mediaFamily === MEDIA_FAMILIES.VISUAL;
  const spoiler = getBatchSpoilerSummary(batch, items);

  const lines = [
    '<b>📝 Режим: Смена подписи</b>',
    '',
    `📥 Альбом получен: <b>${count}</b> (${summary})`,
    `💬 Исходная подпись: ${formatCaptionPreview(original.caption)}`,
  ];

  if (isVisual) {
    lines.push(
      `📍 Позиция подписи: <b>${batch.showCaptionAboveMedia ? 'над медиа' : 'под медиа'}</b>`,
    );
    lines.push(`🫣 Спойлер: <b>${spoiler.statusText}</b>`);
  }

  lines.push(
    '',
    count < MIN_ALBUM_ITEMS
      ? '⏳ Ожидаю остальные файлы альбома… После загрузки отправьте текст новой подписи.'
      : '✍️ <b>Отправьте новую подпись</b> следующим сообщением (до 1024 символов, сохраняется всё форматирование Telegram).',
  );

  const keyboard = [
    [{ text: '🗑 Убрать подпись', callback_data: `cap:clear:${batch.id}` }],
  ];

  if (isVisual) {
    keyboard.push([
      {
        text: batch.showCaptionAboveMedia ? '⬇️ Текст снизу' : '⬆️ Текст сверху',
        callback_data: `cap:above:${batch.id}`,
      },
      {
        text: spoiler.buttonLabel,
        callback_data: `cap:spoiler:${batch.id}`,
      },
    ]);
  }

  keyboard.push([
    { text: '❌ Отмена', callback_data: `batch:cancel:${batch.id}` },
    { text: '🖼 В объединение', callback_data: 'mode:merge' },
  ]);

  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: keyboard },
  };
}

export function buildMergeCollectingView(batch, items, { awaitingCaption = false } = {}) {
  const count = items.length;
  const summary = summarizeMediaItems(items);
  const effective = resolveEffectiveCaption(batch, items);
  const isVisual = batch.mediaFamily === MEDIA_FAMILIES.VISUAL;
  const spoiler = getBatchSpoilerSummary(batch, items);

  const lines = [
    '<b>🖼 Режим: Объединение в альбом</b>',
    '',
    `🗂 Собрано: <b>${count} / ${MAX_ALBUM_ITEMS}</b> (${summary})`,
  ];

  if (batch.mediaFamily) {
    lines.push(`📦 Тип группы: <b>${formatFamilyLabel(batch.mediaFamily)}</b>`);
  }

  const captionNote =
    effective.source === 'inherited'
      ? `${formatCaptionPreview(effective.caption)} <i>(из медиа)</i>`
      : formatCaptionPreview(effective.caption);
  lines.push(`💬 Подпись: ${captionNote}`);

  if (isVisual) {
    if (effective.caption) {
      lines.push(
        `📍 Позиция подписи: <b>${effective.showCaptionAboveMedia ? 'над медиа' : 'под медиа'}</b>`,
      );
    }
    lines.push(`🫣 Спойлер: <b>${spoiler.statusText}</b>`);
  }

  lines.push('');
  if (awaitingCaption) {
    lines.push('✍️ <b>Отправьте текст подписи</b> следующим сообщением (до 1024 символов).');
  } else if (count < MIN_ALBUM_ITEMS) {
    lines.push('Отправьте ещё хотя бы 1 медиафайл (для альбома нужно от 2 до 10 файлов).');
  } else if (count >= MAX_ALBUM_ITEMS) {
    lines.push('🔒 Достигнут максимум Telegram (10 файлов). Нажмите <b>«Объединить»</b> или команду /done.');
  } else {
    lines.push('Продолжайте отправлять фото/видео/альбомы, текст подписи или нажмите <b>«Объединить»</b>.');
  }

  const keyboard = [];
  if (count >= MIN_ALBUM_ITEMS) {
    keyboard.push([{ text: `✅ Объединить (${count})`, callback_data: `merge:send:${batch.id}` }]);
  }

  const captionRow = [{ text: '✏️ Задать подпись', callback_data: `merge:ask_cap:${batch.id}` }];
  if (effective.caption) {
    captionRow.push({ text: '🗑 Убрать подпись', callback_data: `merge:clear_cap:${batch.id}` });
  }
  keyboard.push(captionRow);

  if (isVisual) {
    const visualOptionsRow = [
      { text: spoiler.buttonLabel, callback_data: `merge:spoiler:${batch.id}` },
    ];
    if (effective.caption) {
      visualOptionsRow.unshift({
        text: effective.showCaptionAboveMedia ? '⬇️ Текст снизу' : '⬆️ Текст сверху',
        callback_data: `merge:above:${batch.id}`,
      });
    }
    keyboard.push(visualOptionsRow);
  }

  keyboard.push([
    { text: '🧹 Очистить', callback_data: `batch:cancel:${batch.id}` },
    { text: '📝 Смена подписи', callback_data: 'mode:caption' },
  ]);

  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: keyboard },
  };
}

export function buildSpoilerCollectingView(batch, items) {
  const count = items.length;
  const summary = summarizeMediaItems(items);
  const effective = resolveEffectiveCaption(batch, items);

  const lines = [
    '<b>🫣 Режим: Спойлер</b>',
    '',
    `📥 Альбом получен: <b>${count}</b> (${summary})`,
    `💬 Подпись: ${formatCaptionPreview(effective.caption)}`,
    '',
    count < MIN_ALBUM_ITEMS
      ? '⏳ Ожидаю остальные файлы альбома…'
      : 'Выберите, как отправить этот альбом (исходная подпись и форматирование сохранятся):',
  ];

  const keyboard = [];
  if (count >= MIN_ALBUM_ITEMS) {
    keyboard.push([
      { text: `🫣 Отправить со спойлером (${count})`, callback_data: `sp:send_on:${batch.id}` },
    ]);
    keyboard.push([
      { text: `👁 Отправить без спойлера (${count})`, callback_data: `sp:send_off:${batch.id}` },
    ]);
  }
  keyboard.push([
    { text: '❌ Отмена', callback_data: `batch:cancel:${batch.id}` },
    { text: '📝 Смена подписи', callback_data: 'mode:caption' },
  ]);

  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: keyboard },
  };
}

export function buildSentAlbumView(batch, items, { hasCaption, awaitingReedit = false } = {}) {
  const isVisual = batch.mediaFamily === MEDIA_FAMILIES.VISUAL;
  const count = items.length;
  const title =
    batch.kind === BATCH_KINDS.MERGE
      ? `✅ <b>Альбом из ${count} файлов отправлен!</b>`
      : '✅ <b>Альбом отправлен!</b>';

  if (awaitingReedit) {
    return {
      text: `${title}\n\n✍️ Отправьте обновлённую подпись следующим сообщением (до 1024 символов):`,
      replyMarkup: {
        inline_keyboard: [
          [{ text: '❌ Отмена редактирования', callback_data: `cap:cancel_reedit:${batch.id}` }],
        ],
      },
    };
  }

  const subtitle =
    batch.kind === BATCH_KINDS.MERGE
      ? 'Можете сразу отправлять новые файлы для следующего альбома или изменить подпись у этого.'
      : batch.kind === BATCH_KINDS.SPOILER
        ? 'Можете отправить следующее фото/видео/GIF или поправить подпись у этого альбома.'
        : 'Можете отправить следующий альбом или поправить подпись у этого.';

  const keyboard = [
    [{ text: '✏️ Изменить подпись', callback_data: `cap:reedit:${batch.id}` }],
  ];

  if (hasCaption) {
    const row = [{ text: '🗑 Убрать подпись', callback_data: `cap:clear_sent:${batch.id}` }];
    if (isVisual) {
      row.push({
        text: batch.showCaptionAboveMedia ? '⬇️ Текст снизу' : '⬆️ Текст сверху',
        callback_data: `cap:above_sent:${batch.id}`,
      });
    }
    keyboard.push(row);
  }

  keyboard.push([
    batch.kind === BATCH_KINDS.CAPTION
      ? { text: '🖼 Объединение', callback_data: 'mode:merge' }
      : { text: '📝 Смена подписи', callback_data: 'mode:caption' },
    batch.kind === BATCH_KINDS.SPOILER
      ? { text: '🖼 Объединение', callback_data: 'mode:merge' }
      : { text: '🫣 Спойлер', callback_data: 'mode:spoiler' },
  ]);

  return {
    text: `${title}\n${subtitle}`,
    replyMarkup: { inline_keyboard: keyboard },
  };
}

function renderBatchView(batch, items, options) {
  if (batch.kind === BATCH_KINDS.CAPTION) {
    return buildCaptionCollectingView(batch, items);
  }
  if (batch.kind === BATCH_KINDS.SPOILER) {
    return buildSpoilerCollectingView(batch, items);
  }
  return buildMergeCollectingView(batch, items, options);
}

async function sendMessageSafe({ chatId, threadId, text, replyMarkup }) {
  return api.sendMessage({
    chat_id: chatId,
    ...(threadId != null ? { message_thread_id: threadId } : {}),
    text,
    parse_mode: 'HTML',
    reply_markup: replyMarkup,
  });
}

async function editOrSendControlMessage(batch, { text, replyMarkup }) {
  try {
    await api.editMessageText({
      chat_id: batch.chatId,
      message_id: batch.controlMessageId,
      text,
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
    return batch.controlMessageId;
  } catch (err) {
    if (isNotModifiedError(err)) {
      return batch.controlMessageId;
    }
    if (isMessageMissingOrUneditableError(err)) {
      const sent = await sendMessageSafe({
        chatId: batch.chatId,
        threadId: batch.threadId,
        text,
        replyMarkup,
      });
      return sent.message_id;
    }
    if (isBlockedOrForbiddenError(err)) return null;
    throw err;
  }
}

export async function catchupControlMessage(batchId, options = {}) {
  const maxPasses = 5;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const data = await getBatchWithItems(batchId);
    if (!data) return;

    const { batch, items } = data;
    if (batch.status !== BATCH_STATUS.COLLECTING || !batch.controlMessageId) return;
    if (batch.renderedRevision >= batch.itemRevision) return;

    const targetRevision = batch.itemRevision;
    const view = renderBatchView(batch, items, options);
    const activeMessageId = await editOrSendControlMessage(batch, view);
    if (!activeMessageId) return;

    if (activeMessageId !== batch.controlMessageId) {
      await saveControlMessageId(batchId, activeMessageId, targetRevision);
    } else {
      await advanceRenderedRevision(batchId, targetRevision);
    }

    const after = await getBatchWithItems(batchId);
    if (!after || after.batch.itemRevision <= targetRevision) {
      return;
    }
  }
}

export async function syncControlMessage(batchId, options = {}) {
  const claimed = await claimControlMessageCreation(batchId);
  if (claimed) {
    try {
      const data = await getBatchWithItems(batchId);
      if (!data || data.batch.status !== BATCH_STATUS.COLLECTING) {
        await releaseControlClaim(batchId);
        return null;
      }

      const targetRevision = data.batch.itemRevision;
      const view = renderBatchView(data.batch, data.items, options);
      const sent = await sendMessageSafe({
        chatId: data.batch.chatId,
        threadId: data.batch.threadId,
        ...view,
      });

      await saveControlMessageId(batchId, sent.message_id, targetRevision);
      await catchupControlMessage(batchId, options);
      return sent.message_id;
    } catch (err) {
      await releaseControlClaim(batchId);
      throw err;
    }
  }

  await catchupControlMessage(batchId, options);
  return null;
}

export async function reanchorControlMessage(batchId, options = {}) {
  const data = await getBatchWithItems(batchId);
  if (!data || data.batch.status !== BATCH_STATUS.COLLECTING) return null;

  const { batch, items } = data;
  const oldMessageId = batch.controlMessageId;
  const targetRevision = batch.itemRevision;
  const view = renderBatchView(batch, items, options);

  const sent = await sendMessageSafe({
    chatId: batch.chatId,
    threadId: batch.threadId,
    ...view,
  });

  await saveControlMessageId(batchId, sent.message_id, targetRevision);
  if (oldMessageId && oldMessageId !== sent.message_id) {
    await safeClearInlineKeyboard(batch.chatId, oldMessageId);
  }

  await catchupControlMessage(batchId, options);
  return sent.message_id;
}
