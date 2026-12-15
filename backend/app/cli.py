"""Command-line helpers.

    uv run python -m app.cli digest            # print the overdue / low-stock digest
    uv run python -m app.cli digest --send     # e-mail it to Admin + Storekeeper users (needs SMTP_* settings)

    uv run python -m app.cli create-superadmin <username>   # create a SuperAdmin / reset its password
                                                            # (restart the server afterwards)

Schedule `digest --send` with cron / systemd-timer to replace the Apps Script time-driven trigger.
Enable it by setting the Config sheet row ENABLE_EMAIL_ALERTS = true.
"""
from __future__ import annotations

import argparse
import smtplib
import sys
from email.message import EmailMessage

from .config import Settings
from .main import build_backend
from .services import reports
from .store.database import Database
from .utils import bool_


def run_digest(send: bool) -> int:
    settings = Settings.from_env()
    db = Database(build_backend(settings), journal_path=None, start_flusher=False)
    db.start()
    with db.session():
        digest = reports.build_alert_digest(db)
        enabled = bool_(db.prop('ENABLE_EMAIL_ALERTS'), False)
    # The "sent today" marker is a local file: this command must never write to the sheet,
    # because the running server owns all writes (its cache would not see ours).
    marker = settings.data_dir / 'digest-last-sent.txt'
    already = marker.is_file() and marker.read_text().strip() == digest['date']
    print(digest['body'])
    if not send:
        return 0
    if not enabled:
        print('\n[not sent] ENABLE_EMAIL_ALERTS is not true in the Config sheet')
    elif already:
        print('\n[not sent] already sent today')
    elif not digest['hasAlerts'] or not digest['recipients']:
        print('\n[not sent] nothing to report or no recipients')
    elif not settings.smtp_host:
        print('\n[not sent] SMTP_HOST is not configured')
        return 1
    else:
        msg = EmailMessage()
        msg['Subject'] = digest['subject']
        msg['From'] = settings.smtp_from or settings.smtp_user
        msg['To'] = ', '.join(digest['recipients'])
        msg.set_content(digest['body'])
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=30) as smtp:
            smtp.starttls()
            if settings.smtp_user:
                smtp.login(settings.smtp_user, settings.smtp_password)
            smtp.send_message(msg)
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(digest['date'])
        print(f'\n[sent] to {len(digest["recipients"])} recipient(s)')
    return 0


def create_superadmin(username: str, password: str | None) -> int:
    """Recovery path when nobody can sign in: writes straight to the store, so the running
    server (which keeps its own cache) must be restarted afterwards."""
    import getpass

    from . import auth
    from .constants import ROLES
    from .utils import key_, next_id
    settings = Settings.from_env()
    username = key_(username).lower()
    if not auth.USERNAME_RE.match(username):
        print('username: 3-32 characters from a-z 0-9 . _ -')
        return 1
    if password is None:
        password = getpass.getpass('New password: ')
        if getpass.getpass('Repeat password: ') != password:
            print('passwords do not match')
            return 1
    try:
        stored = auth.hash_password(auth.check_password_rules(password))
    except Exception as exc:
        print(getattr(exc, 'message', exc))
        return 1
    db = Database(build_backend(settings), journal_path=None, start_flusher=False, sync_writes=True)
    db.start()
    with db.session():
        rows = db.users.rows
        idx = next((i for i, r in enumerate(rows) if key_(r[0]) and key_(r[5]).lower() == username), -1)
        if idx >= 0:
            db.users.write(idx + 2, 4, [[ROLES.SUPERADMIN, True, username, stored]])
            action = 'password reset, role set to SuperAdmin'
        else:
            new_id = next_id({key_(r[0]) for r in rows}, 'USR', 3)
            db.users.append([new_id, '', username, ROLES.SUPERADMIN, True, username, stored])
            action = f'created as {new_id}'
    if not db.flush_once():
        print('could not write to the data store: ' + (db.sync_status().get('lastError') or 'unknown error'))
        return 1
    print(f'SuperAdmin "{username}": {action}. Restart the server so it picks up the change.')
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog='python -m app.cli')
    sub = parser.add_subparsers(dest='command', required=True)
    digest = sub.add_parser('digest', help='overdue loans + low stock summary')
    digest.add_argument('--send', action='store_true', help='e-mail the digest via SMTP')
    eq = sub.add_parser('import-equipment', help='import a JSON array of equipment rows into the SQL database')
    eq.add_argument('file')
    eq.add_argument('--force', action='store_true')
    sync = sub.add_parser('sync-equipment', help='update the SQL database from an equipment JSON file (match by ID)')
    sync.add_argument('file')
    sync.add_argument('--set-quantity', action='store_true', help='also adjust stock so totals match the file')
    sync.add_argument('--dry-run', action='store_true', help='only show what would change')
    store = sub.add_parser('import-store', help='copy all data from Google Sheets / the local JSON store into SQL')
    store.add_argument('source', choices=['google', 'local'])
    store.add_argument('--force', action='store_true')
    sa = sub.add_parser('create-superadmin', help='create a SuperAdmin account or reset its password')
    sa.add_argument('username')
    sa.add_argument('--password', help='omit to be asked for it (recommended)')
    args = parser.parse_args(argv)
    if args.command == 'create-superadmin':
        return create_superadmin(args.username, args.password)
    if args.command == 'digest':
        return run_digest(args.send)
    from . import importer
    settings = Settings.from_env()
    if args.command == 'sync-equipment':
        r = importer.sync_equipment_json(settings, args.file, args.set_quantity, args.dry_run)
        print(('[dry run - nothing written]\n' if r['dryRun'] else '') +
              f"added {len(r['added'])} | updated {len(r['updated'])} | unchanged {r['unchanged']} | "
              f"quantity adjusted {len(r['quantityAdjusted'])} | quantity differs {len(r['quantityDiffers'])} | "
              f"skipped {len(r['skipped'])}")
        for key in ('added', 'updated', 'quantityAdjusted', 'quantityDiffers', 'skipped'):
            for item in r[key][:50]:
                print(f'  {key}: {item}')
        if r['quantityDiffers'] and not args.set_quantity:
            print('  (re-run with --set-quantity to make stock totals match the file)')
        return 0
    if args.command == 'import-equipment':
        n = importer.import_equipment_json(settings, args.file, args.force)
        print(f'Imported {n} equipment row(s) into {settings.sql_url}. Start the server to build the stock ledger.')
    else:
        for title, n in importer.import_store(settings, args.source, args.force).items():
            print(f'{n:6d}  {title}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
