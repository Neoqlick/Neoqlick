#!/bin/sh
# Dumps the database to /backups on start and then every BACKUP_INTERVAL_HOURS, deleting dumps
# older than BACKUP_KEEP_DAYS, and mirrors the profile photos to /backups/uploads. Runs as the
# `backup` service of docker-compose.prod.yml; the connection comes from the standard PG* variables.
# Swipe's and Cruising's private media are not mounted here: a removed intimate photo must not
# survive in a backup.
set -eu
umask 077

interval_hours="${BACKUP_INTERVAL_HOURS:-24}"
keep_days="${BACKUP_KEEP_DAYS:-14}"

while true; do
  file="/backups/neoqlick-$(date -u +%Y%m%dT%H%M%SZ).dump"
  # Swipe's Flash, Now and Live tables whose rows must not outlive their end are dumped without their
  # data; `swipe_held_cases` stays in. A pattern that matches no table (the
  # tables do not exist before their migration) is not an error for pg_dump.
  if pg_dump --format=custom --file="$file.tmp" \
    --exclude-table-data=swipe_availabilities --exclude-table-data=swipe_now_choices \
    --exclude-table-data=swipe_flash_views --exclude-table-data=swipe_flash_reactions \
    --exclude-table-data=swipe_flash_answers --exclude-table-data=swipe_live_attendance; then
    mv "$file.tmp" "$file"
    echo "backup written: $file ($(du -h "$file" | cut -f1))"
    # Old dumps are only removed after a new one succeeded, so a failing database never leaves the
    # folder empty. Each dump is checked by name, never by walking /backups: other folders there can
    # belong to root (the sites deploy/switch-to-neoqlick.sh saved in backups/switch-*), BusyBox's
    # find reads them even with -maxdepth 1, and under `set -e` its error used to end this loop
    # (the container restarted and dumped again every minute). A failed prune is only reported.
    for dump in /backups/neoqlick-*.dump; do
      [ -e "$dump" ] || continue
      find "$dump" -maxdepth 0 -mtime +"$keep_days" -exec rm -f {} + ||
        echo "pruning $dump FAILED" >&2
    done
  else
    rm -f "$file.tmp"
    echo "backup FAILED" >&2
  fi

  # Profile photos never change once written: new ones are added to a mirror. Nothing is removed
  # from it. No `-p`: this container runs as another user than the API that owns the files.
  if [ -d /uploads ]; then
    mkdir -p /backups/uploads
    if cp -Ru /uploads/. /backups/uploads/; then
      echo "uploads mirrored: $(find /backups/uploads -type f | wc -l) files"
    else
      echo "uploads mirror FAILED" >&2
    fi
  fi
  sleep "$((interval_hours * 3600))"
done
