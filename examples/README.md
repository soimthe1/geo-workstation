# Examples

Five minutes, with the quick start running (`docker compose -f docker-compose.quickstart.yaml up -d --build`,
then http://localhost:8080).

## 1. A scenario from tasks: alpine rescue exercise

[`alpine-rescue.json`](alpine-rescue.json): a helicopter flies from Zermatt and circles below the
Matterhorn, a ground team walks up the valley and holds, a drone patrols the valley three times. No
waypoint is written by hand - each entity is a list of tasks the server compiles.

```bash
curl -s -X POST http://localhost:8080/api/scenarios/validate \
  -H "Content-Type: application/json" -d @examples/alpine-rescue.json | python -m json.tool | head -40
```

The answer holds the compiled scenario, its CZML and one plain-English note per task ("4.2 km to
45.9920, 7.7140 in 63 min - 4 km/h"). To watch it, save the CZML and open it with **Import**:

```bash
curl -s -X POST http://localhost:8080/api/scenarios/validate -H "Content-Type: application/json"   -d @examples/alpine-rescue.json | python -c "import json,sys; json.dump(json.load(sys.stdin)['czml'], open('rescue.czml','w'))"
```

Then press play on the timeline. Change a `speed_kph` or a `minutes` and run it again - every
timestamp after it moves, nothing else needs editing.

## 2. Drive the map from another program

```bash
curl -X POST http://localhost:8080/api/map/fly-to -H "Content-Type: application/json" \
  -d '{"longitude": 7.6586, "latitude": 45.9763, "altitude": 9000, "heading": 0, "pitch": -35}'
```

Every open browser flies to the Matterhorn: the command is broadcast over `/ws/map`. See
[../docs/API.md](../docs/API.md) for `set-layer-visibility`, `place-model` and `add-feature`.

## 3. Ask for a plan in words (optional)

With an AI model server set in **Settings > Connections** (Ollama or any OpenAI-compatible server,
press **Test**), type in Scenario Studio: *"A helicopter leaves Zermatt at 08:00, circles the
Matterhorn at 3,900 m for 20 minutes and returns."* The model only supplies the tasks; the same
compiler as above turns them into a plan you review before anything is drawn.
