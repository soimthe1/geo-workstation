import { useState } from 'react';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { importFile } from '@/cesium/importers/Importers';
import { importWorkspaceFile } from '@/hooks/useWorkspace';
import { realizeLayer } from '@/hooks/useWorkspace';
import { useWorkstationStore } from '@/store/workstationStore';
import { newId } from '@/utils/ids';
import { Modal } from './Modal';
import { BrandLoader } from '@/components/layout/BrandMark';

const tabs = ['WMS','WMTS','TMS / XYZ','WFS','ArcGIS REST','Files','3D Tiles'] as const;

export function AddDataDialog() {
  const store=useWorkstationStore(); const close=()=>store.closeDialog('addData');
  const [tab,setTab]=useState<(typeof tabs)[number]>('WMS'); const [url,setUrl]=useState(''); const [layers,setLayers]=useState<any[]>([]); const [selected,setSelected]=useState(''); const [matrix,setMatrix]=useState('WebMercatorQuad'); const [busy,setBusy]=useState(false);
  const addLayer=async(layer:any)=>{store.addLayer(layer);try{await realizeLayer(layer);store.setToast({type:'success',message:`Added ${layer.name}`});close()}catch(error){store.removeLayer(layer.id);store.setToast({type:'error',message:`Unable to add data: ${String(error)}`})}};
  const discover=async(service:'WMS'|'WFS'|'WMTS')=>{setBusy(true);try{const result=await api.getCapabilities(url,service);setLayers(result.items);setSelected(result.items[0]?.name||'')}catch(error){store.setToast({type:'error',message:String(error)})}finally{setBusy(false)}};
  const upload=async(file:File)=>{setBusy(true);try{
    // An exported workspace is a JSON file like any other, so it is detected here rather than
    // needing a separate button: importing one restores the whole map, not just a layer.
    if(/\.workspace\.json$/i.test(file.name)){const payload=JSON.parse(await file.text());await importWorkspaceFile(payload);close();return;}
    if(/\.(glb|gltf)$/i.test(file.name)){const asset=await api.uploadModel(file);store.setToast({type:'success',message:`Model ${asset.name} added to catalog.`});close();return;}const imported=await importFile(file);const id=newId('layer');const type=imported.kind==='kml'?'kml':imported.kind==='czml'?'czml':'geojson';const data=imported.kind==='kml'?URL.createObjectURL(imported.data):imported.data;await addLayer({id,name:imported.name,layer_type:type,overlay_id:'operational',visible:true,opacity:1,sort_order:store.layers.length,config:{data,cluster:type==='geojson'&&Array.isArray((data as any).features)&&(data as any).features.length>100},metadata:{imported:true}})}catch(error){store.setToast({type:'error',message:`Import failed: ${String(error)}`})}finally{setBusy(false)}};

  return <Modal title="Add Data / GIS Service Manager" onClose={close}>
    <div className="mb-3 flex flex-wrap gap-1">{tabs.map(t=><button key={t} className={`tool-button ${tab===t?'active':''}`} onClick={()=>{setTab(t);setLayers([]);setSelected('')}}>{t}</button>)}</div>
    {tab==='Files'?<div className="space-y-3 text-sm"><p>Import GeoJSON, KML/KMZ, CZML, GPX or CSV. Validation occurs before Cesium loading.</p><input className="input" type="file" accept=".geojson,.json,.kml,.kmz,.czml,.gpx,.csv,.glb,.gltf" onChange={e=>e.target.files?.[0]&&void upload(e.target.files[0])}/><p className="text-xs" style={{color:'var(--muted)'}}>GLB/gltf files are uploaded to the backend model catalog. Prefer self-contained GLB for air-gapped portability.</p></div>:
    <div className="space-y-3 text-sm">
      <label><span className="label">Service URL / template</span><input className="input" value={url} onChange={e=>setUrl(e.target.value)} placeholder={tab==='TMS / XYZ'?'http://server/tiles/{z}/{x}/{y}.png':'https://server/service'}/></label>
      {(tab==='WMS'||tab==='WFS'||tab==='WMTS')&&<button className="tool-button active" disabled={busy||!url} onClick={()=>void discover(tab as any)}>{busy?<><BrandLoader size={13}/>Loading…</>:'GetCapabilities'}</button>}
      {layers.length>0&&<label><span className="label">Discovered layer / feature type</span><select className="input" value={selected} onChange={e=>setSelected(e.target.value)}>{layers.map(x=><option key={x.name} value={x.name}>{x.title||x.name}</option>)}</select></label>}
      {tab==='WMTS'&&<label><span className="label">Tile Matrix Set ID</span><input className="input" value={matrix} onChange={e=>setMatrix(e.target.value)}/></label>}
      <button className="tool-button active" disabled={!url||((tab==='WMS'||tab==='WFS'||tab==='WMTS')&&!selected)} onClick={()=>{
        const id=newId('layer'),common={id,name:selected||tab,overlay_id:'operational',visible:true,opacity:1,sort_order:store.layers.length,metadata:{sourceUrl:url}};
        if(tab==='WMS')void addLayer({...common,layer_type:'wms',config:{url,layers:selected}});
        if(tab==='WFS')void addLayer({...common,layer_type:'wfs',config:{url,typeName:selected}});
        if(tab==='WMTS')void addLayer({...common,layer_type:'wmts',config:{url,layers:selected,tileMatrixSetID:matrix,style:'default',format:'image/png'}});
        if(tab==='TMS / XYZ'){const type=url.includes('{z}')?'xyz':'tms';void addLayer({...common,name:'Tile Layer',layer_type:type,config:{url}})}
        if(tab==='ArcGIS REST')void addLayer({...common,name:'ArcGIS Layer',layer_type:'arcgis',config:{url}});
        if(tab==='3D Tiles')void addLayer({...common,name:'3D Tiles',layer_type:'3dtiles',config:{url}});
      }}>Add to Workspace</button>
      {(tab==='WMS'||tab==='WFS')&&<p className="text-xs" style={{color:'var(--muted)'}}>Capabilities and WFS requests are proxied through FastAPI to avoid common browser CORS restrictions.</p>}
    </div>}
  </Modal>;
}
