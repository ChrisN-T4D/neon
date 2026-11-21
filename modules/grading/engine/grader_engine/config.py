from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GRADER_")

    # The local model (Neon's local-model add-on): GRADER_LLM_BASE_URL / GRADER_LLM_MODEL
    llm_base_url: str = "http://ollama:11434/v1"
    llm_model: str = "qwen3:8b"
    llm_timeout_sec: float = 600.0
    # Extra request fields for the model server (JSON); the default asks Qwen-style models to think before scoring
    llm_extra_body_json: str = '{"chat_template_kwargs": {"enable_thinking": true}}'
    # Optional AI-text-detector sidecar (advisory only); empty = not used
    ai_detector_url: str = ""
    canary_dir: Path = Path("canaries")


def get_settings() -> Settings:
    return Settings()
