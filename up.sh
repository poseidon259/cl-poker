#!/usr/bin/env bash
# Giải nén file zip mới trong repo, commit và push. Chạy: bash up.sh
main() {
  set -euo pipefail
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  git pull --ff-only

  shopt -s nullglob
  local zips=(*.zip)
  if [ ${#zips[@]} -eq 0 ]; then echo "LỖI: không thấy file zip nào trong repo."; exit 1; fi
  if [ ${#zips[@]} -gt 1 ]; then
    echo "LỖI: có nhiều file zip, hãy xóa bớt và chỉ giữ bản mới nhất:"; printf '  %s\n' "${zips[@]}"; exit 1
  fi

  local tmp; tmp=$(mktemp -d)
  unzip -q "${zips[0]}" -d "$tmp"
  if [ ! -f "$tmp/poker-web/package.json" ]; then echo "LỖI: file zip không đúng, chưa thay đổi gì."; exit 1; fi
  cp -r "$tmp/poker-web/." .
  rm -rf "$tmp" poker-web "${zips[0]}"

  git add -A
  git commit -qm "Cập nhật game"
  git push
  echo "XONG: đã đẩy bản mới lên GitHub."
}
main "$@"; exit
