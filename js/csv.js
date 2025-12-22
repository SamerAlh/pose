import { store } from './store.js';
import { toast } from './toast.js';

// Convert array of objects to CSV Blob
export function makeCsvBlob(rows){
  if(!rows || rows.length===0){ return null; }
  const cols=["t","AL","AR","EL","ER","HL","HR","KL","KR","TL","TR"];
  let csv=cols.join(",")+"\n";
  for(const r of rows){
    csv+=cols.map(k=>{ const v=r[k]; return (typeof v==='number' && !Number.isFinite(v))? "" : v; }).join(",")+"\n";
  }
  return new Blob([csv],{type:"text/csv"});
}

// Generic download function
export function downloadCSVData(dataArray) {
  if (!dataArray || dataArray.length === 0) {
    toast('No data to save','error'); 
    return; 
  }
  
  const blob = makeCsvBlob(dataArray); 
  if(!blob) return;
  
  const ts=new Date().toISOString().replace(/[-:]/g,"").slice(0,15).replace('T','_');
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a'); 
  a.href=url; 
  a.download=`pose_${store.isCamera?'cam':'file'}_${ts}.csv`; 
  a.click(); 
  URL.revokeObjectURL(url);
  toast('CSV downloaded');
}

// Legacy wrapper (if needed)
export function downloadCSV(){
  downloadCSVData(store.rows);
}