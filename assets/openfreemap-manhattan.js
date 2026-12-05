import * as maplibregl from './vendor/maplibre-gl-6.20.0/maplibre-gl.mjs';

const STYLE_URL=new URL('./maps/manhattan-openfree/style.json',import.meta.url).href;
const TILE_URL=new URL('./maps/manhattan-openfree/tiles/',import.meta.url).href+'{z}/{x}/{y}.pbf';
const BOUNDS=[[-74.03,40.693],[-73.93,40.817]];
const START_CAMERA={center:[-73.9854,40.7567],zoom:14.45,bearing:-22,pitch:67};
const COLLISION_SOURCE='openfreemap-manhattan';
const COLLISION_LAYER='building';
const COLLISION_CELL_METERS=48;
const METERS_PER_LATITUDE=111320;
const METERS_PER_LONGITUDE=METERS_PER_LATITUDE*Math.cos(((BOUNDS[0][1]+BOUNDS[1][1])*.5)*Math.PI/180);
const COLLISION_WORLD_WIDTH=(BOUNDS[1][0]-BOUNDS[0][0])*METERS_PER_LONGITUDE;
const COLLISION_WORLD_HEIGHT=(BOUNDS[1][1]-BOUNDS[0][1])*METERS_PER_LATITUDE;
let map=null;
let safeZone=null;
let placementArmed=false;
let collisionProbe=null;
let collisionProbeArmed=false;
const buildingCollision={cells:new Map(),footprints:[],ready:false,rawFeatures:0,revision:0,queued:false,dirty:true};

function asLngLat(point){
 if(Array.isArray(point))return {lng:Number(point[0]),lat:Number(point[1])};
 return {lng:Number(point?.lng??point?.lon),lat:Number(point?.lat)};
}
function validLngLat(point){return Number.isFinite(point.lng)&&Number.isFinite(point.lat)}
function localPoint(point){
 const p=asLngLat(point);
 return {x:(p.lng-BOUNDS[0][0])*METERS_PER_LONGITUDE,y:(p.lat-BOUNDS[0][1])*METERS_PER_LATITUDE};
}
function lngLatPoint(point){
 return {lng:BOUNDS[0][0]+point.x/METERS_PER_LONGITUDE,lat:BOUNDS[0][1]+point.y/METERS_PER_LATITUDE};
}
function insideCollisionWorld(point){return point.x>=0&&point.x<=COLLISION_WORLD_WIDTH&&point.y>=0&&point.y<=COLLISION_WORLD_HEIGHT}
function collisionCellKey(x,y){return Math.floor(x/COLLISION_CELL_METERS)+':'+Math.floor(y/COLLISION_CELL_METERS)}
function pointInRing(x,y,ring){
 let inside=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const a=ring[i],b=ring[j];
  if((a.y>y)!==(b.y>y)&&x<(b.x-a.x)*(y-a.y)/(b.y-a.y||Number.EPSILON)+a.x)inside=!inside;
 }
 return inside;
}
function pointSegmentDistance(x,y,a,b){
 const dx=b.x-a.x,dy=b.y-a.y,length=dx*dx+dy*dy;
 if(length<=Number.EPSILON)return Math.hypot(x-a.x,y-a.y);
 const t=Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/length));
 return Math.hypot(x-(a.x+dx*t),y-(a.y+dy*t));
}
function footprintContains(footprint,x,y){
 if(x<footprint.minX||x>footprint.maxX||y<footprint.minY||y>footprint.maxY)return false;
 if(!pointInRing(x,y,footprint.rings[0]))return false;
 for(let i=1;i<footprint.rings.length;i++)if(pointInRing(x,y,footprint.rings[i]))return false;
 return true;
}
function footprintNear(footprint,x,y,radius){
 if(x<footprint.minX-radius||x>footprint.maxX+radius||y<footprint.minY-radius||y>footprint.maxY+radius)return false;
 for(const ring of footprint.rings)for(let i=0;i<ring.length;i++)if(pointSegmentDistance(x,y,ring[i],ring[(i+1)%ring.length])<=radius)return true;
 return false;
}
function nearbyFootprints(x,y,radius){
 const found=new Set(),span=Math.ceil(radius/COLLISION_CELL_METERS);
 const cx=Math.floor(x/COLLISION_CELL_METERS),cy=Math.floor(y/COLLISION_CELL_METERS);
 for(let oy=-span;oy<=span;oy++)for(let ox=-span;ox<=span;ox++)for(const footprint of buildingCollision.cells.get((cx+ox)+':'+(cy+oy))||[])found.add(footprint);
 return found;
}
function buildingCollisionAt(point,radiusMeters=1.2){
 if(!buildingCollision.ready)return false;
 const lngLat=asLngLat(point);
 if(!validLngLat(lngLat))return true;
 const p=localPoint(lngLat);
 for(const footprint of nearbyFootprints(p.x,p.y,radiusMeters)){
  if(footprintContains(footprint,p.x,p.y)||radiusMeters>0&&footprintNear(footprint,p.x,p.y,radiusMeters))return true;
 }
 return false;
}
function snapToWalkable(point,radiusMeters=1.2){
 const original=asLngLat(point);
 if(!validLngLat(original)||!buildingCollisionAt(original,radiusMeters))return {point:original,blocked:false,snapped:false,distance:0};
 const origin=localPoint(original);
 for(let radius=2;radius<=90;radius+=2){
  const samples=Math.max(12,Math.ceil(Math.PI*2*radius/3));
  for(let i=0;i<samples;i++){
   const angle=i/samples*Math.PI*2;
   const candidate=lngLatPoint({x:origin.x+Math.cos(angle)*radius,y:origin.y+Math.sin(angle)*radius});
   if(!buildingCollisionAt(candidate,radiusMeters))return {point:candidate,blocked:true,snapped:true,distance:radius};
  }
 }
 return {point:original,blocked:true,snapped:false,distance:0};
}
function resolveGroundMove(from,to,radiusMeters=1.2){
 let start=asLngLat(from),target=asLngLat(to);
 if(!validLngLat(start)||!validLngLat(target))return {point:start,blocked:true,distance:0};
 if(buildingCollisionAt(start,radiusMeters))start=snapToWalkable(start,radiusMeters).point;
 const a=localPoint(start),b=localPoint(target),distance=Math.hypot(b.x-a.x,b.y-a.y);
 const samples=Math.max(1,Math.ceil(distance/Math.max(2,radiusMeters*1.5)));
 let safe=start;
 for(let i=1;i<=samples;i++){
  const t=i/samples,candidate=lngLatPoint({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
  if(buildingCollisionAt(candidate,radiusMeters))return {point:safe,blocked:true,distance:distance*t};
  safe=candidate;
 }
 return {point:target,blocked:false,distance};
}
function featurePolygons(geometry){
 if(geometry?.type==='Polygon')return [geometry.coordinates];
 if(geometry?.type==='MultiPolygon')return geometry.coordinates;
 return [];
}
function addFootprint(rings,key){
 const normalized=rings.map(ring=>ring.map(asLngLat).filter(validLngLat).map(localPoint)).filter(ring=>ring.length>=3);
 if(!normalized.length)return null;
 let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
 for(const ring of normalized)for(const point of ring){minX=Math.min(minX,point.x);maxX=Math.max(maxX,point.x);minY=Math.min(minY,point.y);maxY=Math.max(maxY,point.y)}
 // Source tiles include a narrow fringe beyond maxBounds.  It is useful for
 // rendering at the edge, but cannot affect an agent in the playable world.
 if(maxX<0||minX>COLLISION_WORLD_WIDTH||maxY<0||minY>COLLISION_WORLD_HEIGHT)return null;
 const footprint={key,rings:normalized,minX,maxX,minY,maxY};
 buildingCollision.footprints.push(footprint);
 for(let y=Math.floor(minY/COLLISION_CELL_METERS);y<=Math.floor(maxY/COLLISION_CELL_METERS);y++)for(let x=Math.floor(minX/COLLISION_CELL_METERS);x<=Math.floor(maxX/COLLISION_CELL_METERS);x++){
  const cell=collisionCellKey(x*COLLISION_CELL_METERS,y*COLLISION_CELL_METERS),bucket=buildingCollision.cells.get(cell);
  if(bucket)bucket.push(footprint);else buildingCollision.cells.set(cell,[footprint]);
 }
 return footprint;
}
function collisionSample(){
 // This is primarily a diagnostic hook for the local test map.  The polygon
 // centroid is enough for most buildings; the triangle candidates cover
 // concave footprints without inventing collision from their bounding box.
 for(const footprint of buildingCollision.footprints){
  const outer=footprint.rings[0];
  let x=0,y=0;
  for(const point of outer){x+=point.x;y+=point.y}
  const candidates=[
   {x:x/outer.length,y:y/outer.length},
   {x:(footprint.minX+footprint.maxX)*.5,y:(footprint.minY+footprint.maxY)*.5}
  ];
  for(let i=1;i<outer.length-1;i++)candidates.push({x:(outer[0].x+outer[i].x+outer[i+1].x)/3,y:(outer[0].y+outer[i].y+outer[i+1].y)/3});
  for(const candidate of candidates)if(insideCollisionWorld(candidate)&&footprintContains(footprint,candidate.x,candidate.y))return {point:lngLatPoint(candidate),key:footprint.key};
 }
 return null;
}
function rebuildBuildingCollisionIndex(){
 if(!map||!map.isStyleLoaded()||!buildingCollision.dirty)return;
 let features=[];
 try{features=map.querySourceFeatures(COLLISION_SOURCE,{sourceLayer:COLLISION_LAYER,validate:false})}catch{return}
 if(!features.length)return;
 const seen=new Set();
 buildingCollision.cells.clear();
 buildingCollision.footprints.length=0;
 buildingCollision.rawFeatures=features.length;
 for(const feature of features){
  const polygons=featurePolygons(feature.geometry);
  for(let i=0;i<polygons.length;i++){
   const first=polygons[i]?.[0]?.[0],lng=Array.isArray(first)?first[0]:first?.lng,lat=Array.isArray(first)?first[1]:first?.lat;
   const stable=feature.id??feature.properties?.osm_id??feature.properties?.id??'shape';
   const key=String(stable)+':'+i+':'+Math.round(Number(lng)*1e7)+':'+Math.round(Number(lat)*1e7);
   if(seen.has(key))continue;
   seen.add(key);
   addFootprint(polygons[i],key);
  }
 }
 buildingCollision.ready=true;
 buildingCollision.dirty=false;
 buildingCollision.revision++;
 emit('cityfall:building-collision-index',{footprints:buildingCollision.footprints.length,features:buildingCollision.rawFeatures,revision:buildingCollision.revision});
}
function scheduleBuildingCollisionIndex(){
 if(!buildingCollision.dirty||buildingCollision.queued)return;
 buildingCollision.queued=true;
 const schedule=window.requestIdleCallback||((callback)=>window.setTimeout(callback,0));
 schedule(()=>{buildingCollision.queued=false;rebuildBuildingCollisionIndex()},{timeout:280});
}
function markCollisionDataDirty(event){
 if(event?.sourceId&&event.sourceId!==COLLISION_SOURCE)return;
 buildingCollision.dirty=true;
 scheduleBuildingCollisionIndex();
}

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
function collisionProbeFeature(){
 if(!collisionProbe)return {type:'FeatureCollection',features:[]};
 const features=[];
 const requested=[collisionProbe.requested.lng,collisionProbe.requested.lat],resolved=[collisionProbe.resolved.lng,collisionProbe.resolved.lat];
 if(collisionProbe.blocked)features.push({type:'Feature',properties:{kind:'blocked-path'},geometry:{type:'LineString',coordinates:[requested,resolved]}});
 if(collisionProbe.blocked)features.push({type:'Feature',properties:{kind:'blocked'},geometry:{type:'Point',coordinates:requested}});
 features.push({type:'Feature',properties:{kind:'walkable'},geometry:{type:'Point',coordinates:resolved}});
 return {type:'FeatureCollection',features};
}
function syncCollisionProbe(){
 const source=map?.getSource('cityfall-collision-probe');
 if(source)source.setData(collisionProbeFeature());
}
function updateCursor(){
 if(map)map.getCanvas().style.cursor=placementArmed||collisionProbeArmed?'crosshair':'';
}
function setPlacementArmed(value){
 placementArmed=Boolean(value);
 updateCursor();
 return placementArmed;
}
function setCollisionProbeArmed(value){
 collisionProbeArmed=Boolean(value);
 updateCursor();
 return collisionProbeArmed;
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
 map.addSource('cityfall-collision-probe',{type:'geojson',data:collisionProbeFeature()});
 map.addLayer({
  id:'cityfall-collision-probe-path',type:'line',source:'cityfall-collision-probe',
  filter:['==',['get','kind'],'blocked-path'],
  paint:{'line-color':'#f2b57a','line-width':2,'line-dasharray':[1.2,1.2]}
 });
 map.addLayer({
  id:'cityfall-collision-probe-blocked',type:'circle',source:'cityfall-collision-probe',
  filter:['==',['get','kind'],'blocked'],
  paint:{'circle-radius':6,'circle-color':'#e98073','circle-stroke-width':2,'circle-stroke-color':'#fff0e8'}
 });
 map.addLayer({
  id:'cityfall-collision-probe-walkable',type:'circle',source:'cityfall-collision-probe',
  filter:['==',['get','kind'],'walkable'],
  paint:{'circle-radius':6,'circle-color':'#72e2c0','circle-stroke-width':2,'circle-stroke-color':'#e7fff6'}
 });
 map.on('click',event=>{
  if(collisionProbeArmed){
   const requested={lng:event.lngLat.lng,lat:event.lngLat.lat},result=snapToWalkable(requested,1.2);
   collisionProbe={requested,resolved:result.point,blocked:result.blocked,snapped:result.snapped,distance:result.distance};
   setCollisionProbeArmed(false);
   syncCollisionProbe();
   emit('cityfall:collision-probe',collisionProbe);
   return;
  }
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
    rebuildBuildingCollisionIndex();
    map.on('sourcedata',markCollisionDataDirty);
    map.on('idle',scheduleBuildingCollisionIndex);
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
 collisionProbeArmed=false;
 safeZone=null;
 collisionProbe=null;
 buildingCollision.cells.clear();
 buildingCollision.footprints.length=0;
 buildingCollision.ready=false;
 buildingCollision.rawFeatures=0;
 buildingCollision.dirty=true;
 buildingCollision.queued=false;
 if(map){map.remove();map=null}
}
function clearSafeZone(){
 safeZone=null;
 setPlacementArmed(false);
 syncZone();
}
function clearCollisionProbe(){
 collisionProbe=null;
 setCollisionProbeArmed(false);
 syncCollisionProbe();
}
function resetCamera(){
 if(map)map.easeTo({...START_CAMERA,duration:520,essential:true});
}
function diagnostics(){
 if(!map)return {ready:false};
 let sourceBuildings=0,renderedBuildings=0;
 try{sourceBuildings=map.querySourceFeatures('openfreemap-manhattan',{sourceLayer:'building'}).length}catch{}
 try{renderedBuildings=map.queryRenderedFeatures({layers:['building-shadow']}).length}catch{}
 return {ready:true,zoom:map.getZoom(),pitch:map.getPitch(),sourceBuildings,renderedBuildings,collisionReady:buildingCollision.ready,collisionFootprints:buildingCollision.footprints.length,collisionRevision:buildingCollision.revision};
}

window.CityfallOpenFreeMap=Object.freeze({
 activate,
 deactivate,
 clearSafeZone,
 clearCollisionProbe,
 resetCamera,
 setPlacementArmed,
 setCollisionProbeArmed,
 buildingCollisionAt,
 snapToWalkable,
 resolveGroundMove,
 collisionSample,
 diagnostics,
 get placementArmed(){return placementArmed},
 get collisionProbeArmed(){return collisionProbeArmed},
 get ready(){return Boolean(map)}
});
window.dispatchEvent(new Event('cityfall:openfreemap-api-ready'));
