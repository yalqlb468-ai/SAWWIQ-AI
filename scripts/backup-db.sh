#!/usr/bin/env bash
# نسخة احتياطية من قاعدة Supabase (Postgres) — من غير أي مفتاح محفوظ في الملف.
# الاستخدام:
#   DATABASE_URL='postgresql://...' bash scripts/backup-db.sh [مجلد الحفظ]
# ملاحظة: السلسلة بتتقرأ من البيئة وقت التشغيل بس، ومش بتتطبع في أي مخرج.
set -euo pipefail

if [ -z "${DATABASE_URL:-}" ]; then
  echo "لازم DATABASE_URL (سلسلة اتصال Postgres من لوحة Supabase) — مش بتتخزن في الملف." >&2
  exit 2
fi

OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$OUT_DIR/sawwiq-$STAMP.dump"

# 1) النسخة نفسها (صيغة custom عشان تتحمل بـ pg_restore)
pg_dump --format=custom --no-owner --no-privileges --file "$FILE" "$DATABASE_URL"

# 2) التحقق: الملف يتقرأ كأرشيف، وعدد الجداول بيتطبع
TABLES="$(pg_restore --list "$FILE" | grep -c 'TABLE DATA' || true)"
if [ "$TABLES" -lt 1 ]; then
  echo "النسخة فاضية أو تالفة — عدد الجداول: $TABLES" >&2
  exit 3
fi

# 3) البصمة عشان نقدر نتأكد إن الملف ما اتغيرش
HASH="$(sha256sum "$FILE" | cut -d' ' -f1)"

echo "تم: $FILE"
echo "جداول فيها بيانات: $TABLES"
echo "sha256: $HASH"
