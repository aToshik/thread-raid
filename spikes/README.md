# Этап 0: проверка платформы Telegram

Два спайка, токен бота нигде не хранится в репозитории.

## 1. `stage0/bot.mjs` — Bot API на живом боте (локально, Node ≥ 18, без зависимостей)

```bash
node spikes/stage0/bot.mjs   # токен из .env: TELEGRAM_BOT_TOKEN=...
```

Положи `.env` с `TELEGRAM_BOT_TOKEN=...` в корень репозитория или любую родительскую папку (например `tg-game/.env`). Он в .gitignore, токен скрипт не печатает.

Подготовка бота: @BotFather → `/newbot`, затем `/setprivacy` → Disable. Добавить бота в группу админом.
В группе: `/eph`, `/board` (жать кнопки с разных аккаунтов), `/stress 30`, `/poll 10`, `/pollclose 10`, `/widget`, `/report`.
Все вызовы пишутся в `spikes/stage0/results.jsonl` (в .gitignore).

| Гипотеза | Как проверяем |
|---|---|
| Эфемерные сообщения в группе | `/eph`: send → edit → delete; кнопка «Мой ход» на доске шлёт эфемерное меню через `callback_query_id` |
| Rich-доска с кнопками | `/board`: `sendRichMessage` с `<tg-button>`, правка через `editMessageText(rich_message)` |
| Лимит правок | `/stress N`: правим доску подряд до 429, фиксируем `retry_after` |
| Опрос как таймер | `/poll N`: приходит ли апдейт `poll` с `is_closed` и с каким опозданием |
| sendWidget | `/widget`: ожидаем отказ, фиксируем текст ошибки |

Новые методы (10.1–10.5) пробуются в нескольких формах; в логе видно, какая сработала.

## 2. `serverless/` — Telegram Serverless (деплой, SQLite, HTTP, LLM, таймеры)

```bash
npm create @tgcloud/bot raid_spike     # скаффолд
cp -R spikes/serverless/tgcloud/* raid_spike/tgcloud/
cd raid_spike && npx tgcloud login && npx tgcloud migrate && npx tgcloud push
```

Важно: Serverless ставит свой вебхук, поэтому `stage0/bot.mjs` (long polling) и Serverless на одном боте одновременно не работают. Сначала спайк 1, потом спайк 2 (или второй бот).

Команды: `/db` (SQLite счётчик), `/env` (есть ли setTimeout), `/http` (исходящий запрос), `/setkey <key>` в личке + `/llm` (Anthropic API; секреты хранятся в SQLite, т.к. env-переменных нет), `/slow 30` (лимит времени хендлера), `/bg` (живут ли промисы после return), `/poll 10` (будит ли закрытие опроса `handlers/poll.js`), любое сообщение делает ленивый sweep просроченных дедлайнов.
