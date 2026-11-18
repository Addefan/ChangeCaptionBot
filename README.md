# Telegram Serverless Change Caption Bot

Бот для платформы [Telegram Serverless (`tgcloud`)](https://core.telegram.org/bots/serverless) с двумя отдельными режимами работы:
1. **Смена подписи (`/caption`)** — замена, удаление или перенос подписи (`show_caption_above_media`) к отправленному альбому с полным сохранением форматирования (`caption_entities`) и возможностью повторного редактирования уже отправленного альбома.
2. **Объединение в альбом (`/merge`)** — сборка нескольких отдельных фото, видео, Live Photo и/или альбомов в одно сообщение (2–10 элементов).

## Локальная проверка
```bash
bun install
bun test
```

## Деплой в Telegram Serverless
```bash
bunx tgcloud login
bunx tgcloud push
bunx tgcloud migrate
```

Посмотреть список команд можно прямо в чате через `/start` или `/help`.
