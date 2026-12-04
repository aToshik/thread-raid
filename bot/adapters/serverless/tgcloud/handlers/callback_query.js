import { getBot } from '../bot.js';

export default async function (callback_query) {
  return (await getBot()).handleUpdate({ callback_query });
}
