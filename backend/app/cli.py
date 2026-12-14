"""Command-line helpers.

    uv run python -m app.cli digest            # print the overdue / low-stock digest
    uv run python -m app.cli digest --send     # e-mail it to Admin + Storekeeper users (needs SMTP_* settings)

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
    args = parser.parse_args(argv)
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
