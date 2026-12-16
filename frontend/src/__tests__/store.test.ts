import { beforeEach, describe, expect, it } from 'vitest';
import { useWorkstationStore } from '@/store/workstationStore';

beforeEach(() => useWorkstationStore.getState().newWorkspace());

describe('workstation store', () => {
  it('adds and updates layers', () => {
    useWorkstationStore.getState().addLayer({id:'x',name:'Roads',layer_type:'geojson',visible:true,opacity:1,sort_order:0,config:{}});
    useWorkstationStore.getState().updateLayer('x',{opacity:.5});
    expect(useWorkstationStore.getState().layers[0].opacity).toBe(.5);
  });
  it('creates overlays', () => {
    const id=useWorkstationStore.getState().addOverlay('Planning');
    expect(useWorkstationStore.getState().overlays.some(o=>o.id===id)).toBe(true);
  });
});
