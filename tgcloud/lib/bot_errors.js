import { api, BotApiError } from 'sdk';

export function isNotModifiedError(err) {
  return err instanceof BotApiError && err.code === 400 && /message is not modified/i.test(err.description);
}

export function isMessageMissingOrUneditableError(err) {
  return (
    err instanceof BotApiError &&
    err.code === 400 &&
    /(message to edit not found|message_id_invalid|message can't be edited|message to delete not found)/i.test(
      err.description,
    )
  );
}

export function isQueryExpiredError(err) {
  return (
    err instanceof BotApiError &&
    err.code === 400 &&
    /(query is too old|query_id_invalid)/i.test(err.description)
  );
}

export function isBlockedOrForbiddenError(err) {
  return err instanceof BotApiError && err.code === 403;
}

export async function safeAnswerCallback(callbackQueryId, options = {}) {
  try {
    await api.answerCallbackQuery({
      callback_query_id: callbackQueryId,
      ...options,
    });
  } catch (err) {
    if (isQueryExpiredError(err)) return;
    throw err;
  }
}

export async function safeClearInlineKeyboard(chatId, messageId) {
  if (!chatId || !messageId) return;
  try {
    await api.editMessageReplyMarkup({
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [] },
    });
  } catch (err) {
    if (isNotModifiedError(err) || isMessageMissingOrUneditableError(err) || isBlockedOrForbiddenError(err)) {
      return;
    }
    throw err;
  }
}
