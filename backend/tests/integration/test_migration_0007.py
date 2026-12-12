from pathlib import Path
from types import SimpleNamespace

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from database.session import database
from database.upgrade import upgrade


def _upgrade_to_0006(engine):
    config = Config()
    config.set_main_option(
        'script_location', str(Path(__file__).parents[2] / 'database/migrations')
    )
    with engine.begin() as connection:
        config.attributes['connection'] = connection
        command.upgrade(config, '0006_record_reminders')


def _seed_user(connection, user_id, username, email, password_identifier=None):
    stamp = '2026-10-09 09:00:00'
    connection.execute(
        text(
            'INSERT INTO cb_users '
            '(id, username, email, display_name, avatar, bio, is_active, is_staff, is_superuser, '
            'credential_version, create_time, update_time) '
            'VALUES (:id, :username, :email, :display_name, :avatar, :bio, 1, 0, 0, 0, :ts, :ts)'
        ),
        {
            'id': user_id,
            'username': username,
            'email': email,
            'display_name': username,
            'avatar': '',
            'bio': '',
            'ts': stamp,
        },
    )
    if password_identifier is not None:
        connection.execute(
            text(
                'INSERT INTO cb_identities '
                '(user_id, identity_type, identifier, credential, provider, provider_user_id, '
                'is_verified, is_primary, create_time, update_time) '
                'VALUES (:uid, :itype, :ident, :cred, :prov, :puid, 1, 1, :ts, :ts)'
            ),
            {
                'uid': user_id,
                'itype': 'password',
                'ident': password_identifier,
                'cred': 'dummy-hash',
                'prov': '',
                'puid': '',
                'ts': stamp,
            },
        )


def test_upgrade_0007_normalizes_emails_syncs_identities_and_creates_email_codes(tmp_path):
    engine, _ = database(
        SimpleNamespace(database_url='sqlite:///' + (tmp_path / 'migrate_ok.sqlite3').as_posix())
    )
    try:
        _upgrade_to_0006(engine)
        with engine.begin() as connection:
            _seed_user(connection, 1, 'cone', ' 1183008540@QQ.COM ', password_identifier='cone')
            _seed_user(connection, 4, 'demo', 'Demo@Example.COM', password_identifier='demo')
            # Ensure child rows survive SQLite migration without FK cascade deletion.
            connection.execute(
                text(
                    'INSERT INTO cb_bbtalks (user_id, uid, content, visibility, attachments, context, is_pinned, create_time, update_time) '
                    "VALUES (1, 'rec-cone-1', 'preserved', 'private', '[]', '{}', 0, '2026-10-09 09:00:00', '2026-10-09 09:00:00')"
                )
            )
            connection.execute(
                text(
                    'INSERT INTO cb_password_recovery (user_id, code_hash, email, credential_version, expires_at) '
                    "VALUES (1, 'abc', '1183008540@QQ.COM', 0, '2026-10-09 09:15:00')"
                )
            )

        upgrade(engine)
        upgrade(engine)

        inspector = inspect(engine)
        tables = set(inspector.get_table_names())
        assert 'cb_email_codes' in tables
        assert 'cb_password_recovery' not in tables

        email_code_cols = {col['name'] for col in inspector.get_columns('cb_email_codes')}
        assert {
            'id',
            'email',
            'purpose',
            'user_id',
            'code_hash',
            'attempts',
            'max_attempts',
            'created_at',
            'expires_at',
            'consumed_at',
        } <= email_code_cols

        with engine.connect() as connection:
            assert (
                connection.execute(text('SELECT version_num FROM alembic_version')).scalar_one()
                == '0007_email_only_auth'
            )
            users = connection.execute(
                text('SELECT id, username, email FROM cb_users ORDER BY id')
            ).all()
            assert users == [
                (1, 'cone', '1183008540@qq.com'),
                (4, 'demo', 'demo@example.com'),
            ]
            identities = connection.execute(
                text(
                    "SELECT user_id, identifier FROM cb_identities WHERE identity_type = 'password' ORDER BY user_id"
                )
            ).all()
            assert identities == [
                (1, '1183008540@qq.com'),
                (4, 'demo@example.com'),
            ]
            assert connection.execute(text('SELECT count(*) FROM cb_bbtalks')).scalar_one() == 1

        # Verify expected indexes on cb_email_codes and cb_users
        email_code_indexes = {idx['name'] for idx in inspector.get_indexes('cb_email_codes')}
        assert {
            'ix_cb_email_codes_user_id',
            'ix_cb_email_codes_lookup',
            'ix_cb_email_codes_expires',
        } <= email_code_indexes

        with pytest.raises(IntegrityError), engine.begin() as connection:
            _seed_user(connection, 5, 'dup', 'demo@example.com')
    finally:
        engine.dispose()


def test_upgrade_0007_handles_swapped_password_identifiers(tmp_path):
    engine, _ = database(
        SimpleNamespace(database_url='sqlite:///' + (tmp_path / 'swapped.sqlite3').as_posix())
    )
    try:
        _upgrade_to_0006(engine)
        with engine.begin() as connection:
            _seed_user(connection, 1, 'u1', 'a@example.com', password_identifier='b@example.com')
            _seed_user(connection, 2, 'u2', 'b@example.com', password_identifier='a@example.com')

        upgrade(engine)

        with engine.connect() as connection:
            identities = connection.execute(
                text(
                    "SELECT user_id, identifier FROM cb_identities WHERE identity_type = 'password' ORDER BY user_id"
                )
            ).all()
            assert identities == [(1, 'a@example.com'), (2, 'b@example.com')]
    finally:
        engine.dispose()


@pytest.mark.parametrize('scenario', ['empty', 'whitespace', 'duplicate'])
def test_upgrade_0007_fails_fast_on_empty_or_duplicate_email(tmp_path, scenario):
    engine, _ = database(
        SimpleNamespace(database_url='sqlite:///' + (tmp_path / f'{scenario}.sqlite3').as_posix())
    )
    try:
        _upgrade_to_0006(engine)
        with engine.begin() as connection:
            if scenario == 'empty':
                _seed_user(connection, 1, 'cone', 'cone@example.com', password_identifier='cone')
                _seed_user(connection, 2, 'bad_empty', '', password_identifier='bad_empty')
                expected_marker = 'bad_empty'
            elif scenario == 'whitespace':
                _seed_user(connection, 1, 'cone', 'cone@example.com', password_identifier='cone')
                _seed_user(connection, 2, 'bad_space', '   ', password_identifier='bad_space')
                expected_marker = 'bad_space'
            else:
                _seed_user(connection, 1, 'first_dup', 'Same@Example.com', password_identifier='first_dup')
                _seed_user(connection, 2, 'second_dup', 'same@example.com', password_identifier='second_dup')
                expected_marker = 'second_dup'

        with pytest.raises(RuntimeError) as raised:
            upgrade(engine)
        assert expected_marker in str(raised.value)

        inspector = inspect(engine)
        assert 'cb_email_codes' not in inspector.get_table_names()
        assert 'cb_password_recovery' in inspector.get_table_names()
        with engine.connect() as connection:
            assert (
                connection.execute(text('SELECT version_num FROM alembic_version')).scalar_one()
                == '0006_record_reminders'
            )
    finally:
        engine.dispose()
