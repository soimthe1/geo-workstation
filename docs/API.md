# API

Core endpoints:

- `GET /api/health`
- `GET /api/config/map`
- `POST|GET /api/workspaces`
- `GET|PUT|DELETE /api/workspaces/{id}`
- `POST|GET /api/features`
- `GET|PUT|DELETE /api/features/{id}`
- `GET|POST /api/models`; `POST /api/models/upload`
- `GET /api/gis/capabilities?service=WMS|WFS|WMTS&url=...`
- `GET /api/gis/wfs?url=...&type_name=...`
- `POST /api/scenarios/validate`
- `POST /api/scenarios/metrics`
- `POST /api/scenarios/parse`
- `POST|GET /api/scenarios`
- `GET|DELETE /api/scenarios/{id}`
- `POST /api/map/fly-to`
- `POST /api/map/set-layer-visibility`
- `POST /api/map/place-model`
- `POST /api/map/add-feature`
- `POST /api/map/remove-feature`
- `POST /api/map/select-feature`
- `POST /api/map/command`
- `WS /ws/map`

WebSocket message shape:

```json
{"action":"flyTo","payload":{"longitude":8.5417,"latitude":47.3769,"altitude":10000}}
```

REST map commands are broadcasts to connected workstations. That keeps integration clients independent from browser process details.
