// Ріже data/map.pmtiles на частини в data/map/: браузеру зручніше зберігати карту невеликими шматками.
// Частини не потрапляють у git: їх завантажують на сервер у ~/trasa247/map (див. README).
// Запуск: node scripts/split-map.mjs
import { open, mkdir, rm, writeFile } from 'node:fs/promises';

const PART = 32 * 1024 * 1024;
const dir = new URL('../data/map/', import.meta.url);

const source = await open(new URL('../data/map.pmtiles', import.meta.url));
const { size } = await source.stat();
// .gitkeep лишається в теці: сервер підключає карту до неї, і тека мусить існувати завжди.
await rm(dir, { recursive: true, force: true });
await mkdir(dir);
await writeFile(new URL('.gitkeep', dir), '');

const buffer = Buffer.alloc(PART);
let parts = 0;
for (let offset = 0; offset < size; offset += PART, parts++) {
  const { bytesRead } = await source.read(buffer, 0, Math.min(PART, size - offset), offset);
  await writeFile(new URL(`part-${String(parts).padStart(2, '0')}.bin`, dir), buffer.subarray(0, bytesRead));
}
await source.close();
await writeFile(new URL('index.json', dir), `${JSON.stringify({ parts, size })}\n`);
console.log(`Частин: ${parts}, байтів: ${size}`);
