import { getBot } from '../bot.js';

export default async function (widget_query) {
  return (await getBot()).handleUpdate({ widget_query });
}
