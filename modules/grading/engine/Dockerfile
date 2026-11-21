# The Grading module's scoring engine (grader-engine): rubric scoring on the local model. Holds no papers: they arrive per request.
FROM python:3.12-slim
RUN useradd -m -u 1000 grader
WORKDIR /app
COPY pyproject.toml README.md ./
COPY grader_engine ./grader_engine
COPY graderrun ./graderrun
COPY canaries ./canaries
RUN pip install --no-cache-dir python-docx pypdf && pip install --no-cache-dir -e . && chmod -R a+rX /app
USER grader
EXPOSE 8096
CMD ["uvicorn", "grader_engine.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8096"]
