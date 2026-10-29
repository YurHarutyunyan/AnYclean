#!/bin/sh
# Mirrors the photos on the server disk to the backup bucket (run by the photo-backup service, DEPLOY.md).
# Two guards so a mistake on the server cannot wipe the backup:
#  - an empty (or missing) source is refused while the backup has files (a fresh volume, a wrong mount);
#  - one run deletes at most PHOTO_BACKUP_MAX_DELETE files from the backup (default 100; rclone stops past that).
set -eu

src="${1:-/data/uploads}"
dest="${2:?destination missing}"
max_delete="${PHOTO_BACKUP_MAX_DELETE:-100}"

# Number of files under a path; 0 when it doesn't exist.
count() {
  rclone lsf -R --files-only "$1" 2>/dev/null | wc -l | tr -d ' ' || echo 0
}

have_src="$(count "$src")"
have_dest="$(count "$dest")"
if [ "$have_src" -eq 0 ] && [ "$have_dest" -gt 0 ]; then
  echo "Refusing to sync: $src is empty or missing but the backup has $have_dest files." >&2
  echo "If the photos were really all removed, empty the backup by hand: rclone purge $dest" >&2
  exit 1
fi

echo "Photos: $have_src on the server, $have_dest in the backup (deleting at most $max_delete)."
exec rclone sync --max-delete "$max_delete" "$src" "$dest"
