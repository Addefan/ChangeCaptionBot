import { api } from 'sdk';
import { safeClearInlineKeyboard } from './bot_errors.js';
import { BATCH_STATUS, MIN_ALBUM_ITEMS, MODES } from './constants.js';
import { buildMainMenuMessage, buildMergeCollectingView } from './control_panel.js';
import { formatCaptionPreview, summarizeMediaItems } from './format.js';
import { executeSendAlbum } from './sender.js';
import {
  getActiveMergeBatch,
  getBatchWithItems,
  getOrCreateChatState,
  makeScopeKey,
  markBatchStatus,
  setChatFocus,
  setChatMode,
} from './store.js';

async function sendHtml(chatId, threadId, text, replyMarkup) {
  return api.sendMessage({
    chat_id: chatId,
    ...(threadId != null ? { message_thread_id: threadId } : {}),
    text,
    parse_mode: 'HTML',
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

export async function handleCommand({ command, chatId, userId, threadId }) {
  const scopeKey = makeScopeKey(chatId, userId);

  switch (command.name) {
    case 'start': {
      const state = await getOrCreateChatState(chatId, userId);
      const view = buildMainMenuMessage(state.mode);
      await sendHtml(chatId, threadId, view.text, view.replyMarkup);
      return;
    }

    case 'help': {
      const helpText = [
        '<b>📖 Справка</b>',
        '',
        '<b>1. Смена подписи (/caption)</b>',
        '• Отправьте альбом (от 2 до 10 файлов вместе).',
        '• Отправьте текст новой подписи (сохраняется всё форматирование Telegram, до 1024 символов), удалите её или включите спойлер.',
        '',
        '<b>2. Объединение в альбом (/merge)</b>',
        '• Отправляйте отдельные фото/видео и готовые альбомы подряд.',
        '• При необходимости задайте подпись и/или накройте спойлером.',
        '• Нажмите <i>«Объединить»</i> или отправьте /done.',
        '',
        '<b>3. Быстрый спойлер (/spoiler)</b>',
        '• Отправьте 1 фото, видео, Live Photo или GIF — бот мгновенно скроет его под спойлер (или снимет его, если он уже был).',
        '• Отправьте альбом (2–10 файлов) — выберите отправку со спойлером или без, с сохранением исходной подписи.',
        '',
        '<b>Ограничения Telegram Bot API:</b>',
        '• В одном альбоме — от 2 до 10 элементов.',
        '• Фото, видео и Live Photo можно смешивать; документы и аудио группируются только отдельно.',
        '• Спойлеры работают для фото, видео, Live Photo и GIF (не для документов и аудио).',
        '',
        'Команды: /start, /caption, /merge, /spoiler, /done, /status, /clear, /cancel',
      ].join('\n');

      await sendHtml(chatId, threadId, helpText);
      return;
    }

    case 'caption': {
      await setChatMode(chatId, userId, MODES.CAPTION);
      await sendHtml(
        chatId,
        threadId,
        [
          '<b>📝 Включён режим смены подписи</b>',
          '',
          'Отправьте альбом (2–10 фото или видео вместе), чтобы заменить у него подпись (при желании можно сразу включить и спойлер).',
        ].join('\n'),
        {
          inline_keyboard: [
            [
              { text: '🖼 Объединение', callback_data: 'mode:merge' },
              { text: '🫣 Спойлер', callback_data: 'mode:spoiler' },
            ],
          ],
        },
      );
      return;
    }

    case 'merge': {
      await setChatMode(chatId, userId, MODES.MERGE);
      const existing = await getActiveMergeBatch(scopeKey);
      if (existing && existing.items.length > 0) {
        const view = buildMergeCollectingView(existing.batch, existing.items);
        await sendHtml(
          chatId,
          threadId,
          `<b>🖼 Режим объединения активен</b> (уже в сборке: ${existing.items.length} файл(ов)).`,
        );
        await sendHtml(chatId, threadId, view.text, view.replyMarkup);
        return;
      }

      await sendHtml(
        chatId,
        threadId,
        [
          '<b>🖼 Включён режим объединения в альбом</b>',
          '',
          'Отправляйте сюда отдельные фото, видео или готовые альбомы (от 2 до 10 элементов).',
          'Когда всё будет готово — нажмите <b>«Объединить»</b> или отправьте /done.',
          '',
          '<i>Чтобы задать общую подпись, просто отправьте текст после добавления файлов.</i>',
        ].join('\n'),
        {
          inline_keyboard: [
            [
              { text: '📝 Смена подписи', callback_data: 'mode:caption' },
              { text: '🫣 Спойлер', callback_data: 'mode:spoiler' },
            ],
          ],
        },
      );
      return;
    }

    case 'spoiler': {
      await setChatMode(chatId, userId, MODES.SPOILER);
      await sendHtml(
        chatId,
        threadId,
        [
          '<b>🫣 Включён режим спойлеров</b>',
          '',
          '• Отправьте <b>1 фото, видео, Live Photo или GIF</b> — бот мгновенно скроет его под спойлер (а если медиа уже было со спойлером — снимет его), сохранив подпись.',
          '• Отправьте <b>альбом (2–10 файлов)</b> — появятся кнопки отправки со спойлером или без него.',
        ].join('\n'),
        {
          inline_keyboard: [
            [
              { text: '📝 Смена подписи', callback_data: 'mode:caption' },
              { text: '🖼 Объединение', callback_data: 'mode:merge' },
            ],
          ],
        },
      );
      return;
    }

    case 'done': {
      const state = await getOrCreateChatState(chatId, userId);
      const mergeData = await getActiveMergeBatch(scopeKey);
      if (!mergeData) {
        await sendHtml(
          chatId,
          threadId,
          state.mode === MODES.MERGE
            ? 'Сборка пуста. Сначала отправьте от 2 до 10 фото/видео.'
            : 'Сейчас нет активной сборки. Переключитесь в /merge и отправьте медиафайлы.',
        );
        return;
      }

      if (mergeData.items.length < MIN_ALBUM_ITEMS) {
        await sendHtml(
          chatId,
          threadId,
          `В сборке пока <b>${mergeData.items.length}</b> файл. Для альбома нужно минимум <b>2</b>.`,
        );
        return;
      }

      const result = await executeSendAlbum({
        batchId: mergeData.batch.id,
        chatId,
        userId,
        threadId,
      });

      if (!result.ok) {
        await sendHtml(chatId, threadId, 'Сборка уже отправляется или не готова.');
      }
      return;
    }

    case 'status': {
      const state = await getOrCreateChatState(chatId, userId);
      const mergeData = await getActiveMergeBatch(scopeKey);
      const awaitingBatch = state.awaitingCaptionForBatchId
        ? await getBatchWithItems(state.awaitingCaptionForBatchId)
        : null;

      const modeText =
        state.mode === MODES.CAPTION
          ? '📝 Смена подписи'
          : state.mode === MODES.MERGE
            ? '🖼 Объединение в альбом'
            : '🫣 Спойлер';

      const lines = [
        '<b>📊 Текущее состояние</b>',
        `• Режим: <b>${modeText}</b>`,
      ];

      if (mergeData) {
        lines.push(
          `• Активная сборка: <b>${mergeData.items.length} / 10</b> (${summarizeMediaItems(mergeData.items)})`,
        );
      } else {
        lines.push('• Активная сборка: <i>нет</i>');
      }

      if (awaitingBatch && awaitingBatch.batch.status !== BATCH_STATUS.CANCELLED) {
        lines.push(
          `• Ожидается ввод подписи для альбома (${awaitingBatch.items.length} файлов), текущая подпись: ${formatCaptionPreview(awaitingBatch.batch.caption)}`,
        );
      }

      await sendHtml(chatId, threadId, lines.join('\n'));
      return;
    }

    case 'clear':
    case 'cancel': {
      const state = await getOrCreateChatState(chatId, userId);
      let clearedAny = false;

      if (state.activeBatchId) {
        const active = await getBatchWithItems(state.activeBatchId);
        if (active && active.batch.status === BATCH_STATUS.COLLECTING) {
          await markBatchStatus(active.batch.id, BATCH_STATUS.CANCELLED);
          if (active.batch.controlMessageId) {
            await safeClearInlineKeyboard(chatId, active.batch.controlMessageId);
          }
          clearedAny = true;
        }
      }

      const mergeData = await getActiveMergeBatch(scopeKey);
      if (mergeData) {
        await markBatchStatus(mergeData.batch.id, BATCH_STATUS.CANCELLED);
        if (mergeData.batch.controlMessageId) {
          await safeClearInlineKeyboard(chatId, mergeData.batch.controlMessageId);
        }
        clearedAny = true;
      }

      await setChatFocus(chatId, userId, {
        activeBatchId: null,
        awaitingCaptionForBatchId: null,
      });

      await sendHtml(
        chatId,
        threadId,
        clearedAny
          ? '🧹 Текущая операция и черновик очищены.'
          : 'Активных черновиков нет — всё чисто.',
      );
      return;
    }

    default:
      return;
  }
}
