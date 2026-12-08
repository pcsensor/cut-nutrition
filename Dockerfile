FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && groupadd --system nutrition \
    && useradd --system --gid nutrition --no-create-home nutrition \
    && install -d -m 0700 -o nutrition -g nutrition /app/data
COPY server.py .
COPY dist/ ./dist/
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER nutrition
EXPOSE 8080
CMD ["python", "server.py", "serve", "--host", "0.0.0.0"]
