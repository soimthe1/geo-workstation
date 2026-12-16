# Configuration

Settings live in two places and never overlap:

| File | Holds |
|---|---|
| `config/config.yaml` | Every setting that is not a secret: database host/port/name/user, map mode and providers, local tile/terrain URLs, GIS service switches, `ui:` (Apps menu entries, classification marking), the `ai:` profiles, `geocoder:` |
| `config/config.prod.yaml` | Every key of `config.yaml`, same order, with production values; applied when `APP_ENV=prod` (set by `docker-compose.prod.yaml`) |
| `.env` / `.env.prod` | Secrets only: `POSTGRES_PASSWORD`, `CESIUM_ION_TOKEN`, `LLM_API_KEY` |

The environment never overrides YAML. The loader (`backend/app/core/config.py` and
`app/core/yaml_config.py`) rejects unknown keys and secret-looking keys in YAML at startup.

The frontend reads its map settings from the backend (`GET /api/config/map`) when it starts, so a
change is a config edit and a backend restart, never a frontend rebuild. The only frontend
build-time settings are `VITE_API_BASE_URL` and `VITE_WS_BASE_URL`, passed as Docker build
arguments in `docker-compose.prod.yaml`; leave them empty for development.

AI scenario parsing goes through `backend/app/services/ai_providers.py`, configured by `ai:`:

```yaml
ai:
  default:
    provider: ollama          # ollama | openai (OpenAI, vLLM, any OpenAI-compatible server)
    enabled: true             # false: Scenario Studio returns a deterministic draft instead
    base_url: http://host:11434
    model: qwen3-coder:30b
    timeout_seconds: 60
    # api_key_env: LLM_API_KEY   for an endpoint that needs a key
```
