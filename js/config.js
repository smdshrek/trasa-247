// Адреса сервера спільної бази (server/README.md), наприклад 'https://trasa247.example.workers.dev'.
// Порожньо: спільна база вимкнена й застосунок нікуди нічого не надсилає.
const ADDRESS = 'https://trasa247.smdshrek.workers.dev';

// Для перевірки на своєму комп'ютері адресу можна задати в localStorage.
const local = ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname) && globalThis.localStorage?.getItem('trasa247:api');

export const SHARED_API = local || ADDRESS;
