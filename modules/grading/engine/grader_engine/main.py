import asyncio
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse
import httpx

from grader_engine.routes.grade import router as grade_router
from grader_engine.config import get_settings


def create_app() -> FastAPI:
    app = FastAPI(title="grader-engine")

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "pipeline": "grader-engine"}

    @app.get("/health/llm")
    def llm_health() -> dict:
        cfg = get_settings()
        try:
            response = httpx.get(
                cfg.llm_base_url.rstrip("/") + "/models",
                headers={"Accept": "application/json"},
                timeout=5.0,
            )
            response.raise_for_status()
            models = response.json().get("data", [])
            return {"status": "ready", "model": cfg.llm_model, "models": len(models)}
        except Exception as exc:
            return {"status": "not_ready", "model": cfg.llm_model, "error": str(exc)}

    app.include_router(grade_router)

    # Live grading for Neon's Grading module: the same pipeline as /v1/grade, run by graderrun/run.py, one JSON line per stage.
    # (Before, the workbench reached run.py with `docker exec`; over HTTP no container needs the Docker socket.)
    run_py = Path(__file__).resolve().parent.parent / "graderrun" / "run.py"

    @app.post("/v1/grade/stream")
    async def grade_stream(request: Request) -> StreamingResponse:
        body = await request.body()
        proc = await asyncio.create_subprocess_exec("timeout", "1500", "python", "-u", str(run_py), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
        proc.stdin.write(body); await proc.stdin.drain(); proc.stdin.close()

        async def lines():
            try:
                while True:
                    line = await proc.stdout.readline()
                    if not line:
                        break
                    yield line
                await proc.wait()
            finally:
                if proc.returncode is None:
                    proc.kill()
        return StreamingResponse(lines(), media_type="application/x-ndjson")

    return app
