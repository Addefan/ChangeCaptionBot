import { safeAnswerCallback } from '../lib/bot_errors.js';
import { handleCallbackQuery } from '../lib/callbacks.js';

export default async function onCallbackQuery(payload, ctx) {
  // Telegram Serverless передаёт CallbackQuery первым аргументом (и Update в ctx.update)
  const callbackQuery =
    payload?.id && payload?.from
      ? payload
      : payload?.callback_query ?? ctx?.update?.callback_query;
  if (!callbackQuery) return;

  try {
    await handleCallbackQuery(callbackQuery);
  } catch (err) {
    console.error('[callback_query handler error]', err);
    try {
      await safeAnswerCallback(callbackQuery.id, {
        text: 'Произошла ошибка. Попробуйте ещё раз или используйте /clear.',
        show_alert: true,
      });
    } catch (answerErr) {
      console.error('[failed to answer failed callback]', answerErr);
    }
  }
}
