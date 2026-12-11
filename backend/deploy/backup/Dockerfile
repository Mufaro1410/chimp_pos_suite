# The ChimpPOS backup container: pg_dump/pg_restore 17 (they read databases from Postgres 9.2 to 17),
# a scratch Postgres to prove each backup restores, age for encryption, and the AWS CLI.
FROM postgres:17-alpine
RUN apk add --no-cache aws-cli age curl tzdata \
 && mkdir -p /backups && chown postgres:postgres /backups
COPY backup.sh /usr/local/bin/backup.sh
USER postgres
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/backup.sh"]
CMD ["schedule"]
