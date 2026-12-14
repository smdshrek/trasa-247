#!/bin/sh
# Задає чи міняє пароль адміна. Пароль вводить сам адмін: він не показується на екрані
# й не потрапляє ні в історію команд, ні в список процесів.
#   sh ~/trasa247/site/server/set-password.sh пошта
set -eu
# Навіть перерваний скрипт не має лишити термінал без відображення введення.
trap 'stty echo 2>/dev/null || true' EXIT
trap 'exit 1' INT TERM
email=${1:?Вкажіть пошту адміна}
printf 'Новий пароль для %s (від 12 символів): ' "$email"
stty -echo
IFS= read -r first
printf '\nЩе раз: '
IFS= read -r second
stty echo
echo
[ "$first" = "$second" ] || { echo 'Паролі не збігаються, нічого не змінено.'; exit 1; }
printf '%s\n' "$first" | docker compose -f "$(dirname "$0")/compose.yaml" exec -T api node --disable-warning=ExperimentalWarning /app/password.mjs "$email"
