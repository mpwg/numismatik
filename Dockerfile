# SPDX-License-Identifier: AGPL-3.0-or-later
FROM python:3.15-slim AS build
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
ENV UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/opt/venv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project --no-build

FROM python:3.15-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 ARCHIVE_DIR=/data PATH="/opt/venv/bin:$PATH"
COPY --from=build /opt/venv /opt/venv
WORKDIR /app
COPY LICENSE README.md AGENTS.md pyproject.toml uv.lock Dockerfile compose.yaml .dockerignore .gitignore ./
COPY app/ ./app/
COPY public/ ./public/
COPY tests/test_app.py ./tests/test_app.py
RUN mkdir /data && chown 10001:10001 /data && chmod 700 /data && python -c "from app.web import SOURCES, s; assert all((s.ROOT/f).is_file() for f in SOURCES)"
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health',timeout=3).close()"]
CMD ["gunicorn","--bind","0.0.0.0:8080","--workers","1","--threads","4","--timeout","150","--umask","0077","app.web:create_app()"]
