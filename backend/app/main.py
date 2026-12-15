"""EQUIPMENT HUB 2.0 — FastAPI application.

    uv run uvicorn app.main:app --host 0.0.0.0 --port 8000   (run from the backend/ folder)

Reads are served from the in-memory cache; writes hit the cache first and are synced
to Google Sheets in the background (see store/database.py).
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Callable, Optional

from fastapi import FastAPI, Query, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import auth, schemas
from .config import Settings
from .constants import APP_VERSION, ROLES, SCHEMA_VERSION
from .errors import AppError
from .services import core, equipment, images, operations, reports
from .store.base import Backend
from .store.database import Database
from .utils import key_

log = logging.getLogger('equipment_hub')
GENERIC_ERROR = 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่หรือติดต่อผู้ดูแลระบบ'


def build_backend(settings: Settings) -> Backend:
    kind = settings.storage_backend
    if kind == 'sql':
        from .store.sql_backend import SqlBackend
        return SqlBackend(settings.sql_url, settings.timezone, settings.backups_dir)
    if kind == 'google':
        from .store.google_backend import GoogleSheetsBackend
        try:
            return GoogleSheetsBackend(settings.spreadsheet_id, settings.credentials_file,
                                       settings.credentials_json)
        except RuntimeError as exc:
            raise RuntimeError(f'{exc}. The default is STORAGE_BACKEND=sql (no Google account needed).') from exc
    from .store.local_backend import LocalBackend
    if kind == 'local':
        return LocalBackend(settings.data_dir / 'local-store.json', settings.backups_dir)
    if kind == 'memory':
        return LocalBackend()
    raise RuntimeError(f'Unknown STORAGE_BACKEND={kind!r} (use sql, google, local or memory)')


def create_app(settings: Settings | None = None, backend: Backend | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    db = Database(
        backend or build_backend(settings),
        journal_path=None if settings.storage_backend == 'memory' else settings.journal_path,
        # a local SQL database is fast: commit each request directly, in one transaction
        sync_writes=settings.storage_backend == 'sql',
        flush_debounce=settings.flush_debounce,
        flush_min_interval=settings.flush_min_interval,
        refresh_seconds=settings.cache_refresh_seconds,
        start_flusher=settings.start_flusher,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        db.start()
        with db.session():
            core.setup(db, settings.owner_email)
        log.info('Cache loaded from %s (%d equipment rows)', db.backend.name, len(db.e.rows))
        yield
        db.stop()

    app = FastAPI(title='Dilion IT API', version=APP_VERSION, lifespan=lifespan)
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    app.state.db = db
    app.state.settings = settings

    # ------------------------------------------------------------------ plumbing
    @app.exception_handler(AppError)
    async def _app_error(_request: Request, exc: AppError):
        return JSONResponse({'detail': exc.message}, status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unexpected(_request: Request, exc: Exception):
        log.exception('Unhandled error', exc_info=exc)
        return JSONResponse({'detail': GENERIC_ERROR}, status_code=500)

    def current_user(request: Request) -> dict:
        return core.get_current_user(db, auth.identity_email(request, settings), settings.owner_email,
                                     settings.default_auth_mode)

    def build_state(user: dict, period: str = 'monthly') -> dict:
        """Everything the UI needs to re-render after a change, in one payload."""
        items = equipment.build_equipment_list(db, user, {'includeInactive': True})
        return {
            'equipment': items,
            'dashboard': reports.get_dashboard(db, user, {'period': period}, items=items),
            'masterData': reports.get_master_data(db),
            'version': db.version,
        }

    def read(request: Request, fn: Callable[[dict], object]):
        with db.session():
            return fn(current_user(request))

    def mutate(request: Request, fn: Callable[[dict], object], period: str = 'monthly') -> dict:
        """Run a write against the cache and answer immediately with the fresh state.
        The Google Sheets write happens afterwards, in the background."""
        with db.session():
            user = current_user(request)
            result = fn(user)
            state = build_state(user, period)
        return {'ok': True, 'result': result, 'state': state, 'sync': db.sync_status()}

    throttle = auth.LoginThrottle()

    def require_admin(user: dict, label: str) -> None:
        core.require_role(user, (ROLES.ADMIN,), label)

    # ------------------------------------------------------------------ auth
    @app.get('/api/auth/config')
    def auth_config():
        with db.lock:
            mode = core.get_auth_mode(db, settings.default_auth_mode)
            return {'googleClientId': settings.google_client_id, 'authMode': mode,
                    'passwordLogin': reports.has_password_users(db),
                    'hasSuperAdmin': reports.has_superadmin(db)}

    @app.post('/api/auth/google')
    def auth_google(body: schemas.GoogleLoginIn, request: Request):
        email = auth.verify_google_credential(body.credential, settings.google_client_id)
        res = JSONResponse({'ok': True, 'email': email})
        auth.set_session_cookie(res, request, email, settings.secret_key)
        return res

    @app.post('/api/auth/login')
    def auth_login(body: schemas.LoginIn, request: Request):
        """Username + password sign-in for the accounts a SuperAdmin created."""
        name = key_(body.username).lower()
        throttle_key = (request.client.host if request.client else '', name)
        wait = throttle.retry_after(throttle_key)
        if wait:
            raise AppError(f'ใส่รหัสผ่านผิดหลายครั้ง กรุณารอ {wait // 60 + 1} นาทีแล้วลองใหม่', 429)
        with db.lock:
            row = reports.find_login_row(db, name)
            user_id, stored = (key_(row[0]), key_(row[6])) if row else ('', '')
        # the slow hash check runs outside the lock so it never blocks other requests
        if stored:
            ok = auth.verify_password(body.password, stored)
        else:
            auth.burn_password_check(body.password)
            ok = False
        if not ok:
            throttle.fail(throttle_key)
            raise AppError('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 401)
        throttle.reset(throttle_key)
        res = JSONResponse({'ok': True})
        auth.set_session_cookie(res, request, auth.user_subject(user_id, stored), settings.secret_key)
        return res

    @app.post('/api/auth/setup')
    def auth_setup(body: schemas.SetupIn, request: Request):
        """First run only: create the first SuperAdmin and sign them in."""
        with db.session():
            created = reports.create_first_superadmin(db, current_user(request), body.data(),
                                                      settings.default_auth_mode)
        res = JSONResponse({'ok': True})
        auth.set_session_cookie(res, request, auth.user_subject(created['userId'], created['passwordHash']),
                                settings.secret_key)
        return res

    @app.post('/api/auth/password')
    def auth_password(body: schemas.PasswordChangeIn, request: Request):
        with db.session():
            user = current_user(request)
            stored = reports.change_own_password(db, user, body.currentPassword, body.newPassword)
        res = JSONResponse({'ok': True})    # the old cookie died with the old password: issue a new one
        auth.set_session_cookie(res, request, auth.user_subject(user['userId'], stored), settings.secret_key)
        return res

    @app.post('/api/auth/logout')
    def auth_logout():
        res = JSONResponse({'ok': True})
        res.delete_cookie(auth.COOKIE_NAME)
        return res

    # ------------------------------------------------------------------ bootstrap & reads
    @app.get('/api/bootstrap')
    def bootstrap(request: Request, period: str = 'monthly'):
        def run(user):
            return {
                'version': APP_VERSION,
                'schemaVersion': SCHEMA_VERSION,
                'appUrl': settings.public_base_url,
                'authMode': core.get_auth_mode(db, settings.default_auth_mode),
                'googleClientId': settings.google_client_id,
                'passwordLogin': reports.has_password_users(db),
                # first run: nobody owns the system yet -> the UI asks to create the SuperAdmin
                'needsSetup': user['role'] == ROLES.ADMIN and not reports.has_superadmin(db),
                'user': user,
                'permissions': core.get_permissions(user['role']),
                **build_state(user, period),
                'sync': db.sync_status(),
            }
        return read(request, run)

    @app.get('/api/equipment')
    def list_equipment(request: Request, search: str = '', categoryId: str = '', category: str = '',
                       trackingType: str = '', status: str = '', locationId: str = '', projectId: str = '',
                       borrower: str = '', lowStockOnly: bool = False, includeInactive: bool = False,
                       page: Optional[int] = None, pageSize: Optional[int] = None):
        filters = {'search': search, 'categoryId': categoryId, 'category': category,
                   'trackingType': trackingType, 'status': status, 'locationId': locationId,
                   'projectId': projectId, 'borrower': borrower, 'lowStockOnly': lowStockOnly,
                   'includeInactive': includeInactive, 'page': page, 'pageSize': pageSize}
        return read(request, lambda u: equipment.build_equipment_list(db, u, filters))

    @app.get('/api/dashboard')
    def dashboard(request: Request, period: str = 'monthly', startDate: str = '', endDate: str = ''):
        return read(request, lambda u: reports.get_dashboard(
            db, u, {'period': period, 'startDate': startDate, 'endDate': endDate}))

    @app.get('/api/master-data')
    def master_data(request: Request):
        return read(request, lambda u: reports.get_master_data(db))

    @app.get('/api/transactions')
    def transactions(request: Request, search: str = '', type: str = 'all', equipmentId: str = '',
                     projectId: str = '', startDate: str = '', endDate: str = '', limit: int = 200):
        filters = {'search': search, 'type': type, 'equipmentId': equipmentId, 'projectId': projectId,
                   'startDate': startDate, 'endDate': endDate, 'limit': limit}
        return read(request, lambda u: reports.get_transactions(db, u, filters))

    @app.get('/api/audit-logs')
    def audit_logs(request: Request, limit: int = 100):
        return read(request, lambda u: reports.get_audit_logs(db, u, {'limit': limit}))

    @app.get('/api/stock-takes')
    def stock_takes(request: Request):
        return read(request, lambda u: reports.get_stock_takes(db, u))

    @app.get('/api/users')
    def users(request: Request):
        return read(request, lambda u: reports.list_users(db, u))

    @app.get('/api/sync/status')
    def sync_status():
        return db.sync_status()

    # ------------------------------------------------------------------ images
    @app.get('/api/images/{name}')
    def image_file(name: str, request: Request):
        read(request, lambda u: None)  # auth check
        path, mime = images.local_file(settings.images_dir, name)
        return FileResponse(path, media_type=mime,
                            headers={'Cache-Control': 'private, max-age=31536000, immutable'})

    @app.get('/api/equipment/{eq_id}/image')
    def equipment_image(eq_id: str, request: Request):
        raw = read(request, lambda u: key_(equipment.find_equipment_row(db, eq_id)[0][4]))
        ref = images.image_src(eq_id, raw)
        if ref.startswith('/api/images/'):
            path, mime = images.local_file(settings.images_dir, ref.rsplit('/', 1)[-1])
        else:
            file_id = images.extract_drive_file_id(raw)
            if not file_id:
                raise AppError('ไม่พบรูปภาพใน Google Drive', 404)
            creds = getattr(db.backend, '_creds', None) or images.drive_credentials(settings)
            path, mime = images.drive_image(settings.image_cache_dir, creds, file_id)
        return FileResponse(path, media_type=mime, headers={'Cache-Control': 'private, max-age=86400'})

    # ------------------------------------------------------------------ equipment writes
    @app.post('/api/equipment')
    def add_equipment(body: schemas.EquipmentIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: equipment.add_equipment(db, u, body.data(), settings.images_dir), period)

    @app.put('/api/equipment/{eq_id}')
    def update_equipment(eq_id: str, body: schemas.EquipmentIn, request: Request, period: str = 'monthly'):
        data = body.data()
        version = data.pop('version', None)
        return mutate(request, lambda u: equipment.update_equipment(
            db, u, eq_id, data, version, settings.images_dir), period)

    @app.post('/api/equipment/{eq_id}/deactivate')
    def deactivate_equipment(eq_id: str, body: schemas.DeleteIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: equipment.soft_delete_equipment(
            db, u, eq_id, body.reason, body.version), period)

    @app.post('/api/equipment/import')
    def import_equipment(body: schemas.ImportIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: equipment.import_equipment_batch(
            db, u, body.rows, settings.images_dir), period)

    @app.post('/api/assets')
    def add_asset(body: schemas.AssetIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: equipment.add_asset_instance(db, u, body.data()), period)

    # ------------------------------------------------------------------ stock movements
    @app.post('/api/loans')
    def borrow(body: schemas.BorrowIn, request: Request, period: str = 'monthly'):
        d = body.data()
        return mutate(request, lambda u: operations.borrow_equipment(
            db, u, d.get('equipmentId'), d.get('borrowerName'), d.get('quantity'), d), period)

    @app.post('/api/loans/{loan_id}/return')
    def return_loan(loan_id: str, body: schemas.ReturnIn, request: Request, period: str = 'monthly'):
        d = body.data()
        return mutate(request, lambda u: operations.return_equipment(
            db, u, d.get('equipmentId'), loan_id, d), period)

    @app.post('/api/stock/receive')
    def receive(body: schemas.StockIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.receive_stock(db, u, body.data()), period)

    @app.post('/api/stock/issue')
    def issue(body: schemas.StockIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.issue_stock(db, u, body.data()), period)

    @app.post('/api/stock/adjust')
    def adjust(body: schemas.AdjustIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.adjust_stock(db, u, body.data()), period)

    @app.post('/api/projects/assign')
    def assign(body: schemas.AssignIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.assign_project(db, u, body.data()), period)

    @app.post('/api/projects/return')
    def project_return(body: schemas.ProjectReturnIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.return_project(db, u, body.data()), period)

    @app.post('/api/transfers')
    def transfer(body: schemas.TransferIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.transfer_asset(db, u, body.data()), period)

    @app.post('/api/condition')
    def condition(body: schemas.ConditionIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.change_condition(db, u, body.data()), period)

    @app.post('/api/stock-takes')
    def submit_stock_take(body: schemas.StockTakeIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.submit_stock_take(db, u, body.data()), period)

    @app.post('/api/stock-takes/{stock_take_id}/decision')
    def decide_stock_take(stock_take_id: str, body: schemas.DecisionIn, request: Request,
                          period: str = 'monthly'):
        return mutate(request, lambda u: operations.approve_stock_take(
            db, u, stock_take_id, body.approve, body.reason), period)

    @app.post('/api/transactions/{tx_id}/reverse')
    def reverse(tx_id: str, body: schemas.ReverseIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: operations.reverse_transaction(
            db, u, tx_id, body.reason, body.requestId), period)

    # ------------------------------------------------------------------ settings
    @app.post('/api/master-data')
    def save_master_data(body: schemas.MasterDataIn, request: Request, period: str = 'monthly'):
        return mutate(request, lambda u: reports.save_master_data(db, u, body.data()) and None, period)

    @app.post('/api/users')
    def save_user(body: schemas.UserIn, request: Request):
        return read(request, lambda u: reports.save_user(db, u, body.data()))

    @app.put('/api/settings/auth-mode')
    def save_auth_mode(body: schemas.AuthModeIn, request: Request):
        return read(request, lambda u: reports.save_auth_mode(db, u, body.mode, settings.default_auth_mode))

    # ------------------------------------------------------------------ admin tools
    @app.post('/api/admin/backup')
    def backup(request: Request):
        def run(user):
            require_admin(user, 'สำรองฐานข้อมูล')
            if not db.flush_once():
                raise AppError('ยังซิงก์ข้อมูลล่าสุดไปยัง Google Sheets ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง', 503)
            info = db.backend.backup('Manual-Backup')
            core.append_audit(db, user, 'BACKUP_DATABASE', info.get('fileId', ''), None, info,
                              'สำรองข้อมูลฐานข้อมูล')
            return info
        return read(request, run)

    @app.post('/api/admin/reconcile')
    def reconcile(body: schemas.ReconcileIn, request: Request, period: str = 'monthly'):
        def run(user):
            require_admin(user, 'ตรวจสอบและกู้คืนความสอดคล้องยอดคงเหลือ')
            return core.reconcile_ledger(db, fix=body.fix)
        return mutate(request, run, period)

    @app.get('/api/admin/validate-legacy')
    def validate_legacy(request: Request):
        def run(user):
            require_admin(user, 'ตรวจสอบข้อมูลก่อน Migrate')
            return core.validate_legacy_data(db)
        return read(request, run)

    @app.post('/api/admin/migrate')
    def migrate(body: schemas.MigrateIn, request: Request, period: str = 'monthly'):
        def run(user):
            if db.users.last_row() > 1:
                require_admin(user, 'รัน Migration v2')
            return core.migrate_to_v2(db, body.data())
        return mutate(request, run, period)

    @app.post('/api/admin/reload')
    def reload_cache(request: Request, period: str = 'monthly'):
        """Re-read Google Sheets into the cache (use after editing the sheet by hand)."""
        def run(user):
            require_admin(user, 'โหลดข้อมูลใหม่จาก Google Sheets')
            db.reload()
            return {'reloaded': True}
        return mutate(request, run, period)

    @app.get('/api/admin/alert-digest')
    def alert_digest(request: Request):
        def run(user):
            core.require_role(user, ROLES.STAFF, 'ดูสรุปแจ้งเตือน')
            return reports.build_alert_digest(db)
        return read(request, run)

    @app.get('/api/health')
    def health():
        return {'ok': True, 'version': APP_VERSION, **db.sync_status()}

    # ------------------------------------------------------------------ frontend (static)
    if settings.frontend_dir.is_dir():
        @app.middleware('http')
        async def _static_cache(request: Request, call_next):
            response = await call_next(request)
            path = request.url.path
            if path.startswith(('/_next/static/', '/vendor/')):     # content-hashed build files
                response.headers.setdefault('Cache-Control', 'public, max-age=31536000, immutable')
            elif path.startswith('/fonts/'):
                response.headers.setdefault('Cache-Control', 'public, max-age=2592000')
            elif not path.startswith('/api/'):
                response.headers.setdefault('Cache-Control', 'no-cache')
            return response

        app.mount('/', StaticFiles(directory=settings.frontend_dir, html=True), name='frontend')

    return app


def _lazy_app() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s')
    return create_app()


def __getattr__(name: str):
    # `uvicorn app.main:app` — build the app on first access so tests can import this
    # module (and call create_app with their own settings) without touching Google.
    if name == 'app':
        app = _lazy_app()
        globals()['app'] = app
        return app
    raise AttributeError(name)
