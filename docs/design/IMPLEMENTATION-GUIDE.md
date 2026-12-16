# Implementation Guide

## Shell dimensions

- Header: 56–64 px; group navigation into Operations, Intelligence, Planning, Assets and Reports.
- Left tool rail: 48–56 px.
- Context panel: 280–340 px, collapsible.
- Inspector: 320–380 px, contextual and collapsible.
- Timeline: 220–320 px expanded; 40 px collapsed.
- Status strip: 32–40 px.

## Component model

- `AppShell`: header, navigation, classification and connection status.
- `MapCanvas`: Cesium viewport plus map controls and tactical overlays.
- `OperationalLayers`: grouped layer tree with search, counts and visibility.
- `AssetLibrary`: searchable air/land/sea/sensor/effect catalogue.
- `MissionTree`: forces, assets and ordered task nodes.
- `MissionBuilder`: task templates, parameters, validation and actions.
- `TimelineEditor`: tracks, clips, keyframes, dependencies and transport controls.
- `EntityInspector`: overview, telemetry, history, media and quick actions.
- `LiveEvents`: timestamped system, sensor, movement and threat events.
- `CommanderBriefing`: changed/importance/actions with confidence.

## Interaction rules

1. Selecting any map entity selects the same entity in the tree, inspector and timeline.
2. Scrubbing the timeline updates every map entity without committing edits.
3. Dragging an asset onto the map creates a draft mover and opens its task builder.
4. Invalid tasks remain visible but cannot enter Preview until validation passes.
5. Friendly, hostile, neutral and unknown colors are semantic and never used decoratively.
6. Long explanations appear in tooltips or expandable help, not permanently in dense panels.
7. Keep destructive actions separated and require confirmation.

## Accessibility

- Minimum body text 13–14 px and controls 32–36 px high.
- Do not rely on color alone; pair force colors with shape/icon and text labels.
- Ensure keyboard navigation for trees, panels, playback and task editing.
- Provide reduced-motion playback and high-contrast basemap options.
