# Этап 0: результаты на живом боте (2026-12-04)

Бот запущен локально (long polling, Bot API 10.5), тесты в группе с одним живым аккаунтом.

| Гипотеза | Результат | Факты | Вывод для MVP |
|---|---|---|---|
| Эфемерные сообщения в группе | ✅ Подтверждено | `sendMessage` + `ephemeral_message_parameters{receiver_user_id, callback_query_id}` ok; в ответе `message_id=0`, отдельный `ephemeral_message_id`. `editEphemeralMessageText` и `deleteEphemeralMessage` по `ephemeral_message_id` ok. Эфемерное сообщение может нести `reply_markup`; клики приходят обычным `callback_query` с `message.ephemeral_message_id`. | Личное меню хода = эфемерное сообщение с inline-клавиатурой по кнопке «Мой ход». Хранить `ephemeral_message_id`, не `message_id`. Приватность подтверждена: второй аккаунт видит только обычные сообщения (доска, опросы, команды), эфемерные — нет. |
| Rich-доска с кнопками | ✅ Подтверждено | `sendRichMessage{rich_message:{html}}` ok, кнопки `<tg-button type="callback_data" data=…>` работают, `reply_markup` в ответе нет (кнопки внутри rich). Правка: `editMessageText{rich_message:{html}}` ok. `editRichMessage` не существует (404). | Доска рейда = один rich-message, перерисовка целиком через `editMessageText`. Callback-данные как в обычных кнопках. |
| Лимит правок | ⚠️ Жёсткий | 20 правок за ~20 с, затем `429 retry after 41`. Отдельные правки тормозили до 4–7 с ещё до 429. Лимит на весь чат: следующий `sendPoll` тоже 429. | Бюджет ≈ 20 сообщений+правок в минуту на группу на ВСЁ. Дебаунс доски: одна перерисовка на фазу/раунд (или не чаще 1 раза в 3–5 с), личные отклики — эфемерными/`answerCallbackQuery` (не входят в доску). Обработка 429 с `retry_after` обязательна. |
| Опрос как таймер (`open_period`/`close_date`) | ❌ Не подтверждено | 4 опроса (2×open_period, 2×close_date). `poll`-апдейты пришли только при голосе (`is_closed:false`). Апдейт закрытия не пришёл ни разу, ждали >2 мин. | На опрос как «будильник» полагаться нельзя. Таймеры: досрочное закрытие, когда все сходили + ленивый sweep просроченных дедлайнов на любой апдейт. Повторить `/poll 30` без голоса для чистоты. |
| `sendWidget` | ❌ Отказ (ожидаемо) | Параметр верхнего уровня `html` (не объект `widget`). Группа: `400 INPUT_MEDIA_WIDGET_NOT_ALLOWED`. Личка: `403 bot can't initiate conversation` (не было /start) — перепроверить. | Виджет держим за фичефлагом; основная доска — rich. Форма вызова: `sendWidget{chat_id, html}`. |
| Serverless: деплой, SQLite, HTTP к LLM | ⏳ Не проверено | Спайк готов (`spikes/serverless`), нужен `tgcloud login` пользователя и отдельный бот или остановка long polling. | — |

Сырые логи: `spikes/stage0/results.jsonl` на машине, где запускался бот (в .gitignore).
