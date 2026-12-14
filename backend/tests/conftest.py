import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.store.local_backend import LocalBackend  # noqa: E402


def make_app(tmp_path, backend=None, **overrides):
    settings = Settings(storage_backend='local', data_dir=tmp_path, start_flusher=False,
                        frontend_dir=Path(__file__).resolve().parents[2] / 'frontend', **overrides)
    return create_app(settings, backend or LocalBackend())


@pytest.fixture
def app(tmp_path):
    return make_app(tmp_path)


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


@pytest.fixture
def db(app, client):
    return app.state.db


def eq(payload, eq_id):
    return next(e for e in payload['state']['equipment'] if e['id'] == eq_id)


def add(client, **kw):
    body = {'name': 'สว่านไฟฟ้า', 'categoryId': 'CAT002', 'quantity': 5}
    body.update(kw)
    res = client.post('/api/equipment', json=body)
    assert res.status_code == 200, res.text
    return res.json()
