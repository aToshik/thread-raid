import { getBot, setKey } from '../bot.js';

export default async function (message) {
  if ((message.text || '').startsWith('/setkey')) return setKey(message);
  return (await getBot()).handleUpdate({ message });
}
