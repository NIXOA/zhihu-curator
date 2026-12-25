FROM python:3.12-slim

WORKDIR /app
COPY pyproject.toml ./
COPY app ./app

RUN pip install --no-cache-dir .

ENV CURATOR_DATA_DIR=/data
ENV CURATOR_HOST=0.0.0.0
ENV CURATOR_PORT=8765

VOLUME ["/data"]
EXPOSE 8765

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8765"]
