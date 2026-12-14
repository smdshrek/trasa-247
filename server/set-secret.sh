#!/bin/sh
# Записує один секрет у ~/trasa247/api.env і перезапускає сервер. Значення вводить власник:
# воно не показується на екрані й не лишається в історії команд.
#   sh ~/trasa247/site/server/set-secret.sh ADMIN_KEY
set -eu
trap 'stty echo 2>/dev/null || true' EXIT
trap 'exit 1' INT TERM
name=${1:?Вкажіть назву змінної, наприклад ADMIN_KEY}
file="$HOME/trasa247/api.env"
printf '%s (вставте й натисніть Enter): ' "$name"
stty -echo
read -r value
stty echo
echo
[ -n "$value" ] || { echo 'Порожньо, нічого не змінено.'; exit 1; }
case $value in *\'*) echo "Значення не може містити апостроф (')."; exit 1;; esac
if [ "$name" = ADMIN_KEY ] && [ "${#value}" -lt 16 ]; then echo 'Ключ власника має бути не коротший за 16 символів.'; exit 1; fi
umask 077
touch "$file"
{ grep -v "^$name=" "$file" || true; printf "%s='%s'\n" "$name" "$value"; } > "$file.new"
mv "$file.new" "$file"
docker compose -f "$(dirname "$0")/compose.yaml" up -d
echo 'Записано.'
