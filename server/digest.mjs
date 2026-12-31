// Щоденне зведення адміну: що чекає на розгляд і скільки було відвідувачів.
import { stats } from './visits.js';

const kyiv = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
export const HOUR = 9; // година за Києвом, коли надсилаємо зведення

// Повертає { day: 'РРРР-ММ-ДД', hour: 0..23 } за київським часом.
export function kyivNow(date = new Date()) {
  const part = Object.fromEntries(kyiv.formatToParts(date).map(({ type, value }) => [type, value]));
  return { day: `${part.year}-${part.month}-${part.day}`, hour: Number(part.hour) };
}

export async function digestText(env) {
  const { today, counts } = await stats(env);
  const lines = ['📊 Зведення за вчора й сьогодні'];
  lines.push(`Відвідувачі сьогодні: ${today.visitors} (увійшли ${today.users}, гості ${today.guests})`);
  lines.push(`Чекають на розгляд: стовпчики ${counts.pending}, скарги ${counts.reports}, повідомлення ${counts.feedback}, заправки ${counts.fuel}, знаки ${counts.signs}`);
  if (counts.errors) lines.push(`Помилки в застосунку за добу: ${counts.errors} (докладніше на /admin, вкладка «Помилки»)`);
  lines.push(`Усього: схвалених стовпчиків ${counts.approved}, користувачів ${counts.users}`);
  return lines.join('\n');
}

// Раз на добу після HOUR за Києвом. Дату останнього зведення тримаємо в базі,
// щоб перезапуск сервера не надіслав його вдруге.
export async function maybeDigest(env, notify, date = new Date()) {
  const { day, hour } = kyivNow(date);
  if (hour < HOUR) return false;
  const last = await env.DB.prepare("SELECT value FROM settings WHERE key = 'digest'").first();
  if (last?.value === day) return false;
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('digest', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1").bind(day).run();
  notify(await digestText(env), { admin: true });
  return true;
}
