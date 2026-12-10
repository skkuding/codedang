#!/usr/bin/env bash
# 업데이트로 교체되거나 지워진 공유 라이브러리(.so)의 옛 파일을 아직 메모리에 올려 쓰고 있는 프로세스 이름을 출력한다. (os_apply.yml)
# 예: OpenSSL을 업데이트해도 재시작하지 않은 서비스는 옛 라이브러리를 계속 쓴다.
# 다른 프로세스의 /proc/<pid>/maps를 읽으므로 root로 실행한다. 아무것도 바꾸지 않는다.
#
# "(deleted)"로 보이는 매핑 중, 그 파일이 있던 디렉터리가 지금 같은 파일시스템(장치 번호)에 있는 것만 센다.
#   - 파일 이름에 버전이 들어 있어 업데이트 뒤 같은 경로가 없어진 경우(libz.so.1.3.1 -> 1.3.2)도 잡는다.
#   - 부팅 때 initramfs에서 시작한 프로세스(plymouthd 등)는 initramfs가 지워져 "(deleted)"로 보이지만
#     장치 번호가 달라 제외한다. 컨테이너 안의 파일(overlayfs)도 장치 번호가 달라 제외된다.
set -euo pipefail

# /proc/<pid>/maps의 장치(16진 major:minor)를 stat %d와 같은 값(glibc makedev)으로 바꾼다.
encode_dev() {
  local major=$((16#${1%%:*})) minor=$((16#${1##*:}))
  echo $(((minor & 0xff) | ((major & 0xfff) << 8) | ((minor & ~0xff) << 12) | ((major & ~0xfff) << 32)))
}

for maps in /proc/[0-9]*/maps; do
  pid=${maps#/proc/}
  pid=${pid%/maps}
  # 형식: 주소 권한 오프셋 장치 inode 경로 (deleted)
  while read -r _ _ _ dev _ path; do
    path=${path% (deleted)}
    dir=${path%/*}
    [ -d "$dir" ] || continue
    if [ "$(stat -L -c '%d' "$dir" 2>/dev/null)" = "$(encode_dev "$dev")" ]; then
      cat "/proc/$pid/comm" 2>/dev/null || true
      break
    fi
  done < <(grep -E '\.so([.][0-9]+)* \(deleted\)$' "$maps" 2>/dev/null || true)
done | LC_ALL=C sort -u
