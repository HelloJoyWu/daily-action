#!/bin/bash
# 在 backup 容器內執行。loop：每 24 小時備份全部，失敗時重試；db <資料庫>：立即備份一個。
set -uo pipefail
KEEP=30

backup() {
  local db=$1 dir=/backups/$1 file
  mkdir -p "$dir"
  # 每日備份與手動備份不同時進行。兩者都在同一個容器內，鎖放在容器裡，
  # 不依賴個人電腦（Docker Desktop）共用資料夾的檔案鎖
  exec 9>/tmp/worklog-backup.lock
  flock 9
  # 同一秒內重複備份時等下一秒，絕不覆蓋既有的備份
  while file=$dir/$db-$(date +%Y%m%d-%H%M%S).sql.gz; [ -e "$file" ]; do sleep 1; done
  # 先寫到暫存檔，完整成功才改成正式檔名
  if mariadb-dump -h db -uroot --single-transaction "$db" | gzip >"$file.tmp" && gzip -t "$file.tmp"; then
    mv "$file.tmp" "$file"
    echo "已備份 ${file#/backups/}"
    # 只保留最近 $KEEP 份
    ls -1t "$dir"/*.sql.gz | tail -n +$((KEEP + 1)) | xargs -r rm --
  else
    rm -f "$file.tmp"
    echo "備份失敗：$db" >&2
    return 1
  fi
}

case ${1:-} in
  db) backup "$2" ;;
  loop)
    while true; do
      ok=1
      dbs=$(mariadb -h db -uroot -N -e "SHOW DATABASES LIKE 'worklog\_%'") || ok=0
      for db in $dbs; do backup "$db" || ok=0; done
      # 失敗時 5 分鐘後重試，不等到隔天
      if [ $ok = 1 ]; then sleep 86400; else echo "備份沒有全部成功，5 分鐘後重試" >&2; sleep 300; fi
    done
    ;;
  *) echo "用法：backup.sh loop | db <資料庫>" >&2; exit 1 ;;
esac
