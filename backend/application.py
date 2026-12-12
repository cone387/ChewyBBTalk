"""Application factory. Importing this module never creates runtime files."""

from contextlib import asynccontextmanager

from fastapi import FastAPI

from admin.views import install_admin
from api.errors import install_exception_handlers
from api.middleware import install_middleware
from api.router import install_routes
from core.config import Settings
from database.session import database
from services.accounts import send_recovery_email
from services.email_codes import send_email
from services.security import Limiter


def create_app(settings=None):
    settings = settings or Settings()
    engine, sessions = database(settings)

    @asynccontextmanager
    async def lifespan(app):
        yield
        engine.dispose()

    app = FastAPI(
        title='BBTalk API',
        version='3.0.0',
        lifespan=lifespan,
        docs_url='/docs',
        redoc_url='/redoc',
        openapi_url='/openapi.json',
        redirect_slashes=False,
    )
    app.state.settings, app.state.engine, app.state.sessions = settings, engine, sessions
    app.state.limiter = Limiter()
    app.state.send_email = send_email
    app.state.send_recovery_email = send_recovery_email
    install_exception_handlers(app)
    install_middleware(app, settings)
    install_routes(app)
    install_admin(app)
    return app
