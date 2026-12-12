import json
from unittest.mock import patch

import pytest
from sqlalchemy import func, select

from cli import commands as cli
from models import BBTalk, Comment, Identity, StorageConfig, Tag, User
from services.security import create_user, verify_password


def test_initialization_is_idempotent_and_demo_opt_in(app,monkeypatch,capsys):
    monkeypatch.setenv('CREATE_DEMO_USER','false')
    monkeypatch.setenv('ADMIN_EMAIL','native-admin@example.com')
    monkeypatch.setenv('ADMIN_PASSWORD','provided-password')
    with app.state.sessions() as db:
        cli.initialize(db,app.state.settings)
        monkeypatch.setenv('ADMIN_PASSWORD','must-not-reset')
        cli.initialize(db,app.state.settings)
        user=db.scalar(select(User).where(User.email=='native-admin@example.com'))
        identity=db.scalar(select(Identity).where(Identity.user_id==user.id))
        assert user.is_staff and user.is_superuser
        assert verify_password('provided-password',identity.credential)
        assert not db.scalar(select(User).where(User.email=='demo@example.com'))
        monkeypatch.setenv('CREATE_DEMO_USER','true')
        cli.initialize(db,app.state.settings)
        count=db.scalar(select(func.count()).select_from(BBTalk))
        assert count==240
        demo=db.scalar(select(User).where(User.email=='demo@example.com'))
        demo_identity=db.scalar(select(Identity).where(Identity.user_id==demo.id))
        assert demo.is_active and not demo.is_staff and not demo.is_superuser
        assert verify_password('demo123',demo_identity.credential)
        assert db.scalar(select(func.count()).select_from(Tag).where(Tag.user_id==demo.id))==19
        assert db.scalar(select(func.count()).select_from(Comment).where(Comment.user_id==demo.id))>=100
        cli.initialize(db,app.state.settings)
        assert db.scalar(select(func.count()).select_from(BBTalk))==count
    assert 'provided-password' not in capsys.readouterr().out


def test_generated_credential_reused_and_not_logged(app,monkeypatch,capsys):
    monkeypatch.delenv('ADMIN_PASSWORD',raising=False)
    monkeypatch.setenv('ADMIN_EMAIL','generated-admin@example.com')
    with app.state.sessions() as db:
        cli.initialize(db,app.state.settings)
        password,path=cli.initial_credential(app.state.settings,'generated-admin@example.com')
        assert len(password)>=24
        assert cli.initial_credential(app.state.settings,'generated-admin@example.com')==(password,path)
        assert json.loads(path.read_text())['password']==password
        with pytest.raises(ValueError): cli.initial_credential(app.state.settings,'another@example.com')
    assert password not in capsys.readouterr().out


def test_cli_commands_on_disposable_database(app,monkeypatch,capsys):
    monkeypatch.setattr(cli,'Settings',lambda:app.state.settings)
    cli.main(['check'])
    cli.main(['migrate'])
    monkeypatch.setenv('ADMIN_PASSWORD','cli-admin-password')
    cli.main(['init'])
    with patch('cli.commands.getpass.getpass',return_value='new-account-password'):
        cli.main(['create-user','cli-user@example.com','--admin','--display-name','CLI User'])
    with app.state.sessions() as db:
        user=db.scalar(select(User).where(User.email=='cli-user@example.com'))
        assert user.is_staff and user.display_name=='CLI User'
        config=StorageConfig(user_id=user.id,name='plain',s3_secret_access_key='plaintext')
        db.add(config); db.commit(); config_id=config.id
    cli.main(['encrypt-storage-secrets'])
    with app.state.sessions() as db:
        assert db.get(StorageConfig,config_id).s3_secret_access_key.startswith('enc:v1:')
    cli.main(['backup','--user-id',str(app.state.owner_id),'--dry-run'])
    cli.main(['backup','--dry-run'])
    cli.main(['backup','--user-id',str(app.state.owner_id),'--keep','1'])
    with pytest.raises(SystemExit): cli.main(['backup','--keep','0'])
    with patch('cli.commands.code.interact') as shell:
        cli.main(['shell']); assert 'db' in shell.call_args.kwargs['local']


def test_config_paths_and_secret_reuse(tmp_path,monkeypatch):
    from core.config import Settings, secret_key
    monkeypatch.delenv('SECRET_KEY',raising=False)
    first=secret_key(tmp_path)
    assert first==secret_key(tmp_path)
    (tmp_path/'.secret_key').write_text('')
    with pytest.raises(RuntimeError): secret_key(tmp_path)
    monkeypatch.setenv('SECRET_KEY','explicit')
    assert secret_key(tmp_path)=='explicit'
    assert Settings(database_url='postgres://u:p@host/db').database_url.startswith('postgresql+psycopg2://')
    assert Settings(database_url='mysql://u:p@host/db').database_url.startswith('mysql+pymysql://')
    assert Settings(database_url='sqlite:///:memory:').database_url=='sqlite:///:memory:'
    from sqlalchemy import inspect

    from database.session import database
    from database.upgrade import upgrade
    engine,_=database(Settings(database_url='sqlite:///:memory:'))
    try:
        upgrade(engine)
        assert 'cb_users' in inspect(engine).get_table_names()
    finally:
        engine.dispose()


def test_credential_permissions_and_symlink_guards(app,monkeypatch):
    import os
    from pathlib import Path
    from types import SimpleNamespace
    with patch.object(Path,'is_symlink',return_value=True):
        with pytest.raises(ValueError): cli.initial_credential(app.state.settings,'guarded@example.com')
    with patch.object(Path,'is_symlink',side_effect=[False,True]):
        with pytest.raises(ValueError): cli.initial_credential(app.state.settings,'guarded@example.com')
    # Exercise POSIX permission calls without changing pathlib's host platform.
    posix=SimpleNamespace(**vars(os));posix.name='posix'
    with patch.object(cli,'os',posix):
        password,path=cli.initial_credential(app.state.settings,'guarded@example.com')
        assert cli.initial_credential(app.state.settings,'guarded@example.com')==(password,path)
    windows=SimpleNamespace(**vars(os));windows.name='nt'
    monkeypatch.delenv('USERNAME',raising=False)
    with patch.object(cli,'os',windows):
        with pytest.raises(ValueError): cli.initial_credential(app.state.settings,'guarded@example.com')


def test_installed_entrypoints_forward_arguments(monkeypatch):
    monkeypatch.setattr(cli.sys,'argv',['command','--example'])
    with patch.object(cli,'main') as main:
        cli.migrate();main.assert_called_with(['migrate','--example'])
        cli.init();main.assert_called_with(['init','--example'])
    with patch('uvicorn.run') as run:
        cli.dev();assert run.call_args.args==('main:app',)
        assert run.call_args.kwargs['reload'] is True
        monkeypatch.setenv('WEB_CONCURRENCY', '3')
        monkeypatch.setenv('BACKEND_PORT', '8123')
        cli.main(['serve'])
        assert run.call_args.kwargs['workers'] == 3
        assert run.call_args.kwargs['port'] == 8123
        assert run.call_args.kwargs['reload'] is False
    with patch('pytest.main',return_value=0) as run:
        with pytest.raises(SystemExit) as result: cli.test()
        assert result.value.code==0 and run.call_args.args[0]==['tests','--example']


def test_initialize_empty_admin_email_falls_back_to_default(app, monkeypatch):
    monkeypatch.setenv('CREATE_DEMO_USER', 'false')
    monkeypatch.setenv('ADMIN_EMAIL', '')
    monkeypatch.setenv('ADMIN_PASSWORD', 'provided-password')
    with app.state.sessions() as db:
        cli.initialize(db, app.state.settings)
        admin = db.scalar(select(User).where(User.email == 'admin@example.com'))
        assert admin is not None and admin.is_staff and admin.is_superuser


def test_initialize_empty_admin_email_skips_when_superuser_exists(app, monkeypatch, capsys):
    monkeypatch.setenv('CREATE_DEMO_USER', 'false')
    monkeypatch.setenv('ADMIN_EMAIL', '')
    with app.state.sessions() as db:
        create_user(db, 'existing-super@example.com', 'super-secret-123', is_staff=True, is_superuser=True)
        db.commit()
        cli.initialize(db, app.state.settings)
        monkeypatch.setenv('ADMIN_EMAIL', '   ')
        cli.initialize(db, app.state.settings)
        assert db.scalar(select(User).where(User.email == 'admin@example.com')) is None
    assert '管理员已存在，保留现有凭据' in capsys.readouterr().out
