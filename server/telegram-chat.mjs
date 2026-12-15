// Показує чати, які написали боту (щоб дізнатися TELEGRAM_CHAT_ID). Ключ береться зі змінної сервера, на екран не виводиться.
//   docker compose -f ~/trasa247/site/server/compose.yaml exec -T api node /app/telegram-chat.mjs
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.log('Спершу задайте ключ бота: sh ~/trasa247/site/server/set-secret.sh TELEGRAM_BOT_TOKEN');
  process.exit(1);
}
const response = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, { signal: AbortSignal.timeout(10000) }).catch(() => null);
const data = await response?.json().catch(() => null);
if (!data?.ok) {
  console.log('Telegram не відповів або ключ бота хибний.');
  process.exit(1);
}
const chats = new Map();
for (const update of data.result) {
  const chat = (update.message ?? update.my_chat_member)?.chat;
  if (chat?.id) chats.set(chat.id, [chat.first_name, chat.last_name, chat.username && `@${chat.username}`, chat.title].filter(Boolean).join(' '));
}
if (!chats.size) console.log('Ще ніхто не писав боту. Відкрийте бота в Telegram, натисніть Start і запустіть команду знову.');
for (const [id, name] of chats) console.log(`${id}  ${name}`);
