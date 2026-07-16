
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
let deferredPrompt=null;
let globe=null, heroGlobe=null;

const map=L.map("map2d").setView([28,10],2);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:18,attribution:"© OpenStreetMap"}).addTo(map);

const layers={earthquake:L.layerGroup().addTo(map),natural:L.layerGroup().addTo(map),weather:L.layerGroup().addTo(map),radar:null};

let state={place:null,weather:null,air:null,quakes:[],events:[],radarFrames:[],radarIndex:0,radarPlaying:false,radarTimer:null,radarHost:"",mapMode:"2d",favorites:JSON.parse(localStorage.getItem("novaFavorites")||'["München","Nürnberg","Berlin","Tokio"]')};

async function getJSON(url,timeout=15000){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  try{
    const r=await fetch(url,{signal:controller.signal,headers:{Accept:"application/json"}});
    if(!r.ok)throw new Error("API-Fehler "+r.status);
    return await r.json();
  }catch(error){
    if(error.name==="AbortError")throw new Error("Zeitüberschreitung bei der Datenquelle");
    throw error;
  }finally{clearTimeout(timer)}
}
function fmt(n,d=0){if(n===null||n===undefined||Number.isNaN(Number(n)))return "–";return Number(n).toLocaleString("de-DE",{minimumFractionDigits:d,maximumFractionDigits:d})}
function row(label,value){return `<div class="detail-row"><span>${label}</span><strong>${value}</strong></div>`}
function weatherInfo(code){const m={0:["☀️","Klar"],1:["🌤️","Überwiegend klar"],2:["⛅","Teilweise bewölkt"],3:["☁️","Bewölkt"],45:["🌫️","Nebel"],48:["🌫️","Reifnebel"],51:["🌦️","Leichter Nieselregen"],53:["🌦️","Nieselregen"],55:["🌧️","Starker Nieselregen"],61:["🌦️","Leichter Regen"],63:["🌧️","Regen"],65:["🌧️","Starker Regen"],71:["🌨️","Leichter Schnee"],73:["🌨️","Schnee"],75:["❄️","Starker Schnee"],80:["🌦️","Schauer"],81:["🌧️","Regenschauer"],82:["⛈️","Starke Schauer"],95:["⛈️","Gewitter"]};return m[code]||["◌","Unbekannt"]}
function quakeColor(m){return m>=6?"#ff1f3c":m>=5?"#ff6c2f":m>=4?"#f5b52e":m>=3?"#c7dc4f":"#4ecb78"}
function quakeAltitude(m){return Math.min(.55,.02+Math.max(0,m||0)*.045)}
function eventLatLng(g){
  if(!g)return null;
  if(g.type==="Point")return [g.coordinates[1],g.coordinates[0]];
  if(g.type==="Polygon"){const ring=g.coordinates?.[0]||[];if(!ring.length)return null;return [ring.reduce((s,c)=>s+c[1],0)/ring.length,ring.reduce((s,c)=>s+c[0],0)/ring.length]}
  if(g.type==="LineString"){const c=g.coordinates||[];if(!c.length)return null;const m=c[Math.floor(c.length/2)];return [m[1],m[0]]}
  return null;
}
const eventWhitePalette=["#ffffff","#f3f0ff","#eef2ff","#f5f5f5","#fdf4ff","#f0fdfa","#fff7ed","#f8fafc","#faf5ff","#f0f9ff"];
function hashStr(s){let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))>>>0;return h}
function categoryOf(e){return e.categories?.[0]?.title||"Sonstiges"}
function eventColor(e){return eventWhitePalette[hashStr(categoryOf(e))%eventWhitePalette.length]}
function isCategoryActive(e){return !state.activeCategories||state.activeCategories.has(categoryOf(e))}
function renderCategoryFilters(){
  const cats=[...new Set(state.events.map(categoryOf))].sort();
  if(!state.activeCategories)state.activeCategories=new Set(cats);
  if(!state.categoriesSeen)state.categoriesSeen=new Set();
  cats.forEach(c=>{if(!state.categoriesSeen.has(c))state.activeCategories.add(c)});
  state.categoriesSeen=new Set(cats);
  const boxes=$$(".category-filters");
  if(!boxes.length)return;
  const html=cats.map(c=>{const col=eventWhitePalette[hashStr(c)%eventWhitePalette.length],active=state.activeCategories.has(c);return `<button type="button" class="category-chip${active?"":" off"}" data-cat="${c}" style="--chip-color:${col}"><i class="dot"></i>${c}</button>`}).join("")||'<span class="muted">Keine Ereignisse geladen.</span>';
  boxes.forEach(box=>box.innerHTML=html);
  $$(".category-chip[data-cat]").forEach(chip=>chip.onclick=()=>{const c=chip.dataset.cat;if(state.activeCategories.has(c))state.activeCategories.delete(c);else state.activeCategories.add(c);renderGlobal()});
}
function aqiLabel(a){return a<=20?"Sehr gut":a<=40?"Gut":a<=60?"Mäßig":a<=80?"Schlecht":a<=100?"Sehr schlecht":"Extrem"}

function initHeroGlobe(){
  heroGlobe=Globe()($("#heroGlobe"))
    .globeImageUrl("https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg")
    .bumpImageUrl("https://unpkg.com/three-globe/example/img/earth-topology.png")
    .backgroundImageUrl("https://unpkg.com/three-globe/example/img/night-sky.png");
  heroGlobe.controls().autoRotate=true;heroGlobe.controls().autoRotateSpeed=.55;
}

async function geocode(name){const d=await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=de&format=json`);if(!d.results?.length)throw new Error("Ort nicht gefunden");return d.results[0]}

async function loadLocation(place){
  const {latitude:lat,longitude:lon}=place;
  const weatherURL=`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m&hourly=temperature_2m,precipitation_probability,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,daylight_duration,sunshine_duration,uv_index_max,precipitation_probability_max,wind_speed_10m_max&forecast_days=7&timezone=auto`;
  const airURL=`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=european_aqi,pm10,pm2_5,nitrogen_dioxide,ozone,sulphur_dioxide,carbon_monoxide,dust&timezone=auto`;
  const [weather,air]=await Promise.all([getJSON(weatherURL),getJSON(airURL)]);
  state.place=place;state.weather=weather;state.air=air;renderLocation();
}
async function loadGlobal(){const [q,e]=await Promise.all([getJSON("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson"),getJSON("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=120")]);state.quakes=q.features||[];state.events=e.events||[];renderGlobal()}
async function loadRadar(){const d=await getJSON("https://api.rainviewer.com/public/weather-maps.json");state.radarHost=d.host||"https://tilecache.rainviewer.com";state.radarFrames=[...(d.radar?.past||[]),...(d.radar?.nowcast||[])];state.radarIndex=Math.max(0,(d.radar?.past||[]).length-1);$("#radarSlider").max=Math.max(0,state.radarFrames.length-1);updateRadarLayer()}

function updateRadarLayer(){
  if(!state.radarFrames.length)return;
  const frame=state.radarFrames[state.radarIndex],opacity=+$("#radarOpacity").value/100,tile=`${state.radarHost}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`;
  if(layers.radar)map.removeLayer(layers.radar);
  layers.radar=L.tileLayer(tile,{opacity,zIndex:250,maxNativeZoom:7,maxZoom:18,attribution:"RainViewer"});
  if($('[data-layer="radar"]').checked)layers.radar.addTo(map);
  $("#radarSlider").value=state.radarIndex;$("#radarFrameLabel").textContent=new Date(frame.time*1000).toLocaleString("de-DE");
}
function playRadar(){state.radarPlaying=!state.radarPlaying;$("#radarPlay").textContent=state.radarPlaying?"⏸ Pause":"▶ Abspielen";clearInterval(state.radarTimer);if(state.radarPlaying)state.radarTimer=setInterval(()=>{state.radarIndex=(state.radarIndex+1)%state.radarFrames.length;updateRadarLayer()},850)}

function renderLocation(){
  const p=state.place,w=state.weather.current,a=state.air.current,[icon,text]=weatherInfo(w.weather_code);
  $("#metricLocation").textContent=p.name;$("#metricCountry").textContent=p.country||"";$("#metricTemp").textContent=fmt(w.temperature_2m,1)+" °C";$("#metricRain").textContent=fmt(w.rain??w.precipitation,1);$("#metricAqi").textContent=a.european_aqi??"–";
  $("#weatherTitle").textContent=`${p.name}, ${p.country||""}`;$("#weatherIcon").textContent=icon;$("#weatherTemp").textContent=fmt(w.temperature_2m,1)+" °C";$("#weatherText").textContent=text;
  const details=[["Gefühlt",fmt(w.apparent_temperature,1)+" °C"],["Luftfeuchte",fmt(w.relative_humidity_2m)+" %"],["Bewölkung",fmt(w.cloud_cover)+" %"],["Regen",fmt(w.rain??w.precipitation,1)+" mm"],["Wind",fmt(w.wind_speed_10m,1)+" km/h"],["Böen",fmt(w.wind_gusts_10m,1)+" km/h"],["Luftdruck",fmt(w.pressure_msl)+" hPa"],["Windrichtung",fmt(w.wind_direction_10m)+"°"]];
  $("#weatherDetails").innerHTML=details.map(x=>row(...x)).join("");$("#weatherModuleDetails").innerHTML=$("#weatherDetails").innerHTML;
  const aqi=a.european_aqi??0;$("#aqValue").textContent=aqi;$("#aqText").textContent=aqiLabel(aqi);$("#aqRing").style.setProperty("--score",Math.min(100,aqi));
  $("#airDetails").innerHTML=[["PM2,5",fmt(a.pm2_5,1)+" µg/m³"],["PM10",fmt(a.pm10,1)+" µg/m³"],["NO₂",fmt(a.nitrogen_dioxide,1)+" µg/m³"],["Ozon",fmt(a.ozone,1)+" µg/m³"],["SO₂",fmt(a.sulphur_dioxide,1)+" µg/m³"]].map(x=>row(...x)).join("");
  const d=state.weather.daily;$("#sunDetails").innerHTML=[["Sonnenaufgang",new Date(d.sunrise[0]).toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"})],["Sonnenuntergang",new Date(d.sunset[0]).toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"})],["Tageslicht",fmt(d.daylight_duration[0]/3600,1)+" h"],["Sonnenschein",fmt(d.sunshine_duration[0]/3600,1)+" h"],["UV-Maximum",fmt(d.uv_index_max[0],1)]].map(x=>row(...x)).join("");
  layers.weather.clearLayers();L.circleMarker([p.latitude,p.longitude],{radius:9,color:"#2bc0d6",fillColor:"#2bc0d6",fillOpacity:.85}).addTo(layers.weather).bindPopup(`<b>${p.name}</b><br>${fmt(w.temperature_2m,1)} °C`);
  map.setView([p.latitude,p.longitude],7);if(globe)globe.pointOfView({lat:p.latitude,lng:p.longitude,altitude:1.7},900);
  renderForecast();drawHourlyChart();renderReports();updateGlobeData();renderFavorites();
}

function renderForecast(){const d=state.weather.daily;$("#forecastGrid").innerHTML=d.time.map((date,i)=>{const [icon,text]=weatherInfo(d.weather_code[i]);return `<article class="forecast-card"><strong>${new Date(date).toLocaleDateString("de-DE",{weekday:"short"})}</strong><div class="icon">${icon}</div><span>${fmt(d.temperature_2m_max[i])}° / ${fmt(d.temperature_2m_min[i])}°</span><small>${text}</small><small>Regen ${fmt(d.precipitation_probability_max[i])}%</small></article>`}).join("")}

function renderGlobal(){
  $("#metricQuakes").textContent=state.quakes.length;$("#metricEvents").textContent=state.events.length;layers.earthquake.clearLayers();layers.natural.clearLayers();
  renderCategoryFilters();
  state.quakes.forEach(q=>{const [lon,lat,depth]=q.geometry.coordinates,p=q.properties,c=quakeColor(p.mag||0);L.circleMarker([lat,lon],{radius:Math.max(4,(p.mag||2)*1.8),color:c,fillColor:c,fillOpacity:.66}).addTo(layers.earthquake)});
  state.events.filter(isCategoryActive).forEach(e=>{const ll=eventLatLng(e.geometry?.at(-1));if(ll)L.circleMarker(ll,{radius:7,weight:1.5,color:"#0c1726",fillColor:eventColor(e),fillOpacity:.9}).addTo(layers.natural)});
  $("#quakeList").innerHTML=state.quakes.slice(0,35).map(q=>{const p=q.properties,d=q.geometry.coordinates[2];return `<article class="event"><span class="badge">M ${fmt(p.mag,1)}</span><h3>${p.place||"Unbekannt"}</h3><p>${new Date(p.time).toLocaleString("de-DE")} · ${fmt(d,1)} km tief</p></article>`}).join("");
  $("#naturalList").innerHTML=state.events.filter(isCategoryActive).slice(0,35).map(e=>`<article class="event"><span class="badge" style="background:${eventColor(e)}22;color:${eventColor(e)}">${e.categories?.map(c=>c.title).join(", ")||"Natur"}</span><h3>${e.title}</h3></article>`).join("");
  renderReports();updateGlobeData();
}
function initGlobe(){
  const el=$("#globe3d");
  globe=Globe()(el).globeImageUrl("https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg").bumpImageUrl("https://unpkg.com/three-globe/example/img/earth-topology.png").backgroundImageUrl("https://unpkg.com/three-globe/example/img/night-sky.png").pointLat("lat").pointLng("lng").pointRadius("size").pointColor("color").pointAltitude("altitude").pointResolution(8).pointLabel("label").width(el.clientWidth).height(el.clientHeight);
  globe.controls().autoRotate=$("#autoRotate").checked;globe.controls().autoRotateSpeed=.35;updateGlobeData();
}
function updateGlobeData(){
  if(!globe)return;
  const pts=[];
  if($('[data-layer="earthquake"]')?.checked){
    state.quakes.slice(0,150).forEach(q=>{const p=q.properties,mag=p.mag||0;pts.push({lat:q.geometry.coordinates[1],lng:q.geometry.coordinates[0],size:.16,altitude:quakeAltitude(mag),color:quakeColor(mag),label:`${p.place||"Erdbeben"} · M ${fmt(mag,1)}`})});
  }
  if($('[data-layer="natural"]')?.checked){
    state.events.filter(isCategoryActive).slice(0,100).forEach(e=>{const ll=eventLatLng(e.geometry?.at(-1));if(ll)pts.push({lat:ll[0],lng:ll[1],size:.28,altitude:.015,color:eventColor(e),label:e.title})});
  }
  if($('[data-layer="weather"]')?.checked&&state.place){
    pts.push({lat:state.place.latitude,lng:state.place.longitude,size:.34,altitude:.02,color:"#2bc0d6",label:state.place.name});
  }
  globe.pointsData(pts);
}

function switchMapMode(mode){
  if(mode!=="2d"&&mode!=="3d")mode="2d";
  state.mapMode=mode;
  $$(".map-view").forEach(v=>v.classList.remove("active"));
  $$("[data-map-mode]").forEach(b=>b.classList.toggle("active",b.dataset.mapMode===mode));
  const radarCb=$("[data-layer=\"radar\"]"),radarLabel=$("#radarLayerLabel");
  if(mode==="2d"){
    $("#map2d").classList.add("active");$("#radarControls").style.display="grid";
    if(radarCb)radarCb.disabled=false;if(radarLabel)radarLabel.classList.remove("layer-disabled");
    $("#mapHeading").textContent="2D-Live-Karte · NOVA Earth V2 by Carlo G.";
    setTimeout(()=>map.invalidateSize(),80);
  }else{
    $("#globe3d").classList.add("active");$("#radarControls").style.display="none";
    if(radarCb)radarCb.disabled=true;if(radarLabel)radarLabel.classList.add("layer-disabled");
    if(!globe)initGlobe();
    $("#mapHeading").textContent="3D-HQ-Globus · NOVA Earth V2 by Carlo G.";
    setTimeout(()=>globe.width($("#globe3d").clientWidth).height($("#globe3d").clientHeight),80);
  }
}
function drawHourlyChart(){
  const c=$("#hourlyChart"),ctx=c.getContext("2d"),w=c.width,h=c.height;
  ctx.clearRect(0,0,w,h);ctx.fillStyle="#081321";ctx.fillRect(0,0,w,h);
  const hr=state.weather.hourly,now=Date.now();
  const rows=hr.time.map((t,i)=>({t:new Date(t),temp:hr.temperature_2m[i],rain:hr.precipitation_probability[i],wind:hr.wind_speed_10m[i]})).filter(x=>x.t.getTime()>=now-3600000).slice(0,24);
  if(!rows.length)return;
  const pad={l:54,r:54,t:18,b:34},gw=w-pad.l-pad.r,gh=h-pad.t-pad.b;
  const maxT=Math.max(...rows.map(x=>x.temp))+2,minT=Math.min(...rows.map(x=>x.temp))-2;
  const maxWind=Math.max(40,...rows.map(x=>x.wind));
  const x=i=>pad.l+gw*i/(rows.length-1);

  ctx.strokeStyle="#1d3047";ctx.font="11px Inter,Arial,sans-serif";ctx.textBaseline="middle";
  for(let i=0;i<=4;i++){
    const y=pad.t+gh*i/4;
    ctx.beginPath();ctx.moveTo(pad.l,y);ctx.lineTo(w-pad.r,y);ctx.stroke();
    ctx.fillStyle="#5f7793";
    ctx.textAlign="right";ctx.fillText(fmt(maxT-(maxT-minT)*i/4,0)+"°C",pad.l-8,y);
    ctx.textAlign="left";ctx.fillText(fmt(100-100*i/4,0)+"%",w-pad.r+8,y);
  }
  ctx.textAlign="center";ctx.textBaseline="top";ctx.fillStyle="#5f7793";
  rows.forEach((r,i)=>{if(i%3===0||i===rows.length-1)ctx.fillText(r.t.toLocaleTimeString("de-DE",{hour:"2-digit"})+" Uhr",x(i),h-pad.b+8)});

  function draw(vals,min,max,color){
    ctx.beginPath();
    vals.forEach((v,i)=>{const y=pad.t+gh-(v-min)/(max-min||1)*gh;i?ctx.lineTo(x(i),y):ctx.moveTo(x(i),y)});
    ctx.strokeStyle=color;ctx.lineWidth=3;ctx.lineJoin="round";ctx.stroke();
    ctx.fillStyle=color;
    vals.forEach((v,i)=>{const y=pad.t+gh-(v-min)/(max-min||1)*gh;ctx.beginPath();ctx.arc(x(i),y,2.6,0,Math.PI*2);ctx.fill()});
  }
  draw(rows.map(r=>r.temp),minT,maxT,"#3a8cff");
  draw(rows.map(r=>r.rain),0,100,"#2bc0d6");
  draw(rows.map(r=>r.wind),0,maxWind,"#9565e6");

  $("#hourlyValues").innerHTML=rows.filter((r,i)=>i%2===0).map(r=>`<div class="hour-cell"><span>${r.t.toLocaleTimeString("de-DE",{hour:"2-digit"})} Uhr</span><strong>${fmt(r.temp,0)}°C</strong><em>${fmt(r.rain,0)}% Regen · ${fmt(r.wind,0)} km/h</em></div>`).join("");
}

function windLabel(kmh){return kmh<20?"schwacher bis mäßiger Wind":kmh<40?"mäßiger bis frischer Wind":kmh<60?"starker bis stürmischer Wind":"Sturm"}
function dominantPollutant(a){
  const thresholds={pm2_5:15,pm10:45,nitrogen_dioxide:25,ozone:100,sulphur_dioxide:40};
  const labels={pm2_5:"Feinstaub (PM2,5)",pm10:"Feinstaub (PM10)",nitrogen_dioxide:"Stickstoffdioxid",ozone:"Ozon",sulphur_dioxide:"Schwefeldioxid"};
  let best=null,bestRatio=-1;
  for(const k in thresholds){const v=a[k];if(v==null)continue;const r=v/thresholds[k];if(r>bestRatio){bestRatio=r;best=k}}
  return best?{label:labels[best],ratio:bestRatio}:null;
}
function topEventCategories(events,n=3){
  const counts={};
  events.forEach(e=>(e.categories||[]).forEach(c=>{counts[c.title]=(counts[c.title]||0)+1}));
  return Object.entries(counts).sort((a,b)=>b[1]-a[1]).slice(0,n);
}

function renderReports(){
  if(!state.place||!state.weather||!state.air)return;
  const w=state.weather.current,a=state.air.current,d=state.weather.daily,p=state.place;
  const [icon,text]=weatherInfo(w.weather_code);
  const aqi=a.european_aqi??0;
  const severe=state.quakes.filter(q=>(q.properties.mag||0)>=6).length;
  const moderate=state.quakes.filter(q=>(q.properties.mag||0)>=4.5&&(q.properties.mag||0)<6).length;
  const strongest=state.quakes.reduce((m,q)=>(!m||(q.properties.mag||0)>(m.properties.mag||0))?q:m,null);
  const pollutant=dominantPollutant(a);
  const topCats=topEventCategories(state.events);

  const sections=[];

  sections.push(`<strong>${p.name}${p.country?", "+p.country:""}: aktuelles Lagebild</strong><br>${icon} ${text}, ${fmt(w.temperature_2m,1)} °C (gefühlt ${fmt(w.apparent_temperature,1)} °C). Luftfeuchte ${fmt(w.relative_humidity_2m)} %, Bewölkung ${fmt(w.cloud_cover)} %. ${windLabel(w.wind_speed_10m)} aus ${fmt(w.wind_direction_10m)}° mit ${fmt(w.wind_speed_10m,1)} km/h, Böen bis ${fmt(w.wind_gusts_10m,1)} km/h. Niederschlag aktuell ${fmt(w.rain??w.precipitation,1)} mm bei Luftdruck ${fmt(w.pressure_msl)} hPa.`);

  if(d?.time?.length>1){
    const todayMax=d.temperature_2m_max[0],todayMin=d.temperature_2m_min[0],tomorrowMax=d.temperature_2m_max[1],tomorrowMin=d.temperature_2m_min[1];
    const trend=tomorrowMax>todayMax+1?"ein Anstieg":tomorrowMax<todayMax-1?"ein Rückgang":"eine ähnliche Lage wie heute";
    sections.push(`<strong>Kurzfristige Entwicklung</strong><br>Heute liegt die Spanne bei ${fmt(todayMin,0)}° bis ${fmt(todayMax,0)}°C, morgen zeichnet sich ${trend} auf ${fmt(tomorrowMin,0)}° bis ${fmt(tomorrowMax,0)}°C ab. Die Regenwahrscheinlichkeit für morgen liegt bei ${fmt(d.precipitation_probability_max[1])} %, der UV-Index heute erreicht ${fmt(d.uv_index_max[0],1)}. Sonnenaufgang ${new Date(d.sunrise[0]).toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"})} Uhr, Sonnenuntergang ${new Date(d.sunset[0]).toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"})} Uhr, ${fmt(d.daylight_duration[0]/3600,1)} Stunden Tageslicht.`);
  }

  sections.push(`<strong>Luftqualität</strong><br>Der europäische Luftqualitätsindex liegt bei ${aqi} (${aqiLabel(aqi)}). PM2,5: ${fmt(a.pm2_5,1)} µg/m³, PM10: ${fmt(a.pm10,1)} µg/m³, NO₂: ${fmt(a.nitrogen_dioxide,1)} µg/m³, Ozon: ${fmt(a.ozone,1)} µg/m³, SO₂: ${fmt(a.sulphur_dioxide,1)} µg/m³.${pollutant&&pollutant.ratio>1?` Hauptbelastung derzeit durch ${pollutant.label}, mit einem Wert über dem üblichen Referenzniveau.`:" Alle gemessenen Werte liegen im unauffälligen Bereich."}`);

  sections.push(`<strong>Globale Lage: Erdbeben & Naturereignisse</strong><br>In den letzten 24 Stunden wurden weltweit ${state.quakes.length} Erdbeben ab Magnitude 2,5 erfasst, davon ${moderate} im Bereich M 4,5–5,9 und ${severe} ab M 6,0.${strongest?` Das stärkste registrierte Beben erreichte M ${fmt(strongest.properties.mag,1)} bei ${strongest.properties.place||"unbekanntem Ort"}.`:""} NASA EONET listet aktuell ${state.events.length} offene Naturereignisse weltweit${topCats.length?`, angeführt von den Kategorien ${topCats.map(([t,c])=>`${t} (${c})`).join(", ")}.`:"."}`);

  const tips=[];
  if((state.weather.daily?.precipitation_probability_max?.[0]??0)>=50)tips.push("Regenschirm einplanen");
  if((d?.uv_index_max?.[0]??0)>=6)tips.push("Sonnenschutz empfohlen");
  if(aqi>=60)tips.push("bei Empfindlichkeit körperliche Anstrengung im Freien reduzieren");
  if(w.wind_gusts_10m>=50)tips.push("mit stärkeren Windböen rechnen");
  sections.push(`<strong>NOVA-Einschätzung</strong><br>${tips.length?tips.map(t=>t[0].toUpperCase()+t.slice(1)).join(". ")+"." :"Keine besonderen Auffälligkeiten – die Lage vor Ort ist derzeit unkritisch."}`);

  const report=sections.join("<br><br>");
  $("#analysisText").innerHTML=report;$("#aiFullReport").innerHTML=report;
  $("#globalStats").innerHTML=[["Erdbeben 24 h",state.quakes.length],["Ab M 6",severe],["Naturereignisse",state.events.length]].map(x=>row(...x)).join("");
  $("#localStats").innerHTML=[["Ort",state.place.name],["Temperatur",fmt(w.temperature_2m,1)+" °C"],["Regen",fmt(w.rain??w.precipitation,1)+" mm"],["AQI",a.european_aqi??"–"],["Wind",fmt(w.wind_speed_10m,1)+" km/h"]].map(x=>row(...x)).join("");
}
function renderFavorites(){$("#favoritesList").innerHTML=state.favorites.map(f=>`<button class="favorite-chip" data-favorite="${f}"><i>★</i>${f}</button>`).join("");$$("[data-favorite]").forEach(b=>b.onclick=()=>searchPlace(b.dataset.favorite))}
function saveFavorites(){localStorage.setItem("novaFavorites",JSON.stringify(state.favorites));renderFavorites()}

function setStatus(text,type="ok"){
  const el=$("#systemStatus");
  el.textContent=text;
  el.classList.remove("status-ok","status-loading","status-error");
  el.classList.add(`status-${type}`);
}
async function searchPlace(name){
  setStatus("● Live-Abfrage läuft","loading");document.body.classList.add("is-loading");
  try{const p=await geocode(name);await loadLocation(p);$("#mainSearch").value=p.name;setStatus("● Live-Daten verbunden","ok")}
  catch(e){setStatus("● Wetterdaten nicht verfügbar","error");console.error(e);alert(e.message)}
  finally{document.body.classList.remove("is-loading")}
}

function switchModule(name,scroll=true){
  const target=$("#module-"+name);
  if(!target)return;
  $$(".module").forEach(m=>m.classList.remove("active"));
  target.classList.add("active");
  $$(".nav").forEach(n=>n.classList.toggle("active",n.dataset.module===name));
  $("#sidebar").classList.remove("open");
  requestAnimationFrame(()=>{
    if(name==="earth")map.invalidateSize();
    if(scroll)target.scrollIntoView({behavior:"smooth",block:"start"});
  });
}


function activateServiceButtons(activeButton){
  $$(".live-service[data-live-url]").forEach(button=>button.classList.toggle("active",button===activeButton));
  $$("[data-nova-view]").forEach(button=>button.classList.toggle("active",button===activeButton));
}
function openLiveService(title,url,button){
  activateServiceButtons(button);
  $("#externalNoticeTitle").textContent=title;
  $("#openLiveExternal").href=url;
  $("#externalNotice").classList.remove("hidden");
  switchModule("earth");
  switchMapMode(state.mapMode==="3d"?"3d":"2d");
  setTimeout(()=>{map.invalidateSize();document.querySelector(".map-panel")?.scrollIntoView({behavior:"smooth",block:"center"})},100);
}
function closeLiveService(){
  $("#externalNotice").classList.add("hidden");
  activateServiceButtons(null);
  setTimeout(()=>map.invalidateSize(),80);
}
function showNovaEarth(mode="2d",button=null){
  closeLiveService();
  if(button)button.classList.add("active");
  switchModule("earth");switchMapMode(mode);
  setTimeout(()=>document.querySelector(".map-panel")?.scrollIntoView({behavior:"smooth",block:"start"}),80);
}
function bindLiveServiceControls(){
  document.addEventListener("click",event=>{
    const service=event.target.closest(".live-service[data-live-url]");
    if(service){event.preventDefault();openLiveService(service.dataset.liveTitle||service.querySelector("strong")?.textContent||"Live-Dienst",service.dataset.liveUrl,service);return}
    const nova=event.target.closest("[data-nova-view]");
    if(nova){event.preventDefault();showNovaEarth(nova.dataset.novaView||"2d",nova)}
  });
  $("#closeExternalNotice")?.addEventListener("click",closeLiveService);
  $("#showHqGlobe")?.addEventListener("click",()=>showNovaEarth("3d"));
}
function bind(){
  bindLiveServiceControls();
  $("#enterButton").onclick=()=>{$("#hero").classList.add("hidden");$("#app").classList.remove("hidden");setTimeout(()=>map.invalidateSize(),50)};
  $("#menuBtn").onclick=()=>$("#sidebar").classList.toggle("open");
  $$(".nav").forEach(n=>n.onclick=()=>switchModule(n.dataset.module));
  $("#mainSearchBtn").onclick=()=>{const v=$("#mainSearch").value.trim();if(v)searchPlace(v)};
  $$(".service-home").forEach(b=>b.onclick=()=>showExternalNotice(b.dataset.liveTitle,b.dataset.liveUrl));

  $("#mainSearch").onkeydown=e=>{if(e.key==="Enter")$("#mainSearchBtn").click()};
  $$(".quick button").forEach(b=>b.onclick=()=>searchPlace(b.textContent));
  $$("[data-map-mode]").forEach(b=>b.onclick=()=>switchMapMode(b.dataset.mapMode));
  $$("[data-layer]").forEach(cb=>cb.onchange=()=>{const n=cb.dataset.layer,l=layers[n];if(n==="radar"){if(l)(cb.checked?l.addTo(map):map.removeLayer(l))}else if(l)(cb.checked?l.addTo(map):map.removeLayer(l));updateGlobeData()});
  $("#radarPrev").onclick=()=>{state.radarIndex=Math.max(0,state.radarIndex-1);updateRadarLayer()};$("#radarNext").onclick=()=>{state.radarIndex=Math.min(state.radarFrames.length-1,state.radarIndex+1);updateRadarLayer()};$("#radarPlay").onclick=playRadar;$("#radarSlider").oninput=e=>{state.radarIndex=+e.target.value;updateRadarLayer()};$("#radarOpacity").oninput=updateRadarLayer;
  $("#autoRotate").onchange=e=>{if(globe)globe.controls().autoRotate=e.target.checked};
  $("#fullscreenBtn").onclick=async()=>{
    const panel=document.querySelector(".map-panel");
    try{
      if(!document.fullscreenElement)await panel.requestFullscreen?.();else await document.exitFullscreen?.();
    }catch(e){console.warn("Vollbild nicht verfügbar",e)}
  };
  document.addEventListener("fullscreenchange",()=>setTimeout(()=>{map.invalidateSize();if(globe){const el=$("#globe3d");globe.width(el.clientWidth).height(el.clientHeight)}},120));
  $("#addFavoriteBtn").onclick=()=>{if(!state.place)return;const n=state.place.name;if(!state.favorites.includes(n)){state.favorites.push(n);saveFavorites()}};
  $("#clearFavoritesBtn").onclick=()=>{state.favorites=[];saveFavorites()};
  $("#copyReportBtn").onclick=()=>navigator.clipboard.writeText($("#aiFullReport").innerText).then(()=>alert("Bericht kopiert."));
  $("#refreshBtn").onclick=async()=>{await Promise.all([loadGlobal(),loadRadar(),state.place?loadLocation(state.place):Promise.resolve()])};
  $("#locateBtn").onclick=()=>{
    if(!navigator.geolocation){alert("Dieser Browser unterstützt keine Standortbestimmung.");return}
    if(!window.isSecureContext&&location.hostname!=="localhost"){
      alert("Der Live-Standort funktioniert nur über HTTPS oder localhost.");return;
    }
    const btn=$("#locateBtn");
    const oldText=btn.textContent;
    btn.disabled=true;btn.textContent="Standort wird gesucht …";
    setStatus("● Standort wird ermittelt","loading");
    navigator.geolocation.getCurrentPosition(async p=>{
      try{
        await loadLocation({name:"Live-Standort",country:"",latitude:p.coords.latitude,longitude:p.coords.longitude});
        $("#mainSearch").value="Live-Standort";
        switchModule("earth");
        setStatus("● Live-Standort aktiv","ok");
      }catch(e){console.error(e);setStatus("● Standortdaten nicht verfügbar","error");alert("Der Standort wurde erkannt, aber die Wetterdaten konnten nicht geladen werden.")}
      finally{btn.disabled=false;btn.textContent=oldText}
    },err=>{
      const messages={1:"Standortfreigabe wurde abgelehnt.",2:"Der Standort konnte nicht ermittelt werden.",3:"Die Standortabfrage hat zu lange gedauert."};
      setStatus("● Standort nicht verfügbar","error");
      alert(messages[err.code]||"Standortfreigabe nicht möglich.");
      btn.disabled=false;btn.textContent=oldText;
    },{enableHighAccuracy:true,timeout:12000,maximumAge:60000});
  };
  window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredPrompt=e;$("#installButton").classList.remove("hidden")});
  $("#installButton").onclick=async()=>{if(deferredPrompt){deferredPrompt.prompt();await deferredPrompt.userChoice;deferredPrompt=null;$("#installButton").classList.add("hidden")}};
}
document.addEventListener("DOMContentLoaded",async()=>{
  try{initHeroGlobe()}catch(e){console.warn("Hero-Globus konnte nicht geladen werden",e)}
  bind();renderFavorites();
  const results=await Promise.allSettled([searchPlace("München"),loadGlobal(),loadRadar()]);
  const failed=results.filter(r=>r.status==="rejected").length;
  if(failed===0)setStatus("● Live-Daten verbunden","ok");
  else if(failed<results.length)setStatus("● Teilweise verbunden","loading");
  else setStatus("● Datenquellen nicht erreichbar","error");
  if("serviceWorker"in navigator&&location.protocol.startsWith("http"))navigator.serviceWorker.register("service-worker.js").catch(e=>console.warn("Service Worker",e));
});
window.addEventListener("resize",()=>{map.invalidateSize();if(globe){const el=$("#globe3d");globe.width(el.clientWidth).height(el.clientHeight)}});

/* ========================= NOVA EARTH LIVE V7 LAYERS ========================= */
const V7_LAYER_INFO={
  satellite:["Satellit / VIIRS","NASA GIBS · nahezu live"],modis:["MODIS Terra","NASA GIBS · täglich"],
  clouds:["Live-Wolken","NASA GIBS · NRT"],lightning:["Blitzaktivität","Open-Meteo Modellpunkte"],
  wind:["Windanimation","Open-Meteo · aktuell"],flood:["Pegel / Hochwasser","NASA EONET Ereignisse"],
  fire:["Waldbrände","NASA EONET / FIRMS optional"],volcano:["Vulkane","NASA EONET"],
  aurora:["Polarlichter","NOAA OVATION"],solar:["Sonnenaktivität","NOAA Kp-Index"]
};
state.overlays=new Set(JSON.parse(localStorage.getItem("novaV7Overlays")||"[]"));
state.windPoints=[];state.lightningPoints=[];state.auroraPoints=[];state.kp=null;state.firms=[];
Object.assign(layers,{satellite:null,modis:null,clouds:null,wind:L.layerGroup(),lightning:L.layerGroup(),flood:L.layerGroup(),fire:L.layerGroup(),volcano:L.layerGroup(),aurora:L.layerGroup(),firms:L.layerGroup()});

function isoDay(offset=0){const d=new Date(Date.now()+offset*86400000);return d.toISOString().slice(0,10)}
function gibsTile(layer,date=isoDay(-1),format="jpg"){
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.${format}`;
}
function globeGibsImage(layer,date=isoDay(-1)){
  return `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=${layer}&STYLES=&FORMAT=image/jpeg&TRANSPARENT=false&HEIGHT=1024&WIDTH=2048&CRS=EPSG:4326&BBOX=-90,-180,90,180&TIME=${date}`;
}
function eventMatches(e,term){return (e.categories||[]).some(c=>(c.title||"").toLowerCase().includes(term))}
function selected(name){return state.overlays.has(name)}
function setLayerStatus(name,status){state.layerStatus=state.layerStatus||{};state.layerStatus[name]=status;renderLayerStatus()}
function renderLayerStatus(){
  const grid=$("#layerStatusGrid");if(!grid)return;
  grid.innerHTML=Object.entries(V7_LAYER_INFO).map(([k,[name,source]])=>{
    const active=selected(k),status=state.layerStatus?.[k]||(active?"wird geladen":"aus");
    const warning=/Schlüssel|nicht verfügbar|Fehler/.test(status);
    return `<div class="layer-status${active?" active":""}${warning?" warning":""}"><strong>${name}</strong><span>${status} · ${source}</span></div>`;
  }).join("");
}
function saveOverlayState(){localStorage.setItem("novaV7Overlays",JSON.stringify([...state.overlays]));renderLayerStatus()}
function addOrRemoveLeaflet(name,group){if(selected(name)){if(!map.hasLayer(group))group.addTo(map)}else if(map.hasLayer(group))map.removeLayer(group)}

function rebuildEventLayers(){
  ["flood","fire","volcano"].forEach(n=>layers[n].clearLayers());
  state.events.forEach(e=>{
    const ll=eventLatLng(e.geometry?.at(-1));if(!ll)return;
    let type=null,color="#fff",icon="●";
    if(eventMatches(e,"flood")){type="flood";color="#38bdf8";icon="🌊"}
    else if(eventMatches(e,"wildfire")){type="fire";color="#ff6b35";icon="🔥"}
    else if(eventMatches(e,"volcano")){type="volcano";color="#ef4444";icon="🌋"}
    if(!type)return;
    L.circleMarker(ll,{radius:8,color,fillColor:color,fillOpacity:.78,weight:2}).bindPopup(`<b>${icon} ${e.title}</b><br>${categoryOf(e)}`).addTo(layers[type]);
  });
  ["flood","fire","volcano"].forEach(n=>{addOrRemoveLeaflet(n,layers[n]);setLayerStatus(n,selected(n)?`${layers[n].getLayers().length} Ereignisse`:"aus")});
}

async function loadAtmosphereGrid(){
  if(!selected("wind")&&!selected("lightning"))return;
  const pts=[];for(let lat=-60;lat<=60;lat+=20)for(let lon=-160;lon<=160;lon+=40)pts.push([lat,lon]);
  const lat=pts.map(p=>p[0]).join(","),lon=pts.map(p=>p[1]).join(",");
  try{
    const d=await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=wind_speed_10m,wind_direction_10m,weather_code&timezone=GMT`,25000);
    const rows=Array.isArray(d)?d:[d];
    state.windPoints=rows.map((r,i)=>({lat:pts[i][0],lng:pts[i][1],speed:r.current?.wind_speed_10m||0,dir:r.current?.wind_direction_10m||0}));
    state.lightningPoints=rows.map((r,i)=>({lat:pts[i][0],lng:pts[i][1],code:r.current?.weather_code||0})).filter(x=>x.code>=95);
    renderAtmosphere2D();updateV7Globe();
    setLayerStatus("wind",selected("wind")?`${state.windPoints.length} Modellpunkte`:"aus");
    setLayerStatus("lightning",selected("lightning")?`${state.lightningPoints.length} Gewitterzellen`:"aus");
  }catch(e){setLayerStatus("wind","Fehler");setLayerStatus("lightning","Fehler")}
}
function renderAtmosphere2D(){
  layers.wind.clearLayers();layers.lightning.clearLayers();
  state.windPoints.forEach(p=>{
    const arrow=L.divIcon({className:"wind-arrow",html:`<span style="display:block;transform:rotate(${p.dir}deg);opacity:${Math.min(1,.35+p.speed/70)}">↑</span>`,iconSize:[20,20],iconAnchor:[10,10]});
    L.marker([p.lat,p.lng],{icon:arrow,interactive:false}).addTo(layers.wind);
  });
  state.lightningPoints.forEach(p=>L.circleMarker([p.lat,p.lng],{radius:10,color:"#ffe45e",fillColor:"#ffe45e",fillOpacity:.7,weight:2}).bindTooltip("⚡ Gewitteraktivität").addTo(layers.lightning));
  addOrRemoveLeaflet("wind",layers.wind);addOrRemoveLeaflet("lightning",layers.lightning);
}

async function loadSpaceWeather(){
  const jobs=[];
  if(selected("aurora"))jobs.push(getJSON("https://services.swpc.noaa.gov/json/ovation_aurora_latest.json",25000).then(d=>{
    const coords=d.coordinates||[];state.auroraPoints=coords.filter(x=>x[2]>=15).map(x=>({lng:x[0]>180?x[0]-360:x[0],lat:x[1],prob:x[2]}));renderAurora2D();setLayerStatus("aurora",`${state.auroraPoints.length} Aktivitätsfelder`);
  }).catch(()=>setLayerStatus("aurora","Fehler")));
  if(selected("solar"))jobs.push(getJSON("https://services.swpc.noaa.gov/json/planetary_k_index_1m.json",20000).then(d=>{
    const last=d.at(-1)||{};state.kp=Number(last.kp_index??last.Kp??0);setLayerStatus("solar",`Kp ${fmt(state.kp,1)}`);renderSolarBadge();
  }).catch(()=>setLayerStatus("solar","Fehler")));
  await Promise.all(jobs);updateV7Globe();
}
function renderAurora2D(){
  layers.aurora.clearLayers();state.auroraPoints.filter((_,i)=>i%3===0).forEach(p=>L.circleMarker([p.lat,p.lng],{radius:Math.max(2,p.prob/8),stroke:false,fillColor:p.lat>=0?"#67ff9a":"#60a5fa",fillOpacity:Math.min(.65,p.prob/100)}).addTo(layers.aurora));addOrRemoveLeaflet("aurora",layers.aurora);
}
function renderSolarBadge(){
  const badge=$("#layerModeBadge");if(badge&&selected("solar"))badge.textContent=`${state.mapMode.toUpperCase()} · Solar Kp ${fmt(state.kp,1)}`;
}

async function loadFirms(){
  if(!selected("fire"))return;
  const key=localStorage.getItem("novaFirmsKey")||"";if(!key){setLayerStatus("fire",`${layers.fire.getLayers().length} EONET · FIRMS-Schlüssel optional`);return}
  try{
    const txt=await fetch(`https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(key)}/VIIRS_SNPP_NRT/world/1`).then(r=>{if(!r.ok)throw Error(r.status);return r.text()});
    const lines=txt.trim().split(/\r?\n/),heads=lines.shift().split(",");
    const li=heads.indexOf("latitude"),lo=heads.indexOf("longitude"),bi=heads.indexOf("bright_ti4");
    state.firms=lines.slice(0,5000).map(x=>x.split(",")).map(a=>({lat:+a[li],lng:+a[lo],bright:+a[bi]})).filter(x=>Number.isFinite(x.lat)&&Number.isFinite(x.lng));
    layers.firms.clearLayers();state.firms.forEach(p=>L.circleMarker([p.lat,p.lng],{radius:2.5,stroke:false,fillColor:"#ff3b19",fillOpacity:.8}).addTo(layers.firms));addOrRemoveLeaflet("fire",layers.firms);setLayerStatus("fire",`${state.firms.length} FIRMS-Hotspots`);updateV7Globe();
  }catch(e){setLayerStatus("fire","FIRMS-Schlüssel ungültig / Limit")}
}

function applyImagery(){
  const date=isoDay(-1);
  const defs={
    satellite:["VIIRS_SNPP_CorrectedReflectance_TrueColor",date,"jpg",350],
    modis:["MODIS_Terra_CorrectedReflectance_TrueColor",date,"jpg",340],
    clouds:["MODIS_Terra_Cloud_Top_Temp_Day",date,"png",360]
  };
  for(const [name,[id,day,fmtx,z]] of Object.entries(defs)){
    if(layers[name])map.removeLayer(layers[name]);
    layers[name]=L.tileLayer(gibsTile(id,day,fmtx),{opacity:name==="clouds"?.58:.9,zIndex:z,maxNativeZoom:9,maxZoom:18,attribution:"NASA GIBS",errorTileUrl:""});
    if(selected(name)&&state.mapMode==="2d")layers[name].addTo(map);
    setLayerStatus(name,selected(name)?`NASA ${day}`:"aus");
  }
  $("#map2d")?.classList.toggle("satellite-active",selected("satellite")||selected("modis"));
  updateV7Globe();
}
function updateV7Globe(){
  if(!globe)return;
  let texture="https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg";
  if(selected("satellite"))texture=globeGibsImage("VIIRS_SNPP_CorrectedReflectance_TrueColor");
  else if(selected("modis"))texture=globeGibsImage("MODIS_Terra_CorrectedReflectance_TrueColor");
  globe.globeImageUrl(texture);
  const extra=[];
  if(selected("wind"))state.windPoints.forEach(p=>extra.push({lat:p.lat,lng:p.lng,size:.08+p.speed/300,altitude:.025,color:"#7dd3fc",label:`Wind ${fmt(p.speed)} km/h · ${fmt(p.dir)}°`}));
  if(selected("lightning"))state.lightningPoints.forEach(p=>extra.push({lat:p.lat,lng:p.lng,size:.2,altitude:.08,color:"#ffe45e",label:"Gewitteraktivität"}));
  if(selected("aurora"))state.auroraPoints.filter((_,i)=>i%8===0).forEach(p=>extra.push({lat:p.lat,lng:p.lng,size:.06+p.prob/600,altitude:.015,color:p.lat>=0?"#67ff9a":"#60a5fa",label:`Aurora ${p.prob}%`}));
  if(selected("fire"))state.firms.slice(0,1800).forEach(p=>extra.push({lat:p.lat,lng:p.lng,size:.07,altitude:.02,color:"#ff3b19",label:"FIRMS Hotspot"}));
  ["flood","fire","volcano"].forEach(type=>{if(!selected(type))return;state.events.filter(e=>type==="flood"?eventMatches(e,"flood"):type==="fire"?eventMatches(e,"wildfire"):eventMatches(e,"volcano")).forEach(e=>{const ll=eventLatLng(e.geometry?.at(-1));if(ll)extra.push({lat:ll[0],lng:ll[1],size:.22,altitude:.035,color:type==="flood"?"#38bdf8":type==="fire"?"#ff6b35":"#ef4444",label:e.title})})});
  const base=[];
  if($('[data-layer="earthquake"]')?.checked)state.quakes.slice(0,150).forEach(q=>base.push({lat:q.geometry.coordinates[1],lng:q.geometry.coordinates[0],size:.16,altitude:quakeAltitude(q.properties.mag||0),color:quakeColor(q.properties.mag||0),label:q.properties.place||"Erdbeben"}));
  if($('[data-layer="natural"]')?.checked)state.events.filter(isCategoryActive).slice(0,100).forEach(e=>{const ll=eventLatLng(e.geometry?.at(-1));if(ll)base.push({lat:ll[0],lng:ll[1],size:.28,altitude:.015,color:eventColor(e),label:e.title})});
  if($('[data-layer="weather"]')?.checked&&state.place)base.push({lat:state.place.latitude,lng:state.place.longitude,size:.34,altitude:.02,color:"#2bc0d6",label:state.place.name});
  globe.pointsData(base.concat(extra));
}

async function refreshV7Layers(){rebuildEventLayers();applyImagery();renderAtmosphere2D();renderAurora2D();await Promise.all([loadAtmosphereGrid(),loadSpaceWeather(),loadFirms()]);updateV7Globe();renderLayerStatus()}
function toggleOverlay(name,on){
  if(on)state.overlays.add(name);else state.overlays.delete(name);saveOverlayState();
  if(["satellite","modis"].includes(name)&&on){const other=name==="satellite"?"modis":"satellite";state.overlays.delete(other);const box=$(`[data-overlay="${other}"]`);if(box)box.checked=false;saveOverlayState()}
  refreshV7Layers();
}

const originalRenderGlobal=renderGlobal;renderGlobal=function(){originalRenderGlobal();rebuildEventLayers();updateV7Globe()};
const originalSwitchMapMode=switchMapMode;switchMapMode=function(mode){originalSwitchMapMode(mode);$("#layerModeBadge").textContent=`${mode.toUpperCase()} aktiv`;applyImagery();updateV7Globe();renderSolarBadge()};

function initV7(){
  $$('[data-overlay]').forEach(cb=>{cb.checked=selected(cb.dataset.overlay);cb.onchange=()=>toggleOverlay(cb.dataset.overlay,cb.checked)});
  const key=$("#firmsKey");if(key)key.value=localStorage.getItem("novaFirmsKey")||"";
  $("#saveApiKeysBtn")?.addEventListener("click",()=>{localStorage.setItem("novaFirmsKey",key.value.trim());alert("API-Schlüssel lokal gespeichert.");loadFirms()});
  $("#refreshBtn")?.addEventListener("click",refreshV7Layers);
  renderLayerStatus();setTimeout(refreshV7Layers,1200);
}
document.addEventListener("DOMContentLoaded",initV7);
