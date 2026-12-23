#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:?Usage: restore.sh <backup-dir> <target-database-url>}"
TARGET_DB_URL="${2:?Usage: restore.sh <backup-dir> <target-database-url>}"

echo "Restoring PostgreSQL from $BACKUP_DIR/civicops.dump ..."
pg_restore --clean --if-exists --no-owner --no-privileges -d "$TARGET_DB_URL" "$BACKUP_DIR/civicops.dump"

if command -v mc >/dev/null 2>&1 && [[ -d "$BACKUP_DIR/minio" && -n "${S3_ENDPOINT:-}" ]]; then
  echo "Restoring MinIO bucket ${S3_BUCKET:-civicops-attachments}..."
  mc alias set civicops-restore "$S3_ENDPOINT" "${S3_ACCESS_KEY}" "${S3_SECRET_KEY}"
  mc mirror "$BACKUP_DIR/minio" "civicops-restore/${S3_BUCKET:-civicops-attachments}"
fi

echo "Restore complete."
