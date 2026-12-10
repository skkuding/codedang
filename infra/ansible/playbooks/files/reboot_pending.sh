#!/usr/bin/env bash
# 재부팅이 필요하면 yes, 아니면 no를 출력한다. (os_plan.yml, os_apply.yml)
# Debian에는 update-notifier가 없어 /run/reboot-required가 거의 생기지 않으므로 다음도 본다.
#   - 실행 중인 커널보다 새 커널이 설치됨 (같은 flavor, 예: -amd64)
#   - /run/codedang-reboot-pending: os_apply.yml이 재부팅이 필요한 패키지를 설치한 뒤 만든다.
#     재부팅 전에 멈췄다가 다시 실행해도 재부팅을 빠뜨리지 않게 한다. (/run은 재부팅하면 비워진다)
set -euo pipefail

# 커널 이름에서 버전(과 옛 ABI 번호)을 뗀 나머지가 flavor다.
#   6.12.115+deb13.1-amd64 -> amd64, 6.12.115+deb13.1-cloud-amd64 -> cloud-amd64, 6.1.0-18-amd64 -> amd64
flavor_of() { sed -E 's/^[^-]+-//; s/^[0-9]+-//' <<<"$1"; }

running=$(uname -r)
flavor=$(flavor_of "$running")
newest=""
for f in /boot/vmlinuz-*; do
  [ -e "$f" ] || continue
  v=${f#/boot/vmlinuz-}
  [ "$(flavor_of "$v")" = "$flavor" ] && newest=$(printf '%s\n%s\n' "$newest" "$v" | sed '/^$/d' | sort -V | tail -n 1)
done

if [ -e /run/reboot-required ] || [ -e /run/codedang-reboot-pending ] \
  || { [ -n "$newest" ] && [ "$newest" != "$running" ]; }; then
  echo yes
else
  echo no
fi
