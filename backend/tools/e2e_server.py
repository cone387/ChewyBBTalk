"""Loopback-only FastAPI server with disposable data for browser regression tests."""

import os
import tempfile
from pathlib import Path


def main():
    with tempfile.TemporaryDirectory(prefix='chewybbtalk-e2e-') as directory:
        root = Path(directory)
        os.environ.update(
            {
                'DATABASE_URL': 'sqlite:///' + str(root / 'db.sqlite3'),
                'DATA_DIR': directory,
                'MEDIA_ROOT': str(root / 'media'),
                'SECRET_KEY': 'isolated-browser-tests-only-not-a-production-key',
                'DEBUG': 'false',
                'REGISTRATION_ENABLED': 'true',
                'EMAIL_HOST': '',
                'EMAIL_AUTH_ENABLED': 'false',
                'EMAIL_VERIFICATION_REQUIRED': 'false',
                'PASSWORD_RECOVERY_ENABLED': 'false',
                'AUTH_EMAIL_CODE_RATE': '10000/minute',
                'AUTH_LOGIN_RATE': '10000/minute',
                'AUTH_REGISTRATION_RATE': '10000/minute',
                'AUTH_REFRESH_RATE': '10000/minute',
                'PASSWORD_RECOVERY_RATE': '10000/minute',
                'ALLOWED_HOSTS': '127.0.0.1,localhost',
            }
        )
        from database.upgrade import upgrade
        from main import app

        upgrade(app.state.engine)
        import uvicorn

        try:
            # Deployment worker settings must not fork this disposable app.
            uvicorn.run(app, host='127.0.0.1', port=18020, workers=1, proxy_headers=False)
        finally:
            app.state.engine.dispose()


if __name__ == '__main__':
    main()
