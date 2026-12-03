# The compose `backup` service: PostgreSQL client tools (same version as the server) plus what the
# backup script needs for encryption (age), cloud kassa snapshots (sqlite3) and the copy to another
# place (rclone).
FROM postgres:18-alpine

RUN apk add --no-cache age sqlite rclone
