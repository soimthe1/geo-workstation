import { useEffect, useState } from 'react';
import { ConnectionsSettings } from './ConnectionsSettings';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import type { DrawMode } from '@/cesium/DrawingManager';
import { loadWorkspace, realizeLayer } from '@/hooks/useWorkspace';
import { useWorkstationStore } from '@/store/workstationStore';
import { newId } from '@/utils/ids';
import {
  COORDINATE_SYSTEMS, COORDINATE_SYSTEM_NOTES, type CoordinateSystem,
} from '@/utils/coordinates';
import { RangeBearingSection } from './RangeBearingSection';
import { Modal } from './Modal';
import { BrandLoader } from '@/components/layout/BrandMark';

// CoordinatesDialog and SearchDialog now live in their own files. Both grew past the point
// where a single dense line was readable — one gained five notations and a reverse lookup,
// the other gained a debounced, cancellable place index query — and both are exported from
// ./CoordinatesDialog and ./SearchDialog.

export function DrawingDialog(){const s=useWorkstationStore();const modes:DrawMode[]=['point','multipoint','polyline','route','polygon','rectangle','circle','ellipse'];const start=(mode:DrawMode)=>{s.closeDialog('drawing');CesiumManager.instance?.drawings.start(mode,r=>{s.setSelectedFeatureId(r.id);s.setActivePanel('properties');s.setToast({type:'success',message:`Created ${mode}. Click it to select; press Delete to remove; Ctrl+Z undoes.`})})};return <Modal title="Drawing" onClose={()=>s.closeDialog('drawing')} width="w-[440px]"><div className="grid grid-cols-2 gap-2">{modes.map(m=><button key={m} className="tool-button active capitalize" onClick={()=>start(m)}>{m}</button>)}</div><div className="mt-3 flex gap-2"><button className="tool-button" onClick={()=>CesiumManager.instance?.undo()}>Undo</button><button className="tool-button" onClick={()=>CesiumManager.instance?.redo()}>Redo</button><button className="tool-button" onClick={()=>CesiumManager.instance?.drawings.stop()}>Cancel active drawing</button></div><p className="mt-3 text-xs" style={{color:'var(--muted)'}}>Left-click adds vertices. Right-click (or double-click) completes lines and polygons. Rectangle, circle and ellipse complete after two clicks. Escape cancels. Undo and redo cover drawing, moving, reshaping and deleting.</p></Modal>}

export function MeasurementDialog(){
  const s=useWorkstationStore();
  const measurements=useWorkstationStore(x=>x.measurements);
  const measure=async(kind:'distance'|'area'|'bearing')=>{
    const manager=CesiumManager.instance; if(!manager) return;
    // The dialog is unmounted while the user draws, so the result is stored globally rather than
    // in component state. The previous version wrote it into a dead component and it vanished.
    s.closeDialog('measurement');
    const result=await manager.measurement.measure(kind);
    if(result) s.addMeasurement({id:result.id,kind:result.kind,text:result.text,detail:result.detail});
    s.openDialog('measurement');
  };
  return <Modal title="Measure &amp; range/bearing" onClose={()=>s.closeDialog('measurement')} width="w-[560px]">
    <p className="mb-3 text-xs" style={{color:'var(--muted)'}}>
      Pick a measurement, then click points on the globe. The running value follows your cursor;
      right-click or double-click to finish. The result stays on the map as a label.
    </p>
    <div className="grid grid-cols-3 gap-2">
      <button className="tool-button active" title="Total length along the line you draw, measured across the ellipsoid" onClick={()=>void measure('distance')}>Distance</button>
      <button className="tool-button active" title="Enclosed area and perimeter of the polygon you draw" onClick={()=>void measure('area')}>Area</button>
      <button className="tool-button active" title="Initial bearing from the first point to the last, relative to true north" onClick={()=>void measure('bearing')}>Bearing</button>
    </div>
    {measurements.length>0&&<div className="mt-4">
      <div className="mb-1 flex items-center"><span className="label mb-0">Results</span>
        <button className="tool-button ml-auto" title="Remove all measurement labels from the map"
          onClick={()=>{measurements.forEach(m=>CesiumManager.instance?.measurement.remove(m.id));s.clearMeasurements()}}>Clear all</button></div>
      <div className="space-y-1">{measurements.map(m=>
        <div key={m.id} className="flex items-start gap-2 rounded border p-2" style={{borderColor:'var(--border)'}}>
          <span className="badge capitalize">{m.kind}</span>
          <div className="min-w-0 flex-1"><div className="font-mono font-semibold">{m.text}</div>
            <div className="text-2xs" style={{color:'var(--muted)'}}>{m.detail}</div></div>
          <button title="Remove this measurement" style={{color:'var(--danger)'}}
            onClick={()=>{CesiumManager.instance?.measurement.remove(m.id);s.removeMeasurement(m.id)}}>&times;</button>
        </div>)}</div>
    </div>}
    <p className="mt-3 text-xs" style={{color:'var(--muted)'}}>
      Distance and perimeter use an ellipsoidal geodesic, so they follow the curve of the Earth.
      Area is computed on a sphere and is independent of the map projection.
    </p>

    <div className="divider-x my-3"/>
    {/*
      Range and bearing sits here rather than in a dialog of its own because this is where
      somebody looks for "how far is it from here to there". It is a different kind of thing from
      a measurement — it persists, it is named, and an end can follow a mover — and the section
      says so rather than letting it be mistaken for a fourth measurement button.
    */}
    <RangeBearingSection/>
  </Modal>;
}

export function BookmarksDialog(){const s=useWorkstationStore();const add=()=>{const state=CesiumManager.instance?.camera.getState();if(!state)return;const name=prompt('Bookmark name',`Bookmark ${s.bookmarks.length+1}`);if(name)s.addBookmark({id:newId('bookmark'),name,...state,active_layers:s.layers.filter(l=>l.visible).map(l=>l.id)})};return <Modal title="Bookmarks" onClose={()=>s.closeDialog('bookmarks')} width="w-[520px]"><button className="tool-button active mb-3" onClick={add}>Save current view</button><div className="space-y-2">{s.bookmarks.map(b=><div className="flex items-center rounded border p-2 text-xs" style={{borderColor:'var(--border)'}} key={b.id}><button className="min-w-0 flex-1 text-left" onClick={()=>CesiumManager.instance?.camera.restore(b)}><b>{b.name}</b><div style={{color:'var(--muted)'}}>{b.longitude.toFixed(4)}, {b.latitude.toFixed(4)} · {(b.altitude/1000).toFixed(1)} km</div></button><button className="tool-button" onClick={()=>s.removeBookmark(b.id)}>Delete</button></div>)}</div></Modal>}

export function OpenWorkspaceDialog(){const s=useWorkstationStore();const[items,setItems]=useState<any[]>([]),[busy,setBusy]=useState(true);useEffect(()=>{api.listWorkspaces().then(setItems).finally(()=>setBusy(false))},[]);const open=async(id:string)=>{try{const ws=await api.getWorkspace(id);await loadWorkspace(ws);s.closeDialog('openWorkspace');s.setToast({type:'success',message:`Loaded ${ws.name}`})}catch(e){s.setToast({type:'error',message:String(e)})}};const demo=async()=>{setBusy(true);try{const d=await api.seedDemo();await open(d.workspace_id)}finally{setBusy(false)}};return <Modal title="Open Workspace" onClose={()=>s.closeDialog('openWorkspace')} width="w-[560px]"><button className="tool-button active mb-3" disabled={busy} onClick={()=>void demo()}>Load Demo Workspace</button>{busy?<p className="flex items-center gap-2"><BrandLoader size={16}/>Loading…</p>:<div className="space-y-2">{items.map(i=><button key={i.id} className="block w-full rounded border p-3 text-left text-sm" style={{borderColor:'var(--border)'}} onClick={()=>void open(i.id)}><b>{i.name}</b><div className="text-xs" style={{color:'var(--muted)'}}>{i.description||'No description'}</div></button>)}</div>}</Modal>}

export function SettingsDialog(){const s=useWorkstationStore();const{ i18n }=useTranslation();return <Modal title="Settings" onClose={()=>s.closeDialog('settings')} width="w-[520px]"><div className="space-y-3"><label><span className="label">Theme</span><select className="input" value={s.theme} onChange={e=>s.setTheme(e.target.value as any)}><option value="dark">Dark</option><option value="light">Light</option></select></label><label><span className="label">Language / i18n architecture</span><select className="input" value={i18n.language} onChange={e=>{void i18n.changeLanguage(e.target.value);document.documentElement.dir=e.target.value==='ar'?'rtl':'ltr'}}><option value="en">English</option><option value="ar">العربية</option></select></label><label><span className="label">Coordinate display</span><select className="input" value={s.coordinateSystem} onChange={e=>s.setCoordinateSystem(e.target.value as any)}>{COORDINATE_SYSTEMS.map(name=><option key={name} value={name}>{name}</option>)}</select></label><p className="text-2xs" style={{color:'var(--muted)'}}>{COORDINATE_SYSTEM_NOTES[s.coordinateSystem as CoordinateSystem]}</p><p className="text-xs" style={{color:'var(--muted)'}}>This is what the status strip and the search box show. Cesium remains direction-isolated when Arabic RTL is enabled.</p><hr style={{borderColor:'var(--border)'}}/><ConnectionsSettings/></div></Modal>}



export function HeatmapDialog(){const s=useWorkstationStore();const pointLayers=s.layers.filter(l=>l.layer_type==='geojson'||l.layer_type==='heatmap');const[layerId,setLayerId]=useState(pointLayers[0]?.id||''),[radius,setRadius]=useState(28),[opacity,setOpacity]=useState(.65);const run=async()=>{const layer=s.layers.find(l=>l.id===layerId);if(!layer)return;try{const data=layer.config.data||await fetch(layer.config.url).then(r=>r.json());const points=(data.features||[]).filter((f:any)=>f.geometry?.type==='Point').map((f:any)=>({longitude:f.geometry.coordinates[0],latitude:f.geometry.coordinates[1],weight:Number(f.properties?.weight??1)}));const id=newId('heatmap');await CesiumManager.instance?.heatmap.render(id,points,radius,opacity);s.addLayer({id,name:`Heatmap · ${layer.name}`,layer_type:'heatmap',overlay_id:'operational',visible:true,opacity,sort_order:s.layers.length,config:{data,weightField:'weight',radius},metadata:{derivedFrom:layer.id}});s.closeDialog('heatmap')}catch(e){s.setToast({type:'error',message:String(e)})}};return <Modal title="Heatmap" onClose={()=>s.closeDialog('heatmap')} width="w-[480px]"><label><span className="label">Source point layer</span><select className="input" value={layerId} onChange={e=>setLayerId(e.target.value)}>{pointLayers.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label><label className="mt-3 block"><span className="label">Radius {radius}px</span><input type="range" min="8" max="80" value={radius} onChange={e=>setRadius(Number(e.target.value))}/></label><label className="mt-3 block"><span className="label">Opacity {opacity.toFixed(2)}</span><input type="range" min=".1" max="1" step=".05" value={opacity} onChange={e=>setOpacity(Number(e.target.value))}/></label><button className="tool-button active mt-3" disabled={!layerId} onClick={()=>void run()}>Render Heatmap</button></Modal>}
