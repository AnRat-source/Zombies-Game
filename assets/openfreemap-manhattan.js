import * as maplibregl from './vendor/maplibre-gl-6.20.0/maplibre-gl.mjs';

const STYLE_URL=new URL('./maps/manhattan-openfree/style.json',import.meta.url).href;
const TILE_URL=new URL('./maps/manhattan-openfree/tiles/',import.meta.url).href+'{z}/{x}/{y}.pbf';
const BOUNDS=[[-74.03,40.693],[-73.93,40.817]];
const START_CAMERA={center:[-73.9854,40.7567],zoom:14.45,bearing:-22,pitch:67};
let map=null;
let safeZone=null;
let placementArmed=false;

function zoneFeature(){
 if(!safeZone)return {type:'FeatureCollection',features:[]};
 const points=[],latScale=111320,lngScale=Math.max(1,latScale*Math.cos(safeZone.lat*Math.PI/180));
 for(let i=0;i<=32;i++){
  const angle=i/32*Math.PI*2;
  points.push([safeZone.lng+Math.cos(angle)*165/lngScale,safeZone.lat+Math.sin(angle)*165/latScale]);
 }
 return {type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[points]}}]};
}
function emit(name,detail){window.dispatchEvent(new CustomEvent(name,{detail}))}
function syncZone(){
 const source=map?.getSource('cityfall-safe-zone');
 if(source)source.setData(zoneFeature());
}
function setPlacementArmed(value){
 placementArmed=Boolean(value);
 if(map)map.getCanvas().style.cursor=placementArmed?'crosshair':'';
 return placementArmed;
}
function addTestLayers(){
 map.addSource('cityfall-safe-zone',{type:'geojson',data:zoneFeature()});
 map.addLayer({
  id:'cityfall-safe-zone-fill',type:'fill',source:'cityfall-safe-zone',
  paint:{'fill-color':'#5ce0b4','fill-opacity':0.2}
 });
 map.addLayer({
  id:'cityfall-safe-zone-outline',type:'line',source:'cityfall-safe-zone',
  paint:{'line-color':'#91f3d2','line-width':3,'line-opacity':0.95}
 });
 map.on('click',event=>{
  if(!placementArmed)return;
  safeZone={lng:event.lngLat.lng,lat:event.lngLat.lat};
  setPlacementArmed(false);
  syncZone();
  emit('cityfall:manhattan-zone-placed',safeZone);
 });
}
async function localStyle(){
 const response=await fetch(STYLE_URL);
 if(!response.ok)throw new Error('Could not read the bundled Manhattan map style.');
 const style=await response.json();
 // MapLibre resolves a vector source's relative tile template from its own
 // module URL. Resolve it here from the game asset instead, which also keeps
 // GitHub Pages project subpaths working.
 style.sources['openfreemap-manhattan'].tiles=[TILE_URL];
 return style;
}
async function activate(container){
 if(map){
  map.resize();
  return map;
 }
 const style=await localStyle();
 return new Promise((resolve,reject)=>{
  let settled=false;
  const timeout=window.setTimeout(()=>{
   if(settled)return;
   settled=true;
   map?.remove();
   map=null;
   reject(new Error('The local Manhattan map did not finish loading.'));
  },12000);
  try{
   map=new maplibregl.Map({
    container,
    style,
    center:START_CAMERA.center,
    zoom:START_CAMERA.zoom,
    bearing:START_CAMERA.bearing,
    pitch:START_CAMERA.pitch,
    minZoom:11.1,
    maxZoom:15.5,
    maxPitch:72,
    maxBounds:BOUNDS,
    renderWorldCopies:false,
    antialias:false,
    fadeDuration:0,
    attributionControl:true
   });
   map.addControl(new maplibregl.NavigationControl({showCompass:true,showZoom:true,visualizePitch:true}),'top-right');
   map.addControl(new maplibregl.ScaleControl({maxWidth:120,unit:'metric'}),'bottom-left');
   map.on('error',event=>emit('cityfall:manhattan-map-error',event?.error));
   map.once('load',()=>{
    window.clearTimeout(timeout);
    addTestLayers();
    map.getCanvas().setAttribute('aria-label','Offline 3D Manhattan tactical test map');
    settled=true;
    resolve(map);
   });
  }catch(error){
   window.clearTimeout(timeout);
   map?.remove();
   map=null;
   reject(error);
  }
 });
}
function deactivate(){
 placementArmed=false;
 safeZone=null;
 if(map){map.remove();map=null}
}
function clearSafeZone(){
 safeZone=null;
 setPlacementArmed(false);
 syncZone();
}
function resetCamera(){
 if(map)map.easeTo({...START_CAMERA,duration:520,essential:true});
}
function diagnostics(){
 if(!map)return {ready:false};
 let sourceBuildings=0,renderedBuildings=0;
 try{sourceBuildings=map.querySourceFeatures('openfreemap-manhattan',{sourceLayer:'building'}).length}catch{}
 try{renderedBuildings=map.queryRenderedFeatures({layers:['building-shadow']}).length}catch{}
 return {ready:true,zoom:map.getZoom(),pitch:map.getPitch(),sourceBuildings,renderedBuildings};
}

window.CityfallOpenFreeMap=Object.freeze({
 activate,
 deactivate,
 clearSafeZone,
 resetCamera,
 setPlacementArmed,
 diagnostics,
 get placementArmed(){return placementArmed},
 get ready(){return Boolean(map)}
});
window.dispatchEvent(new Event('cityfall:openfreemap-api-ready'));
