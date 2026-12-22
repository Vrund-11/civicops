#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-./backups/$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$BACKUP_DIR"

: "${DATABASE_URL:?DATABASE_URL must be set}"

echo "Backing up PostgreSQL to $BACKUP_DIR/civicops.dump ..."
pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL" -f "$BACKUP_DIR/civicops.dump"

if command -v mc >/dev/null 2>&1 && [[ -n "${S3_ENDPOINT:-}" ]]; then
  echo "Mirroring MinIO bucket ${S3_BUCKET:-civicops-attachments}..."
  mc alias set civicops-backup "$S3_ENDPOINT" "${S3_ACCESS_KEY}" "${S3_SECRET_KEY}"
  mc mirror "civicops-backup/${S3_BUCKET:-civicops-attachments}" "$BACKUP_DIR/minio"
fi

echo "Backup complete: $BACKUP_DIR"
