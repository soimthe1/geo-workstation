import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as Cesium from 'cesium';
import { Search } from 'lucide-react';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import { newId } from '@/utils/ids';
import { PanelIntro } from '@/components/layout/PanelIntro';

export function useModels() { return useQuery({ queryKey: ['models'], queryFn: api.listModels }); }

export function ModelCatalog() {
  const { data: models = [], isLoading } = useModels();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const store = useWorkstationStore();
  const categories = useMemo(() => ['all', ...new Set(models.map(m => m.category))], [models]);
  const filtered = models.filter(m => (category==='all'||m.category===category) && `${m.name} ${m.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase()));

  /**
   * Arms a single globe click through the shared ToolController.
   *
   * Previously this constructed a throwaway ScreenSpaceEventHandler per placement, which leaked
   * one handler every time the user armed a placement and then changed their mind, and fired
   * alongside the selection handler on the same click.
   */
  const place = async (asset: typeof models[number]) => {
    const manager = CesiumManager.instance;
    if (!manager) return;

    const position = await manager.pickPoint(`Click the globe to place ${asset.name}. Esc to cancel.`);
    if (!position) return; // Cancelled with Escape or superseded by another tool.

    const carto = Cesium.Cartographic.fromCartesian(position);
    const id = newId('model');
    manager.models.place(asset, {
      id,
      modelId: asset.id,
      longitude: Cesium.Math.toDegrees(carto.longitude),
      latitude: Cesium.Math.toDegrees(carto.latitude),
      // Zero means "on the ground": the model entity carries a relative-to-ground height
      // reference, so no terrain height is baked in here. Reading the picked point's ellipsoidal
      // height and using it directly is what used to leave models hanging in the air or buried,
      // because the ellipsoid is not the ground: in the Alps mean sea level is about fifty metres
      // above it, and the valley floors hundreds of metres above that.
      altitude: 0,
      heading: 0, pitch: 0, roll: 0,
      scale: asset.default_scale,
    });
    store.setSelectedFeatureId(id);
    store.setSelectedModelId(asset.id);
    store.setActivePanel('properties');
  };

  return <div className="p-2 text-xs">
    <PanelIntro
      title="3D Models"
      summary="Place 3D objects on the globe."
      steps={[
        'Click a model below, then click the globe where it should go.',
        'It is selected straight away, so Properties lets you set heading, pitch, roll, altitude and scale.',
        'Press Delete to remove it, or Ctrl+Z to undo the placement.',
        'Add your own with Add Data \u2192 Files, choosing a .glb or .gltf file.',
      ]}
    />
    <div className="relative mb-2 mt-2"><Search className="absolute left-2 top-2" size={14}/><input className="input pl-7" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search model catalog"/></div>
    <select className="input mb-2" value={category} onChange={e=>setCategory(e.target.value)}>{categories.map(c=><option key={c}>{c}</option>)}</select>
    {isLoading && <p>Loading model catalog…</p>}
    <div className="grid grid-cols-2 gap-2">
      {filtered.map(asset => <button key={asset.id} className="overflow-hidden rounded border text-left" style={{borderColor:'var(--border)',background:'var(--panel2)'}} onClick={()=>void place(asset)}>
        <div className="flex h-20 items-center justify-center bg-black/10">{asset.thumbnail?<img src={asset.thumbnail} alt="" className="h-full w-full object-contain"/>:<span>3D</span>}</div>
        <div className="p-2"><div className="truncate font-semibold">{asset.name}</div><div style={{color:'var(--muted)'}}>{asset.category}</div></div>
      </button>)}
    </div>
    {!isLoading && !filtered.length && <p className="mt-3" style={{color:'var(--muted)'}}>No models match that search.</p>}
    <p className="mt-3" style={{color:'var(--muted)'}}>Models are served from this workstation; no Cesium ion account is required.</p>
  </div>;
}
