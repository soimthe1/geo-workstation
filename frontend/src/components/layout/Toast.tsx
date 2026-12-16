import { useEffect } from 'react';
import { useWorkstationStore } from '@/store/workstationStore';
export function Toast(){const toast=useWorkstationStore(s=>s.toast),setToast=useWorkstationStore(s=>s.setToast);useEffect(()=>{if(!toast)return;const id=setTimeout(()=>setToast(null),4500);return()=>clearTimeout(id)},[toast,setToast]);if(!toast)return null;return <div className="panel absolute left-1/2 top-20 z-[80] max-w-xl -translate-x-1/2 rounded-md border px-4 py-2 text-sm shadow-xl" style={{borderColor:toast.type==='error'?'var(--danger)':'var(--border)'}}>{toast.message}</div>}
