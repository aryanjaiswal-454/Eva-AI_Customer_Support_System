FROM python:3.14-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH"

WORKDIR /app

RUN pip install --no-cache-dir uv && useradd --system --uid 10001 appuser

COPY .python-version pyproject.toml uv.lock ./
RUN uv sync --python 3.14 --frozen --no-dev --no-install-project

COPY app ./app
COPY data ./data
COPY rails ./rails

USER appuser
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
