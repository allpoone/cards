#!/usr/bin/env bash
# ALL PO ONE — 사이트 배포 스크립트
# 사용법: ./deploy.sh "커밋 메시지"
set -euo pipefail
cd "$(dirname "$0")"

# 항상 main 브랜치에서 작업합니다.
git checkout main >/dev/null 2>&1 || { echo "! main 브랜치를 찾을 수 없습니다."; exit 1; }

CUR=$(git rev-parse --abbrev-ref HEAD)
if [ "$CUR" != "main" ]; then echo "! main 브랜치로 전환하지 못했습니다 (현재: $CUR)"; exit 1; fi

MSG="${1:-사이트 업데이트}"

# 캐시 무효화: css/js 주소의 ?v= 값을 매번 새로 바꿉니다.
VER=$(date +%Y%m%d%H%M)
for f in index.html admin.html; do
  [ -f "$f" ] || continue
  sed -i -E \
    -e "s/(styles\.css\?v=)[0-9A-Za-z]+/\1$VER/g" \
    -e "s/(admin\.css\?v=)[0-9A-Za-z]+/\1$VER/g" \
    -e "s/(cards\.js\?v=)[0-9A-Za-z]+/\1$VER/g" \
    -e "s/(store\.js\?v=)[0-9A-Za-z]+/\1$VER/g" \
    -e "s/(app\.js\?v=)[0-9A-Za-z]+/\1$VER/g" \
    -e "s/(shop\.js\?v=)[0-9A-Za-z]+/\1$VER/g" \
    -e "s/(admin\.js\?v=)[0-9A-Za-z]+/\1$VER/g" \
    "$f"
done

git add -A
if git diff --cached --quiet; then
  echo "· 변경 사항이 없습니다."
else
  git commit -m "$MSG"
fi

echo "· main 푸시"
git push origin main
echo "· gh-pages(배포 브랜치) 푸시"
if ! git push origin main:gh-pages 2>/dev/null; then
  # gh-pages 는 main 과 계보가 다른(orphan) 배포 전용 브랜치입니다.
  # main 의 파일 내용을 그대로 얹은 새 배포 커밋을 만들어 올립니다.
  # (gh-pages 에만 있는 파일은 지우지 않고 그대로 둡니다.)
  echo "  · gh-pages 가 main 과 계보가 달라, main 내용으로 배포 커밋을 새로 만듭니다"
  git fetch -q origin gh-pages
  TMPB="gh-pages-deploy-$$"
  git branch -f "$TMPB" FETCH_HEAD
  git checkout -q "$TMPB"
  git checkout -q main -- .
  git add -A
  if git diff --cached --quiet; then
    echo "  · gh-pages 에 반영할 변경이 없습니다"
  else
    git commit -q -m "deploy: $MSG (main $(git rev-parse --short main))"
    git push origin HEAD:gh-pages
  fi
  git checkout -q main
  git branch -D "$TMPB" >/dev/null
fi

echo "· 완료 — 1~2분 뒤 사이트에 반영됩니다."
