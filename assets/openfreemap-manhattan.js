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
const OPERATION_LNGLAT_BOUNDS=[[-74.006,40.742],[-73.966,40.772]];
const OPERATION_STEP=1/12;
const OPERATION_TOOLS=Object.freeze({
 zone:{label:'Safe zone',price:180,radius:54,capacity:36000},
 lookout:{label:'Lookout',price:150,range:235,reload:.82,damage:3.1,color:'#9bcdea'},
 turret:{label:'Turret',price:240,range:165,reload:.27,damage:2.1,color:'#e4c77d'},
 mortar:{label:'Mortar',price:390,range:360,reload:3.4,damage:13,blast:31,color:'#d5a6df'}
});
let map=null;
let safeZone=null;
let placementArmed=false;
let collisionProbe=null;
let collisionProbeArmed=false;
const buildingCollision={cells:new Map(),footprints:[],ready:false,rawFeatures:0,revision:0,queued:false,dirty:true,emptyAttempts:0};
const operation={active:false,pending:false,phase:'offline',tool:null,orbit:false,zones:[],defenses:[],civilians:[],zombies:[],budget:1800,population:0,saved:0,lost:0,killed:0,wave:0,waves:3,waveDelay:0,clock:0,accumulator:0,lastFrame:0,lastLayer:0,lastUi:0,frame:0,nextId:1,sampleCursor:0,message:'Loading operation…'};
let operationOrbitPointer=null;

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
const OPERATION_AREA=(()=>{
 const a=localPoint(OPERATION_LNGLAT_BOUNDS[0]),b=localPoint(OPERATION_LNGLAT_BOUNDS[1]);
 return {minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y)};
})();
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
function buildingFootprintAtLocal(point,radiusMeters=0){
 if(!buildingCollision.ready)return null;
 for(const footprint of nearbyFootprints(point.x,point.y,radiusMeters)){
  if(footprintContains(footprint,point.x,point.y)||radiusMeters>0&&footprintNear(footprint,point.x,point.y,radiusMeters))return footprint;
 }
 return null;
}
function buildingCollisionLocal(point,radiusMeters=1.2){return Boolean(buildingFootprintAtLocal(point,radiusMeters))}
function buildingCollisionAt(point,radiusMeters=1.2){
 const lngLat=asLngLat(point);
 if(!validLngLat(lngLat))return true;
 return buildingCollisionLocal(localPoint(lngLat),radiusMeters);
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
 if(!map||!buildingCollision.dirty)return;
 let features=[];
 // querySourceFeatures is safe as soon as the source has streamed geometry.
 // On phones MapLibre can keep isStyleLoaded() false while glyphs or distant
 // tiles settle, even though nearby building footprints are ready to use.
 try{features=map.querySourceFeatures(COLLISION_SOURCE,{sourceLayer:COLLISION_LAYER,validate:false})}catch{buildingCollision.emptyAttempts++;return}
 if(!features.length){buildingCollision.emptyAttempts++;return}
 buildingCollision.emptyAttempts=0;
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
 if(operation.active&&operation.pending)resetOperation();
}
function scheduleBuildingCollisionIndex(delay=32){
 if(!map||!buildingCollision.dirty||buildingCollision.queued)return;
 buildingCollision.queued=true;
 window.setTimeout(()=>{
  buildingCollision.queued=false;
  rebuildBuildingCollisionIndex();
  // Local vector tiles can arrive well after MapLibre's style "load" event,
  // especially on a cold phone cache. Keep a single, increasingly relaxed
  // retry alive until the current tile snapshot becomes queryable.
  if(map&&buildingCollision.dirty&&!buildingCollision.ready)scheduleBuildingCollisionIndex(Math.min(640,Math.max(80,buildingCollision.emptyAttempts*40)));
 },delay);
}
function markCollisionDataDirty(event){
 if(event?.sourceId&&event.sourceId!==COLLISION_SOURCE)return;
 // An operation stays inside the initially loaded Midtown envelope. Keep that
 // collision snapshot stable while players explore elsewhere on the map, so
 // a distant camera pan never makes active agents forget local buildings.
 if(operation.active&&!operation.pending&&buildingCollision.ready)return;
 buildingCollision.dirty=true;
 scheduleBuildingCollisionIndex();
}

function insideOperation(point,margin=0){
 return point.x>=OPERATION_AREA.minX+margin&&point.x<=OPERATION_AREA.maxX-margin&&point.y>=OPERATION_AREA.minY+margin&&point.y<=OPERATION_AREA.maxY-margin;
}
function operationWalkable(point,radius=1.4){return insideOperation(point,radius)&&!buildingCollisionLocal(point,radius)}
function interiorFootprintPoint(footprint,accept=()=>true){
 const outer=footprint.rings[0];
 let x=0,y=0;
 for(const point of outer){x+=point.x;y+=point.y}
 const candidates=[{x:x/outer.length,y:y/outer.length},{x:(footprint.minX+footprint.maxX)*.5,y:(footprint.minY+footprint.maxY)*.5}];
 for(let i=1;i<outer.length-1;i++)candidates.push({x:(outer[0].x+outer[i].x+outer[i+1].x)/3,y:(outer[0].y+outer[i].y+outer[i+1].y)/3});
 return candidates.find(candidate=>accept(candidate)&&footprintContains(footprint,candidate.x,candidate.y))||null;
}
function snapOperationGround(point,radius=1.4){
 if(operationWalkable(point,radius))return point;
 for(let distance=2;distance<=96;distance+=2){
  const samples=Math.max(12,Math.ceil(Math.PI*2*distance/3));
  for(let i=0;i<samples;i++){
   const angle=i/samples*Math.PI*2,candidate={x:point.x+Math.cos(angle)*distance,y:point.y+Math.sin(angle)*distance};
   if(operationWalkable(candidate,radius))return candidate;
  }
 }
 return null;
}
function resolveOperationMove(from,to,radius=1.4){
 let start={x:from.x,y:from.y};
 if(!operationWalkable(start,radius)){
  const snapped=snapOperationGround(start,radius);
  if(!snapped)return {point:start,blocked:true};
  start=snapped;
 }
 const dx=to.x-start.x,dy=to.y-start.y,distance=Math.hypot(dx,dy),steps=Math.max(1,Math.ceil(distance/2));
 let safe=start;
 for(let i=1;i<=steps;i++){
  const candidate={x:start.x+dx*i/steps,y:start.y+dy*i/steps};
  if(!operationWalkable(candidate,radius))return {point:safe,blocked:true};
  safe=candidate;
 }
 return {point:safe,blocked:false};
}
function randomOperationGround(edge=false){
 const margin=18;
 for(let attempt=0;attempt<260;attempt++){
  let x,y;
  if(edge){
   const side=Math.floor(Math.random()*4),along=Math.random();
   if(side===0){x=OPERATION_AREA.minX+margin;y=OPERATION_AREA.minY+(OPERATION_AREA.maxY-OPERATION_AREA.minY)*along}
   else if(side===1){x=OPERATION_AREA.maxX-margin;y=OPERATION_AREA.minY+(OPERATION_AREA.maxY-OPERATION_AREA.minY)*along}
   else if(side===2){x=OPERATION_AREA.minX+(OPERATION_AREA.maxX-OPERATION_AREA.minX)*along;y=OPERATION_AREA.minY+margin}
   else{x=OPERATION_AREA.minX+(OPERATION_AREA.maxX-OPERATION_AREA.minX)*along;y=OPERATION_AREA.maxY-margin}
  }else{x=OPERATION_AREA.minX+margin+Math.random()*(OPERATION_AREA.maxX-OPERATION_AREA.minX-margin*2);y=OPERATION_AREA.minY+margin+Math.random()*(OPERATION_AREA.maxY-OPERATION_AREA.minY-margin*2)}
  const point={x,y};
  if(operationWalkable(point,1.7))return point;
 }
 return snapOperationGround({x:(OPERATION_AREA.minX+OPERATION_AREA.maxX)*.5,y:(OPERATION_AREA.minY+OPERATION_AREA.maxY)*.5},1.7);
}
function operationConstrained(){return Boolean(window.matchMedia?.('(max-width:700px)').matches)||Number(navigator.hardwareConcurrency||4)<=4}
function operationActiveWeight(){let total=0;for(const civilian of operation.civilians)if(civilian.alive&&!civilian.safe)total+=civilian.weight;return total}
function operationNearestZone(point,allowFull=false){
 let best=null,bestDistance=Infinity;
 for(const zone of operation.zones){
  if(zone.hp<=0||!allowFull&&zone.saved>=zone.capacity)continue;
  const distance=(zone.x-point.x)**2+(zone.y-point.y)**2;
  if(distance<bestDistance){bestDistance=distance;best=zone}
 }
 return best;
}
function operationNearestZombie(point,range=Infinity){
 let best=null,bestDistance=range*range;
 for(const zombie of operation.zombies){
  if(!zombie.alive)continue;
  const distance=(zombie.x-point.x)**2+(zombie.y-point.y)**2;
  if(distance<bestDistance){bestDistance=distance;best=zombie}
 }
 return best;
}
function operationNearestCivilian(point){
 let best=null,bestDistance=Infinity;
 for(const civilian of operation.civilians){
  if(!civilian.alive||civilian.safe)continue;
  const distance=(civilian.x-point.x)**2+(civilian.y-point.y)**2;
  if(distance<bestDistance){bestDistance=distance;best=civilian}
 }
 return best;
}
function moveOperationAgent(agent,target,speed,dt,radius){
 const dx=target.x-agent.x,dy=target.y-agent.y,distance=Math.hypot(dx,dy);
 if(distance<.2)return false;
 const step=Math.min(speed*dt,distance),next={x:agent.x+dx/distance*step,y:agent.y+dy/distance*step};
 const direct=resolveOperationMove(agent,next,radius),moved=Math.hypot(direct.point.x-agent.x,direct.point.y-agent.y)>.02;
 if(moved){agent.x=direct.point.x;agent.y=direct.point.y;if(!direct.blocked)return true}
 if(!direct.blocked)return false;
 const nx=-dy/distance,ny=dx/distance;
 for(const sign of [1,-1]){
  const side={x:agent.x+nx*step*sign+dx/distance*step*.18,y:agent.y+ny*step*sign+dy/distance*step*.18};
  const slide=resolveOperationMove(agent,side,radius);
  if(Math.hypot(slide.point.x-agent.x,slide.point.y-agent.y)>.02){agent.x=slide.point.x;agent.y=slide.point.y;return true}
 }
 return moved;
}
function killOperationZombie(zombie){
 if(!zombie.alive)return;
 zombie.alive=false;
 operation.killed++;
 operation.budget+=3;
}
function loseOperationCivilian(civilian){
 if(!civilian.alive)return;
 civilian.alive=false;
 operation.lost+=civilian.weight;
}
function updateOperationCivilians(dt){
 for(const civilian of operation.civilians){
  if(!civilian.alive||civilian.safe)continue;
  const zone=operationNearestZone(civilian),threat=operationNearestZombie(civilian,105);
  if(zone&&Math.hypot(zone.x-civilian.x,zone.y-civilian.y)<zone.radius-3){
   civilian.safe=true;zone.saved+=civilian.weight;operation.saved+=civilian.weight;continue;
  }
  let target=zone?zone:null;
  if(threat){
   const dx=civilian.x-threat.x,dy=civilian.y-threat.y,distance=Math.hypot(dx,dy)||1;
   target={x:civilian.x+dx/distance*145,y:civilian.y+dy/distance*145};
  }else if(!target){
   if(!civilian.wander||Math.hypot(civilian.x-civilian.wander.x,civilian.y-civilian.wander.y)<20)civilian.wander=randomOperationGround(false);
   target=civilian.wander;
  }
  if(target)moveOperationAgent(civilian,target,threat?15:10.5,dt,1.35);
 }
}
function updateOperationDefenses(dt){
 for(const defense of operation.defenses){
  defense.cooldown-=dt;
  if(defense.cooldown>0)continue;
  const target=operationNearestZombie(defense,defense.range);
  if(!target)continue;
  defense.cooldown=defense.reload;
  if(defense.type==='mortar'){
   for(const zombie of operation.zombies)if(zombie.alive&&Math.hypot(zombie.x-target.x,zombie.y-target.y)<=defense.blast){zombie.hp-=defense.damage;if(zombie.hp<=0)killOperationZombie(zombie)}
  }else{target.hp-=defense.damage;if(target.hp<=0)killOperationZombie(target)}
 }
}
function updateOperationZombies(dt){
 for(const zombie of operation.zombies){
  if(!zombie.alive)continue;
  const civilian=operationNearestCivilian(zombie);
  if(civilian){
   const distance=Math.hypot(civilian.x-zombie.x,civilian.y-zombie.y);
   if(distance<5.2){civilian.hp-=dt*1.25*(1+operation.wave*.09);if(civilian.hp<=0)loseOperationCivilian(civilian)}
   else moveOperationAgent(zombie,civilian,8.3+operation.wave*.55,dt,1.5);
   continue;
  }
  const zone=operationNearestZone(zombie,true);
  if(!zone)continue;
  const distance=Math.hypot(zone.x-zombie.x,zone.y-zombie.y);
  if(distance<zone.radius*.82){
   zone.hp=Math.max(0,zone.hp-dt*(1.15+operation.wave*.12));
   if(zone.hp===0)operation.message='A safe zone has been overrun. Keep roof defenses watching its approaches.';
  }else moveOperationAgent(zombie,zone,8.3+operation.wave*.55,dt,1.5);
 }
}
function spawnOperationWave(){
 const base=operationConstrained()?[26,39,52]:[36,54,74],count=base[Math.max(0,operation.wave-1)]||base.at(-1);
 for(let i=0;i<count;i++){
  const point=randomOperationGround(true);
  if(!point)break;
  operation.zombies.push({id:operation.nextId++,x:point.x,y:point.y,hp:4.1+operation.wave*.9,alive:true});
 }
 operation.waveDelay=0;
 operation.message='WAVE '+operation.wave+'/'+operation.waves+' ACTIVE · infected are routing around real building footprints.';
}
function finishOperation(win){
 operation.phase=win?'won':'lost';
 operation.tool=null;
 operation.message=win?'MANHATTAN SECURED · every wave cleared. Restart to defend it again.':'OPERATION LOST · no civilians reached safety. Restart and build more coverage.';
 updateOperationUi();
 syncOperationMap();
}
function operationTick(dt){
 operation.clock+=dt;
 updateOperationCivilians(dt);
 updateOperationDefenses(dt);
 updateOperationZombies(dt);
 operation.zombies=operation.zombies.filter(zombie=>zombie.alive);
 if(operationActiveWeight()===0&&operation.saved===0){finishOperation(false);return}
 if(operation.zombies.length)return;
 if(operation.wave<operation.waves){
  if(!operation.waveDelay){operation.waveDelay=4;operation.message='WAVE '+operation.wave+' CLEAR · next horde arrives in 4 seconds.'}
  operation.waveDelay-=dt;
  if(operation.waveDelay<=0){operation.wave++;spawnOperationWave()}
 }else finishOperation(true);
}
function operationCircle(zone){
 const coordinates=[];
 for(let i=0;i<=32;i++){
  const angle=i/32*Math.PI*2;
  coordinates.push([zone.x+Math.cos(angle)*zone.radius,zone.y+Math.sin(angle)*zone.radius]);
 }
 return coordinates.map(lngLatPoint).map(point=>[point.lng,point.lat]);
}
function featureCollection(features){return {type:'FeatureCollection',features}}
function setOperationSource(id,data){const source=map?.getSource(id);if(source)source.setData(data)}
function syncOperationMap(){
 if(!map)return;
 const zones=operation.zones.filter(zone=>zone.hp>0).map(zone=>({type:'Feature',properties:{hp:zone.hp/zone.maxHp},geometry:{type:'Polygon',coordinates:[operationCircle(zone)]}}));
 const agents=[];
 for(const civilian of operation.civilians)if(civilian.alive&&!civilian.safe){const point=lngLatPoint(civilian);agents.push({type:'Feature',properties:{kind:'civilian'},geometry:{type:'Point',coordinates:[point.lng,point.lat]}})}
 for(const zombie of operation.zombies)if(zombie.alive){const point=lngLatPoint(zombie);agents.push({type:'Feature',properties:{kind:'zombie'},geometry:{type:'Point',coordinates:[point.lng,point.lat]}})}
 const defenses=operation.defenses.map(defense=>{const point=lngLatPoint(defense);return {type:'Feature',properties:{type:defense.type},geometry:{type:'Point',coordinates:[point.lng,point.lat]}}});
 setOperationSource('cityfall-operation-zones',featureCollection(zones));
 setOperationSource('cityfall-operation-agents',featureCollection(agents));
 setOperationSource('cityfall-operation-defenses',featureCollection(defenses));
}
function operationStatus(text){operation.message=text;updateOperationUi()}
function updateOperationUi(){
 const status=document.getElementById('openFreeMapStatus');
 if(status){status.textContent=operation.message;status.classList.remove('error')}
 const setText=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=value};
 setText('ofmBudget','$'+Math.round(operation.budget).toLocaleString());
 setText('ofmCivilians',operation.population?Math.max(0,operation.population-operation.lost).toLocaleString():'—');
 setText('ofmInfected',operation.zombies.length.toLocaleString());
 setText('ofmWave',operation.phase==='planning'?'PLAN':operation.phase==='preparing'?'LOAD':operation.phase==='won'?'CLEAR':operation.phase==='lost'?'LOST':operation.wave+'/'+operation.waves);
 const planning=operation.active&&operation.phase==='planning';
 for(const button of document.querySelectorAll('[data-ofm-tool]')){
  const tool=OPERATION_TOOLS[button.dataset.ofmTool];
  button.classList.toggle('selected',operation.tool===button.dataset.ofmTool);
  button.disabled=!planning||operation.budget<tool.price;
  button.setAttribute('aria-pressed',String(operation.tool===button.dataset.ofmTool));
 }
 const start=document.getElementById('ofmStartBtn'),pause=document.getElementById('ofmPauseBtn'),restart=document.getElementById('ofmRestartBtn'),orbit=document.getElementById('ofmOrbitBtn');
 if(start){start.disabled=!planning||!operation.zones.some(zone=>zone.hp>0);start.textContent=operation.phase==='planning'?'START OUTBREAK':operation.phase==='won'||operation.phase==='lost'?'OPERATION COMPLETE':'OUTBREAK ACTIVE'}
 if(pause){pause.disabled=!operation.active||!['live','paused'].includes(operation.phase);pause.textContent=operation.phase==='paused'?'RESUME':'PAUSE'}
 if(restart)restart.disabled=!operation.active;
 if(orbit){orbit.classList.toggle('orbit-active',operation.orbit);orbit.setAttribute('aria-pressed',String(operation.orbit));orbit.textContent=operation.orbit?'ORBIT ON':'ORBIT'}
}
function resetOperation(){
 if(!operation.active||!buildingCollision.ready||!buildingCollision.footprints.length)return;
 const constrained=operationConstrained(),cohorts=constrained?112:180;
 operation.pending=false;operation.phase='planning';operation.tool=null;operation.zones=[];operation.defenses=[];operation.civilians=[];operation.zombies=[];operation.budget=1800;operation.population=constrained?50000:72000;operation.saved=0;operation.lost=0;operation.killed=0;operation.wave=0;operation.waveDelay=0;operation.clock=0;operation.accumulator=0;operation.nextId=1;
 const baseWeight=Math.floor(operation.population/cohorts),remainder=operation.population%cohorts;
 for(let i=0;i<cohorts;i++){
  const point=randomOperationGround(false);
  if(!point)continue;
  operation.civilians.push({id:operation.nextId++,x:point.x,y:point.y,weight:baseWeight+(i<remainder?1:0),hp:2.7,alive:true,safe:false,wander:null});
 }
 operation.message='PLANNING · place a safe zone on clear ground, then allocate roof defenses on real buildings.';
 syncOperationMap();updateOperationUi();startOperationFrame();
}
function startOperation(){
 operation.active=true;operation.pending=true;operation.phase='preparing';operation.message='Loading real building footprints for the Manhattan operation…';
 bindOperationUi();updateOperationUi();
 if(buildingCollision.ready&&buildingCollision.footprints.length)resetOperation();
 else startOperationFrame();
}
function startOutbreak(){
 if(operation.phase!=='planning')return;
 if(!operation.zones.some(zone=>zone.hp>0)){operationStatus('Build at least one safe zone before starting the outbreak.');return}
 operation.phase='live';operation.wave=1;spawnOperationWave();setOperationTool(null);syncOperationMap();updateOperationUi();
}
function toggleOperationPause(){
 if(operation.phase==='live'){operation.phase='paused';operationStatus('OUTBREAK PAUSED · pan, orbit, or review your placements.')}
 else if(operation.phase==='paused'){operation.phase='live';operationStatus('OUTBREAK RESUMED.')}
 updateOperationUi();
}
function setOperationTool(tool){
 if(tool&&operation.phase!=='planning')return;
 setOperationOrbit(false);
 operation.tool=operation.tool===tool?null:tool;
 updateCursor();
 const definition=OPERATION_TOOLS[operation.tool];
 if(definition)operationStatus(operation.tool==='zone'?'SAFE ZONE SELECTED · tap clear street-level ground.':definition.label.toUpperCase()+' SELECTED · tap a real building roof.');
 else updateOperationUi();
}
function placeOperationTool(lngLat){
 const definition=OPERATION_TOOLS[operation.tool];
 if(!definition||operation.phase!=='planning')return;
 const point=localPoint(lngLat);
 if(!insideOperation(point,3)){operationStatus('Place assets inside the active Midtown operation area.');return}
 if(operation.budget<definition.price){operationStatus('Insufficient budget for '+definition.label+'.');return}
 if(operation.tool==='zone'){
  if(!operationWalkable(point,definition.radius*.03)){operationStatus('Safe zones need clear ground, not a building footprint.');return}
  if(operation.zones.some(zone=>Math.hypot(zone.x-point.x,zone.y-point.y)<zone.radius+definition.radius+25)){operationStatus('Safe zones need more separation.');return}
  operation.zones.push({id:operation.nextId++,x:point.x,y:point.y,radius:definition.radius,capacity:definition.capacity,saved:0,hp:240,maxHp:240});
  operation.budget-=definition.price;
  operationStatus('SAFE ZONE DEPLOYED · civilians will route here when the outbreak starts.');
 }else{
  const footprint=buildingFootprintAtLocal(point,.5);
  if(!footprint){operationStatus(definition.label.toUpperCase()+' needs a real building roof.');return}
  if(operation.defenses.some(defense=>defense.footprintKey===footprint.key)){operationStatus('That building already has a tactical role.');return}
  const anchor=interiorFootprintPoint(footprint,candidate=>insideOperation(candidate,2));
  if(!anchor){operationStatus('That roof is outside the active operation area.');return}
  operation.defenses.push({id:operation.nextId++,type:operation.tool,footprintKey:footprint.key,x:anchor.x,y:anchor.y,range:definition.range,reload:definition.reload,damage:definition.damage,blast:definition.blast||0,cooldown:definition.reload*.35});
  operation.budget-=definition.price;
  operationStatus(definition.label.toUpperCase()+' ALLOCATED · it now covers nearby streets from a real roof.');
 }
 operation.tool=null;updateCursor();syncOperationMap();updateOperationUi();
}
function handleOperationMapClick(event){
 if(!operation.active||!operation.tool)return;
 placeOperationTool({lng:event.lngLat.lng,lat:event.lngLat.lat});
}
function operationFrame(now){
 if(!operation.active||!map){operation.frame=0;return}
 const elapsed=operation.lastFrame?Math.min(.25,(now-operation.lastFrame)/1000):0;
 operation.lastFrame=now;
 if(operation.phase==='live'){
  operation.accumulator+=elapsed;
  let steps=0;
  while(operation.accumulator>=OPERATION_STEP&&steps++<3&&operation.phase==='live'){operationTick(OPERATION_STEP);operation.accumulator-=OPERATION_STEP}
 }
 if(now-operation.lastLayer>72){operation.lastLayer=now;syncOperationMap()}
 if(now-operation.lastUi>150){operation.lastUi=now;updateOperationUi()}
 operation.frame=requestAnimationFrame(operationFrame);
}
function startOperationFrame(){if(!operation.frame)operation.frame=requestAnimationFrame(operationFrame)}
function setOperationOrbit(enabled){
 operation.orbit=Boolean(enabled&&map);
 operationOrbitPointer=null;
 if(map){
  if(operation.orbit)map.dragPan.disable();else map.dragPan.enable();
  map.getContainer().classList.toggle('ofm-orbit-active',operation.orbit);
 }
 updateCursor();updateOperationUi();
}
function attachOperationOrbitInput(){
 const canvas=map.getCanvas();
 const stop=event=>{event.preventDefault();event.stopImmediatePropagation()};
 canvas.addEventListener('pointerdown',event=>{
  if(!operation.active||!operation.orbit)return;
  if(operationOrbitPointer&&operationOrbitPointer.id!==event.pointerId){operationOrbitPointer=null;return}
  operationOrbitPointer={id:event.pointerId,x:event.clientX,y:event.clientY};
  canvas.setPointerCapture?.(event.pointerId);stop(event);
 },true);
 canvas.addEventListener('pointermove',event=>{
  const pointer=operationOrbitPointer;
  if(!pointer||pointer.id!==event.pointerId||!operation.orbit)return;
  const dx=event.clientX-pointer.x,dy=event.clientY-pointer.y;
  pointer.x=event.clientX;pointer.y=event.clientY;
  map.jumpTo({bearing:map.getBearing()+dx*.42,pitch:Math.max(26,Math.min(72,map.getPitch()+dy*.25))});
  stop(event);
 },true);
 const release=event=>{if(operationOrbitPointer?.id!==event.pointerId)return;operationOrbitPointer=null;stop(event)};
 canvas.addEventListener('pointerup',release,true);
 canvas.addEventListener('pointercancel',release,true);
}
function bindOperationUi(){
 if(operation.uiBound)return;
 operation.uiBound=true;
 for(const button of document.querySelectorAll('[data-ofm-tool]'))button.addEventListener('click',()=>setOperationTool(button.dataset.ofmTool));
 document.getElementById('ofmStartBtn')?.addEventListener('click',startOutbreak);
 document.getElementById('ofmPauseBtn')?.addEventListener('click',toggleOperationPause);
 document.getElementById('ofmOrbitBtn')?.addEventListener('click',()=>setOperationOrbit(!operation.orbit));
 document.getElementById('ofmResetViewBtn')?.addEventListener('click',resetCamera);
 document.getElementById('ofmRestartBtn')?.addEventListener('click',resetOperation);
}
function stopOperation(){
 operation.active=false;operation.pending=false;operation.phase='offline';operation.tool=null;
 if(operation.frame){cancelAnimationFrame(operation.frame);operation.frame=0}
 setOperationOrbit(false);
}
function operationDiagnostics(){
 let agentsInBuildings=0;
 for(const civilian of operation.civilians)if(civilian.alive&&!civilian.safe&&buildingCollisionLocal(civilian,1.05))agentsInBuildings++;
 for(const zombie of operation.zombies)if(zombie.alive&&buildingCollisionLocal(zombie,1.15))agentsInBuildings++;
 return {active:operation.active,phase:operation.phase,wave:operation.wave,waves:operation.waves,budget:operation.budget,civilians:operationActiveWeight(),saved:operation.saved,lost:operation.lost,infected:operation.zombies.length,zones:operation.zones.length,defenses:operation.defenses.length,agentsInBuildings};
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
 if(map)map.getCanvas().style.cursor=operation.orbit?'grab':placementArmed||collisionProbeArmed||operation.tool?'crosshair':'';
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
  if(operation.active){handleOperationMapClick(event);return}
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
function addOperationLayers(){
 map.addSource('cityfall-operation-zones',{type:'geojson',data:featureCollection([])});
 map.addLayer({id:'cityfall-operation-zone-fill',type:'fill',source:'cityfall-operation-zones',paint:{'fill-color':'#57d5b5','fill-opacity':.16}});
 map.addLayer({id:'cityfall-operation-zone-line',type:'line',source:'cityfall-operation-zones',paint:{'line-color':'#8ef0d4','line-width':2.4,'line-opacity':.9}});
 map.addSource('cityfall-operation-agents',{type:'geojson',data:featureCollection([])});
 const agentPaint={'circle-radius':['interpolate',['linear'],['zoom'],11,1.25,14,2.7,15.5,4.2],'circle-pitch-alignment':'map','circle-pitch-scale':'map','circle-stroke-width':.55,'circle-stroke-color':'#09151b'};
 map.addLayer({id:'cityfall-operation-civilians',type:'circle',source:'cityfall-operation-agents',filter:['==',['get','kind'],'civilian'],paint:{...agentPaint,'circle-color':'#dff7f2','circle-opacity':.94}});
 map.addLayer({id:'cityfall-operation-zombies',type:'circle',source:'cityfall-operation-agents',filter:['==',['get','kind'],'zombie'],paint:{...agentPaint,'circle-color':'#f26068','circle-opacity':.98,'circle-stroke-color':'#ffe5de','circle-stroke-width':.7}});
 map.addSource('cityfall-operation-defenses',{type:'geojson',data:featureCollection([])});
 map.addLayer({id:'cityfall-operation-defenses',type:'circle',source:'cityfall-operation-defenses',paint:{'circle-radius':['interpolate',['linear'],['zoom'],11,4.5,14,7,15.5,10],'circle-pitch-alignment':'map','circle-pitch-scale':'map','circle-color':['match',['get','type'],'lookout','#9bcdea','turret','#e4c77d','mortar','#d5a6df','#d6f1e9'],'circle-stroke-color':'#effff8','circle-stroke-width':1.4}});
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
   map.touchZoomRotate?.enable?.();
   map.touchPitch?.enable?.();
   map.on('error',event=>emit('cityfall:manhattan-map-error',event?.error));
   map.once('load',()=>{
    window.clearTimeout(timeout);
    addTestLayers();
    addOperationLayers();
    attachOperationOrbitInput();
    rebuildBuildingCollisionIndex();
    scheduleBuildingCollisionIndex();
    map.on('sourcedata',markCollisionDataDirty);
    map.on('idle',scheduleBuildingCollisionIndex);
    map.getCanvas().setAttribute('aria-label','Offline 3D Manhattan outbreak operation');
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
 stopOperation();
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
 buildingCollision.emptyAttempts=0;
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
function projectPoint(point){
 if(!map)return null;
 const projected=map.project(asLngLat(point));
 return {x:projected.x,y:projected.y};
}
function operationSampleGround(){
 const point=randomOperationGround(false);
 return point?lngLatPoint(point):null;
}
function operationSampleBuilding(){
 let fallback=null,canvas=null;
 if(map)canvas=map.getCanvas();
 const footprints=buildingCollision.footprints;
 for(let offset=0;offset<footprints.length;offset++){
  const footprint=footprints[(operation.sampleCursor+offset)%footprints.length];
  const point=interiorFootprintPoint(footprint,candidate=>insideOperation(candidate,2));
  if(!point)continue;
  const lngLat=lngLatPoint(point);
  if(!fallback)fallback=lngLat;
  if(canvas&&map){
   const projected=map.project(lngLat);
   if(projected.x>=18&&projected.x<=canvas.clientWidth-18&&projected.y>=18&&projected.y<=canvas.clientHeight-18){operation.sampleCursor=(operation.sampleCursor+offset+1)%footprints.length;return lngLat}
  }
 }
 return fallback;
}
function diagnostics(){
 if(!map)return {ready:false};
 let sourceBuildings=0,renderedBuildings=0;
 try{sourceBuildings=map.querySourceFeatures('openfreemap-manhattan',{sourceLayer:'building'}).length}catch{}
 try{renderedBuildings=map.queryRenderedFeatures({layers:['building-shadow']}).length}catch{}
 return {ready:true,zoom:map.getZoom(),bearing:map.getBearing(),pitch:map.getPitch(),sourceBuildings,renderedBuildings,collisionReady:buildingCollision.ready,collisionFootprints:buildingCollision.footprints.length,collisionRevision:buildingCollision.revision,collisionDirty:buildingCollision.dirty,collisionQueued:buildingCollision.queued,collisionEmptyAttempts:buildingCollision.emptyAttempts};
}

window.CityfallOpenFreeMap=Object.freeze({
 activate,
 deactivate,
 startOperation,
 restartOperation:resetOperation,
 operationDiagnostics,
 operationSampleGround,
 operationSampleBuilding,
 projectPoint,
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
