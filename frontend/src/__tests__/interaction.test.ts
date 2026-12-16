import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFrameCoalescer, useMapReadoutStore } from '@/store/mapReadoutStore';
import { useWorkstationStore } from '@/store/workstationStore';

describe('createFrameCoalescer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('collapses a burst of updates into a single call carrying the latest value', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });

    const apply = vi.fn();
    const schedule = createFrameCoalescer<number>(apply);

    schedule(1);
    schedule(2);
    schedule(3);

    // Nothing runs until the frame fires: a burst of pointer moves costs one update, not three.
    expect(apply).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    frames[0](0);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(3);
  });

  it('drops pending work when cancelled', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const apply = vi.fn();
    const schedule = createFrameCoalescer<number>(apply);

    schedule(7);
    schedule.cancel();
    frames[0](0);

    expect(apply).not.toHaveBeenCalled();
  });
});

describe('store separation', () => {
  it('keeps per-frame map readouts out of the workstation store', () => {
    const before = useWorkstationStore.getState();

    useMapReadoutStore.getState().setMouse({ longitude: 8.27, latitude: 47.2, altitude: 12 });
    useMapReadoutStore.getState().setCameraView(50_000, 250_000);

    // Identity must be unchanged, otherwise every whole-store subscriber re-renders on
    // every pointer move — the original cause of the sluggish map interaction.
    expect(useWorkstationStore.getState()).toBe(before);
    expect(useMapReadoutStore.getState().mouse.longitude).toBeCloseTo(8.27);
  });
});

describe('tool mode', () => {
  it('defaults to navigate', () => {
    expect(useWorkstationStore.getState().toolMode).toBe('navigate');
  });

  it('records the mode and its hint', () => {
    useWorkstationStore.getState().setToolMode('draw', 'Click to add vertices.');
    expect(useWorkstationStore.getState().toolMode).toBe('draw');
    expect(useWorkstationStore.getState().toolHint).toBe('Click to add vertices.');
  });

  it('is a no-op when neither mode nor hint changes, so subscribers do not re-render', () => {
    useWorkstationStore.getState().setToolMode('edit', 'Drag vertices.');
    const snapshot = useWorkstationStore.getState();

    useWorkstationStore.getState().setToolMode('edit', 'Drag vertices.');

    expect(useWorkstationStore.getState()).toBe(snapshot);

    useWorkstationStore.getState().setToolMode('navigate');
  });
});
