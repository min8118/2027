#!/usr/bin/env bash
# DB 변경 파일(마이그레이션) 안전 검사: 데이터를 지울 수 있는 명령이 있으면 배포를 멈춤
# 정말 필요한 경우 그 파일에 "-- allow-destructive: 사유" 한 줄을 넣으면 통과 (배포 직전 백업은 그대로 실행됨)
set -u
dir="${1:-supabase/migrations}"
bad=0
for f in "$dir"/*.sql; do
  [ -e "$f" ] || continue
  [ "$(basename "$f")" = "20261205000000_init.sql" ] && continue      # 최초 설치 파일(데이터 보존 검증됨)
  grep -qi "allow-destructive" "$f" && { echo "허용 표시 있음: $f"; continue; }
  hits=$(grep -Ein '(drop[[:space:]]+(table|schema|database|column)|truncate[[:space:]]|delete[[:space:]]+from[[:space:]]+[a-z_."]+[[:space:]]*;)' "$f" || true)
  if [ -n "$hits" ]; then
    echo "::error file=$f::데이터를 지울 수 있는 명령이 있어 배포를 멈췄습니다."
    echo "$hits"
    bad=1
  fi
done
[ $bad -eq 0 ] && echo "검사 통과: 데이터를 지우는 명령 없음"
exit $bad
