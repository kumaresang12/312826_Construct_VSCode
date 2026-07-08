FROM python:3.12-slim

WORKDIR /app

RUN pip install poetry==1.8.3 && \
    poetry config virtualenvs.create false

COPY pyproject.toml poetry.lock* ./
RUN poetry install --no-interaction --no-ansi --no-root --without dev

COPY src/ ./src/

ENV PYTHONPATH=/app/src

EXPOSE 8001

# Ensure /app/src is on PYTHONPATH at container start so imports work
# even if an admission mutating webhook (OTEL) injects a different PYTHONPATH.
CMD ["sh", "-c", "export PYTHONPATH=/app/src:${PYTHONPATH} && opentelemetry-instrument uvicorn app.main:app --host 0.0.0.0 --port 8001 --log-level info"]

