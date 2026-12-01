// Dumar Castilho - https://github.com/dumarcastilho
import { GIBS_SOURCES, GOES_REFRESH_MINUTES, gibsTileUrl, latestGibsFrame } from './gibs.js';

const $=id=>document.getElementById(id);
const API='https://data.inpe.br/bdc/stac/v1/';
const ESRI='https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer';
let metadataSeq=0,metadataTimer,metadataAbort;
let waybackReleases=[],activeWayback=null;
const WAYBACK_CONFIG='https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json';
const OAM_SOURCE={collection:'oam',name:'OpenAerialMap',short:'OpenAerialMap',resolution:null,zoom:22,assetKeys:['visual'],attribution:'OpenAerialMap / contribuidores · CC BY 4.0'};
function formatResolution(value){return typeof value==='number'&&value>0?(value<1?new Intl.NumberFormat('pt-BR',{maximumFractionDigits:1}).format(value*100)+' cm':new Intl.NumberFormat('pt-BR',{maximumFractionDigits:1}).format(value)+' m'):'Não informada';}
const SOURCES={
cbers:{collection:'CB4A-WPM-PCA-FUSED-1',name:'CBERS-4A / WPM',short:'CBERS-4A',resolution:2,detail:'2 m · RGB fusionado',hint:'RGB fusionado: detalhes de 2 m e cores de 8 m.',zoom:17,assetKeys:['tci','rgb'],attribution:'CBERS-4A: INPE / Brazil Data Cube · CC BY 4.0'},
sentinel:{collection:'S2_L2A-1',name:'Sentinel-2 / MSI',short:'Sentinel-2',resolution:10,detail:'10 m · cores naturais',hint:'Cores naturais de 10 m. Revisita nominal de 5 dias; a disponibilidade local depende de nuvens e processamento.',zoom:14,assetKeys:['TCI','tci','visual'],attribution:'Copernicus Sentinel-2 / ESA · distribuído pelo INPE'},
landsat:{collection:'landsat-2',name:'Landsat / Collection 2',short:'Landsat',resolution:30,detail:'30 m · composição RGB',hint:'Composição das bandas vermelho, verde e azul de 30 m, com ajuste de contraste para visualização.',zoom:13,assetKeys:[],attribution:'Landsat: USGS / NASA · distribuído pelo INPE'}
};
function htmlEscape(value){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function sourceOf(item){return item.collection==='oam'?{...OAM_SOURCE,resolution:item._resolution,attribution:'Imagem: '+htmlEscape(item._provider)+' · OpenAerialMap · CC BY 4.0'}:Object.values(SOURCES).find(s=>s.collection===item.collection);}
function sourceKeys(){return $('source').value==='all'?Object.keys(SOURCES):[$('source').value];}
function updateSource(){clearResults();const key=$('source').value;const isMap=['esri','wayback'].includes(key);const weather=GIBS_SOURCES[key];const source=weather||SOURCES[key];$('period').hidden=isMap||!!weather;$('periodLabel').hidden=isMap||!!weather;$('search').innerHTML=weather?'Ver imagem recente <span>↗</span>':isMap?'Explorar imagem <span>↗</span>':'Buscar imagens <span>↗</span>';
const extra={esri:['Esri World Imagery','Detalhe variável','Mosaico contínuo. A data e a resolução são consultadas no centro do mapa.'],wayback:['Esri Wayback','Acervo histórico','Escolha uma versão do mosaico. A data de publicação pode ser posterior à captura das imagens.'],oam:['OpenAerialMap','Cobertura localizada','Imagens aéreas e de drones. Consulte a captura e a resolução de cada levantamento. Cobertura e atualização variáveis.']};
$('sensorName').textContent=extra[key]?.[0]||source?.name||'Busca combinada';$('sensorDetail').textContent=extra[key]?.[1]||source?.detail||'2 / 10 / 30 m';$('sourceHint').textContent=extra[key]?.[2]||source?.hint||'Resultados das três fontes, ordenados por captura. Cenas nubladas também são exibidas.';if(key==='oam')$('period').value='0';$('mapContext').textContent='EXPLORANDO O BRASIL';status(isMap?'Localize uma área e clique em “Explorar imagem”.':'Selecione um local e consulte a fonte.');}
$('source').onchange=updateSource;
function canRender(item){const source=sourceOf(item);if(!source)return false;if(item.collection==='oam')return !!item._tileURL&&!!safeURL(item.assets?.visual?.href);return source.collection===SOURCES.landsat.collection?['red','green','blue'].every(k=>safeURL(item.assets?.[k]?.href)):source.assetKeys.some(k=>safeURL(item.assets?.[k]?.href));}
function imageAsset(item){const source=sourceOf(item);if(source.collection===SOURCES.landsat.collection)return item.assets.red;return source.assetKeys.map(k=>item.assets?.[k]).find(a=>safeURL(a?.href));}
function tileURL(href,extra=''){return 'https://data.inpe.br/bdc/tms/tiles/WebMercatorQuad/{z}/{x}/{y}?url='+encodeURIComponent(href)+extra;}

const map=L.map('map',{zoomControl:true,maxZoom:22}).setView([-15.7939,-47.8828],11);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxNativeZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',maxZoom:22}).addTo(map);
L.control.scale({imperial:false,position:'bottomright'}).addTo(map);
let area,selection,sceneLayer,footprint,drawer,busy=false,items=[],selectedId='',searchAbort;
let renderGeneration=0,loadTimer,pointMode=false;
let weatherSession;
function setPointMode(enabled){pointMode=enabled;$('pickPoint').setAttribute('aria-pressed',String(enabled));$('map').style.cursor=enabled?'crosshair':'';}
$('pickPoint').onclick=()=>{if(busy)return;drawer?.disable();setPointMode(!pointMode);if(pointMode)status('Clique no mapa para selecionar um novo ponto. A imagem atual será substituída após a seleção.');};
$('retryImage').onclick=()=>{if(weatherSession?.frame){showWeatherFrame(weatherSession);return;}if(['esri','wayback'].includes(selectedId)){showEsri(false,activeWayback);return;}const item=items.find(x=>x.id===selectedId);if(item)selectScene(item);};
function focusArea(){if(!area)return;map.invalidateSize();if(weatherSession?.frame){map.fitBounds(area,{padding:[30,30],maxZoom:weatherSession.source.viewZoom});return;}if(area.getEast()-area.getWest()<.001)map.setView(area.getCenter(),['esri','wayback'].includes(selectedId)?17:13);else map.fitBounds(area,{padding:[30,30],maxZoom:14});}
$('focusImage').onclick=focusArea;
function status(message,error=false){$('status').textContent=message;$('status').className=error?'error':'';}
function clearResults(){weatherSession?.controller.abort();clearTimeout(weatherSession?.timer);weatherSession=null;clearTimeout(loadTimer);clearTimeout(metadataTimer);metadataAbort?.abort();metadataSeq++;renderGeneration++;items=[];selectedId='';$('results').replaceChildren();$('scenePanel').hidden=true;if(sceneLayer){map.removeLayer(sceneLayer);sceneLayer=null;}if(footprint){map.removeLayer(footprint);footprint=null;}}
function setArea(bounds,point=false){if(selection)map.removeLayer(selection);area=bounds;selection=point?L.circleMarker(bounds.getCenter(),{radius:7,color:'#176b50',weight:3,fillColor:'#fff',fillOpacity:1}).addTo(map):L.rectangle(bounds,{color:'#176b50',weight:2,fillOpacity:.06,dashArray:'6 4'}).addTo(map);setPointMode(false);$('areaLabel').textContent=point?'Ponto selecionado no mapa.':'Área selecionada: '+bounds.getSouth().toFixed(4)+', '+bounds.getWest().toFixed(4)+' → '+bounds.getNorth().toFixed(4)+', '+bounds.getEast().toFixed(4);clearResults();status('Local selecionado. Consulte a fonte para ver as imagens disponíveis.');}
function setPoint(lat,lng){const d=.00001;setArea(L.latLngBounds([lat-d,lng-d],[lat+d,lng+d]),true);$('coords').value=lat.toFixed(6)+', '+lng.toFixed(6);}
map.on('click',e=>{if(busy||drawer?.enabled()||(selectedId&&!pointMode))return;setPoint(e.latlng.lat,e.latlng.lng);});
$('draw').onclick=()=>{if(busy)return;if(drawer?.enabled()){drawer.disable();return;}setPointMode(false);drawer=new L.Draw.Rectangle(map,{shapeOptions:{color:'#176b50',weight:2,fillOpacity:.08}});drawer.enable();status('Arraste sobre o mapa para desenhar a área. Esc cancela.');};
map.on(L.Draw.Event.CREATED,e=>{setArea(e.layer.getBounds());$('coords').value='';});
$('coords').addEventListener('input',()=>{if(searchAbort)searchAbort.abort();area=null;if(selection){map.removeLayer(selection);selection=null;}clearResults();$('areaLabel').textContent='As coordenadas serão usadas na próxima busca.';});
$('reset').onclick=()=>map.fitBounds([[-34,-74],[5,-34]]);
$('opacity').oninput=()=>sceneLayer?.setOpacity(Number($('opacity').value));
function parseCoordinates(raw){const parts=raw.trim().split(/[,;\s]+/).filter(Boolean);if(parts.length!==2)throw Error('Informe latitude e longitude em graus decimais. Ex.: -15.7939, -47.8828.');const [lat,lng]=parts.map(Number);if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)throw Error('Coordenadas inválidas. Use latitude de -90 a 90 e longitude de -180 a 180.');if(lat < -35 || lat>7 || lng < -76 || lng> -32)throw Error('Esta coleção cobre o Brasil e áreas próximas. Selecione um ponto nessa região.');return [lat,lng];}
function safeURL(raw,types=['https:']){try{const u=new URL(raw);return types.includes(u.protocol)?u.href:null;}catch{return null;}}
function dateOf(item){return item.properties.datetime||item.properties.start_datetime;}
function dateLabel(item){const d=new Date(dateOf(item));return Number.isNaN(d.getTime())?'Data não informada':new Intl.DateTimeFormat('pt-BR',{timeZone:'UTC'}).format(d);}
async function getJSON(url,signal){const controller=new AbortController();const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,45000);try{const r=await fetch(url,{signal:controller.signal});if(!r.ok){const error=await r.json().catch(()=>null);throw Error(error?.error||'O serviço respondeu com erro '+r.status+'. Tente novamente.');}return await r.json();}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}}
$('searchForm').onsubmit=async e=>{e.preventDefault();if(busy)return;try{if(!area){const [lat,lng]=parseCoordinates($('coords').value);setPoint(lat,lng);map.setView([lat,lng],13);}if(area.getEast()-area.getWest()>5||area.getNorth()-area.getSouth()>5)throw Error('Selecione uma área menor, com até 5 graus de largura e altura, para uma busca mais rápida.');}catch(err){status(err.message,true);return;}
if($('source').value==='esri'){showEsri();return;}
if($('source').value==='wayback'){await searchWayback();return;}
if($('source').value==='oam'){await searchOAM();return;}
const weather=GIBS_SOURCES[$('source').value];if(weather){await searchWeather(weather);return;}
clearResults();busy=true;$('search').disabled=true;$('draw').disabled=true;$('pickPoint').disabled=true;$('coords').disabled=true;$('period').disabled=true;$('source').disabled=true;searchAbort=new AbortController();
try{const bbox=[area.getWest(),area.getSouth(),area.getEast(),area.getNorth()].join(',');const all=[];for(const key of sourceKeys()){const source=SOURCES[key];const u=new URL(API+'search');u.searchParams.set('collections',source.collection);u.searchParams.set('bbox',bbox);u.searchParams.set('limit','100');const days=Number($('period').value);if(days){const start=new Date();start.setUTCDate(start.getUTCDate()-days);u.searchParams.set('datetime',start.toISOString()+'/'+new Date().toISOString());}let next=u.href,pages=0;const seen=new Set();while(next){if(pages>=30)throw Error('A busca retornou cenas demais. Reduza a área ou o período e tente novamente.');status('Consultando '+source.short+(pages?' · página '+(pages+1):'')+'…');const data=await getJSON(next,searchAbort.signal);if(!Array.isArray(data.features))throw Error('O INPE retornou uma resposta inesperada para '+source.short+'. Tente novamente.');all.push(...data.features.map(item=>({...item,collection:item.collection||source.collection})));const link=data.links?.find(l=>l.rel==='next');next=link?.href?new URL(link.href,API).href:null;if(next&&(!next.startsWith(API)||seen.has(next)))throw Error('Não foi possível concluir a paginação do acervo. Reduza a área ou o período.');if(next)seen.add(next);pages++;}}
items=[...new Map(all.map(x=>[x.collection+':'+x.id,x])).values()].filter(x=>Number.isFinite(Date.parse(dateOf(x)))&&canRender(x)).sort((a,b)=>Date.parse(dateOf(b))-Date.parse(dateOf(a)));
if(!items.length){status('Nenhuma cena encontrada nesse período. Experimente “Todo o acervo” ou outra área.');return;}renderResults();status(items.length+' cena'+(items.length===1?' encontrada':'s encontradas')+'. Exibindo as '+Math.min(10,items.length)+' mais recentes. A cobertura pode ser parcial.');selectScene(items[0]);
}catch(err){status(err.name==='AbortError'?'A consulta demorou demais ou foi cancelada. Tente novamente.':err.message,true);}finally{busy=false;$('search').disabled=false;$('draw').disabled=false;$('pickPoint').disabled=false;$('coords').disabled=false;$('period').disabled=false;$('source').disabled=false;}};
function renderResults(){const root=$('results');root.replaceChildren();const label=document.createElement('div');label.className='results-label';label.textContent='CAPTURAS RECENTES';root.append(label);items.slice(0,10).forEach((item,index)=>{const source=sourceOf(item);const button=document.createElement('button');button.className='scene';button.type='button';button.dataset.id=item.id;button.setAttribute('aria-pressed','false');const thumb=safeURL(item.assets?.thumbnail?.href);if(thumb){const img=document.createElement('img');img.src=thumb;img.alt='Prévia da cena de '+dateLabel(item);img.loading='lazy';img.onerror=()=>img.hidden=true;button.append(img);}const text=document.createElement('span'),strong=document.createElement('strong'),small=document.createElement('small');strong.textContent=dateLabel(item);const badge=document.createElement('span');badge.className='source-badge';badge.textContent=source.short+' · '+formatResolution(source.resolution);text.append(badge);const clouds=item.properties['eo:cloud_cover'];small.textContent=(index===0?'Mais recente no período':source.short)+' · '+(typeof clouds==='number'&&clouds>=0?'Nuvens: '+clouds.toFixed(0)+'%':'Nuvens não informadas');text.append(strong,small);if(item._title){const title=document.createElement('span');title.className='scene-title';title.textContent=item._title;text.append(title);}button.append(text);const arrow=document.createElement('span');arrow.className='arrow';arrow.textContent='↗';button.append(arrow);button.onclick=()=>selectScene(item);root.append(button);});}
function selectScene(item){if(sceneLayer)map.removeLayer(sceneLayer);if(footprint)map.removeLayer(footprint);const source=sourceOf(item);const asset=imageAsset(item);const href=safeURL(asset?.href);if(!href){status('Essa cena não disponibiliza uma imagem RGB válida.',true);return;}selectedId=item.id;document.querySelectorAll('.scene').forEach(el=>{const active=el.dataset.id===selectedId;el.classList.toggle('active',active);el.setAttribute('aria-pressed',String(active));});$('scenePanel').hidden=false;$('dateTitle').textContent='CAPTURA SELECIONADA';$('download').hidden=false;$('catalog').textContent='Ver no INPE ↗';$('sceneDate').textContent=dateLabel(item);$('sceneResolution').textContent=formatResolution(source.resolution);$('mapContext').textContent=source.short.toUpperCase();$('sceneSource').textContent=source.name;$('download').href=href;const extras=$('extraDownloads');extras.replaceChildren();extras.hidden=source!==SOURCES.landsat;if(source===SOURCES.landsat){for(const [band,label] of [['green','Banda verde ↗'],['blue','Banda azul ↗']]){const link=document.createElement('a');link.href=safeURL(item.assets[band].href);link.target='_blank';link.rel='noopener';link.textContent=label;extras.append(link);}}const bytes=asset['bdc:size'];$('download').textContent=(source===SOURCES.landsat?'Baixar banda vermelha':'Baixar GeoTIFF')+(bytes?' · '+(bytes/1e9).toFixed(1)+' GB':'')+' ↗';$('catalog').href=item.collection==='oam'?'https://map.openaerialmap.org/#/imagery/'+encodeURIComponent(item.id):'https://data.inpe.br/stac/browser/collections/'+source.collection+'/items/'+encodeURIComponent(item.id);if(item.collection==='oam')$('catalog').textContent='Ver no OpenAerialMap ↗';footprint=L.geoJSON(item.geometry,{style:{color:'#176b50',weight:1,fillOpacity:0,dashArray:'5 5'},interactive:false}).addTo(map);
const bounds=item.bbox?L.latLngBounds([item.bbox[1],item.bbox[0]],[item.bbox[3],item.bbox[2]]):footprint.getBounds();
if(item.collection==='oam')map.fitBounds(bounds,{padding:[30,30],maxZoom:21});else focusArea();const tileOptions={opacity:Number($('opacity').value),bounds,maxNativeZoom:source.zoom,maxZoom:22,attribution:source.attribution,keepBuffer:1};
const layer=source===SOURCES.landsat?createLandsatLayer(item,tileOptions):retryTileLayer(item._tileURL||tileURL(href),tileOptions);
showSceneTiles(layer,source.short,formatResolution(source.resolution));}
function showSceneTiles(layer, name, resolution) {
  clearTimeout(loadTimer);
  const gen = ++renderGeneration;
  const feedback = $('tileStatus');
  let tileErrors = 0, tileOK = 0;
  function reportLoading() {
    if (gen !== renderGeneration) return;
    tileErrors = 0;
    tileOK = 0;
    feedback.textContent = 'Carregando ' + name + '…';
    feedback.dataset.state = 'loading';
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => {
      if (gen !== renderGeneration) return;
      feedback.textContent = 'A fonte está demorando para entregar a imagem. Tente recarregar.';
      feedback.dataset.state = 'error';
    }, 30000);
  }
  layer.on('loading', reportLoading);
  layer.on('tileload', () => { if (gen === renderGeneration) tileOK++; });
  layer.on('tileerror', () => { if (gen === renderGeneration) tileErrors++; });
  layer.on('load', () => {
    if (gen !== renderGeneration) return;
    clearTimeout(loadTimer);
    feedback.dataset.state = tileErrors || !tileOK ? 'error' : 'ready';
    if (tileErrors && tileOK) feedback.textContent = 'A imagem carregou parcialmente. Alguns blocos falharam.';
    else if (tileErrors) feedback.textContent = 'A fonte não conseguiu carregar os blocos da imagem. Tente recarregar.';
    else if (tileOK) feedback.textContent = 'Imagem carregada · ' + resolution + ' por pixel.';
    else feedback.textContent = 'Nenhum bloco carregado nesta posição. Volte à área pesquisada.';
  });
  sceneLayer = layer;
  reportLoading();
  layer.addTo(map);
}
// Retry each failed tile once; never download entire scenes for display.
const RetryTileLayer=L.TileLayer.extend({createTile(coords,done){
const tile=document.createElement('img');tile.alt='';tile.setAttribute('role','presentation');if(this.options.crossOrigin)tile.crossOrigin=this.options.crossOrigin;let attempt=0,finished=false,timer;const url=this.getTileUrl(coords);
const cancel=()=>{finished=true;clearTimeout(timer);tile.onload=null;tile.onerror=null;};tile._atlasCancel=cancel;
const complete=error=>{if(finished)return;cancel();done(error,tile);};
const start=()=>{if(finished)return;clearTimeout(timer);tile.onload=()=>complete(null);tile.onerror=failed;tile.src=attempt?url+(url.includes('?')?'&':'?')+'atlas_retry=1':url;timer=setTimeout(failed,60000);};
const failed=()=>{if(finished)return;clearTimeout(timer);tile.onload=null;tile.onerror=null;if(attempt++===0){timer=setTimeout(start,400);}else complete(new Error('Não foi possível carregar o bloco de imagem.'));};start();return tile;}});
function retryTileLayer(url,options){const layer=new RetryTileLayer(url,options);layer.on('tileunload',e=>e.tile?._atlasCancel?.());return layer;}
function showEsri(recenter=true,release=null){
if(!area)return;const priorCenter=map.getCenter(),priorZoom=map.getZoom();clearResults();activeWayback=release;selectedId=release?'wayback':'esri';$('mapContext').textContent=release?'ESRI WAYBACK':'ESRI WORLD IMAGERY';const gen=renderGeneration;
$('scenePanel').hidden=false;$('dateTitle').textContent='CAPTURA NO CENTRO DO MAPA';$('sceneDate').textContent='Consultando…';$('sceneResolution').textContent='Variável';$('sceneSource').textContent='Esri World Imagery';$('download').hidden=true;$('extraDownloads').hidden=true;$('catalog').textContent='Sobre esta fonte ↗';$('catalog').href='https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9';
const info=document.createElement('p');info.className='hint';info.textContent=release?'A data exibida é a publicação desta versão do mosaico, não a captura das imagens. Versões diferentes podem exibir a mesma captura nesta região.':'Mosaico contínuo. Os metadados se referem ao centro do mapa, na escala atual.';$('results').append(info);status(release?'Versão histórica selecionada. Escolha outra publicação para comparar.':'Esri World Imagery selecionado. Aumente o zoom para explorar os detalhes.');
if(recenter)focusArea();else map.setView(priorCenter,priorZoom);
const esriURL=release?release.tileURL:ESRI+'/tile/{z}/{y}/{x}';sceneLayer=retryTileLayer(esriURL,{maxNativeZoom:19,maxZoom:22,opacity:Number($('opacity').value),keepBuffer:1,attribution:'Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community'});
let errors=0,loaded=0;const feedback=$('tileStatus');
sceneLayer.on('loading',()=>{if(gen!==renderGeneration)return;errors=0;loaded=0;feedback.textContent='Carregando mosaico Esri…';feedback.dataset.state='loading';clearTimeout(loadTimer);loadTimer=setTimeout(()=>{if(gen===renderGeneration){feedback.dataset.state='error';feedback.textContent='A Esri está demorando para responder. Tente recarregar a imagem.';}},35000);});
sceneLayer.on('tileload',()=>loaded++);sceneLayer.on('tileerror',()=>errors++);sceneLayer.on('load',()=>{if(gen!==renderGeneration)return;clearTimeout(loadTimer);feedback.dataset.state=errors||!loaded?'error':'ready';feedback.textContent=errors?'Alguns blocos da Esri falharam mesmo após nova tentativa. Use “Recarregar imagem”.':'Mosaico carregado. Datas e resolução variam pelo mapa; consulte os metadados do centro.';});sceneLayer.addTo(map);if(release){$('dateTitle').textContent='PUBLICAÇÃO DO MOSAICO';$('sceneDate').textContent=new Intl.DateTimeFormat('pt-BR',{timeZone:'UTC'}).format(new Date(release.date+'T00:00:00Z'));$('sceneResolution').textContent='Variável';$('sceneSource').textContent='Esri Wayback';$('catalog').href='https://www.arcgis.com/home/item.html?id='+encodeURIComponent(release.itemID);renderWaybackList(release);}else updateEsriMetadata();}
async function updateEsriMetadata(){
if(selectedId!=='esri')return;metadataAbort?.abort();metadataAbort=new AbortController();const id=++metadataSeq;const center=map.getCenter(),zoom=Math.min(map.getZoom(),19);$('sceneDate').textContent='Consultando…';$('sceneResolution').textContent='Variável';$('sceneSource').textContent='Esri · centro do mapa';
try{const url=new URL(ESRI+'/0/query');const params={f:'json',geometry:center.lng+','+center.lat,geometryType:'esriGeometryPoint',inSR:'4326',spatialRel:'esriSpatialRelIntersects',outFields:'SRC_DATE,SRC_RES,NICE_DESC,NICE_NAME,MinMapLevel,MaxMapLevel,DrawOrder',returnGeometry:'false'};for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);const data=await getJSON(url.href,metadataAbort.signal);if(id!==metadataSeq||selectedId!=='esri')return;if(data.error)throw Error('Metadados indisponíveis');const candidates=(data.features||[]).map(f=>f.attributes).filter(a=>a.MinMapLevel<=zoom&&a.MaxMapLevel>=zoom).sort((a,b)=>(b.DrawOrder||0)-(a.DrawOrder||0));const a=candidates[0];if(!a){$('sceneDate').textContent='Data não informada';$('sceneSource').textContent='Esri · metadados indisponíveis nesta escala';return;}
const raw=String(a.SRC_DATE||'');const iso=/^\d{8}$/.test(raw)?raw.slice(0,4)+'-'+raw.slice(4,6)+'-'+raw.slice(6,8):'';const date=iso?new Date(iso+'T00:00:00Z'):null;$('sceneDate').textContent=date&&!Number.isNaN(date.getTime())?new Intl.DateTimeFormat('pt-BR',{timeZone:'UTC'}).format(date):'Data não informada';$('sceneResolution').textContent=typeof a.SRC_RES==='number'&&a.SRC_RES>0?new Intl.NumberFormat('pt-BR',{maximumFractionDigits:2}).format(a.SRC_RES)+' m':'Variável';$('sceneSource').textContent='Esri · '+(a.NICE_DESC||a.NICE_NAME||'centro do mapa');
}catch(error){if(id!==metadataSeq||selectedId!=='esri')return;$('sceneDate').textContent='Data não informada';$('sceneResolution').textContent='Variável';$('sceneSource').textContent='Esri · consulta de metadados indisponível';}}
map.on('moveend',()=>{if(selectedId==='esri'){clearTimeout(metadataTimer);metadataTimer=setTimeout(updateEsriMetadata,300);}});
function setSearchBusy(value){busy=value;for(const id of ['search','draw','pickPoint','coords','period','source'])$(id).disabled=value;}
const goesDate = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
});

async function searchWeather(source) {
  if (!weatherSession) {
    clearResults();
    weatherSession = { source, point: map.wrapLatLng(area.getCenter()), controller: new AbortController() };
  }
  setSearchBusy(true);
  try {
    await refreshWeather(weatherSession, true);
  } finally {
    setSearchBusy(false);
  }
}

async function refreshWeather(session, manual = false) {
  if (session.refreshing) return;
  clearTimeout(session.timer);
  const { source, point, controller } = session;
  session.refreshing = true;
  try {
    if (!manual && document.hidden) return;
    if (!session.frame) status('Buscando uma imagem de ' + source.short + ' para o local…');
    else if (manual) status('Verificando se há uma imagem mais recente…');
    const time = await latestGibsFrame(source, point, session.frame, controller.signal);
    if (controller.signal.aborted) return;
    if (time) {
      const recenter = !session.frame;
      session.frame = time;
      showWeatherFrame(session, recenter);
    }
    if (!session.frame) {
      status('A fonte não retornou imagens recentes para o centro da área. Experimente outro local ou outra fonte.');
    } else if (source.daily) {
      status('Mosaico diário mais recente com dados no centro da área.');
    } else {
      const age = Math.max(0, Math.floor((Date.now() - Date.parse(session.frame)) / 60_000));
      status(`Captura há ${age} min. Verificação automática a cada ${GOES_REFRESH_MINUTES} min.`);
    }
  } catch {
    if (!controller.signal.aborted) {
      status(session.frame
        ? 'Atualização indisponível. O quadro anterior continua no mapa.'
        : 'O NASA GIBS não respondeu. Tente novamente ou escolha outra fonte.', true);
    }
  } finally {
    session.refreshing = false;
    if (!source.daily && !controller.signal.aborted) {
      session.timer = setTimeout(() => refreshWeather(session), GOES_REFRESH_MINUTES * 60_000);
    }
  }
}

function showWeatherFrame({ source, point, frame }, recenter = false) {
  if (sceneLayer) map.removeLayer(sceneLayer);
  selectedId = frame;
  $('scenePanel').hidden = false;
  $('dateTitle').textContent = source.daily ? 'DATA DO MOSAICO' : 'HORA DA CAPTURA';
  $('sceneDate').textContent = source.daily
    ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' }).format(new Date(frame))
    : goesDate.format(new Date(frame));
  $('sceneResolution').textContent = source.resolution;
  $('sceneSource').textContent = source.name;
  $('mapContext').textContent = source.short.toUpperCase();
  $('download').hidden = true;
  $('extraDownloads').hidden = true;
  const catalog = new URL('https://worldview.earthdata.nasa.gov/');
  catalog.searchParams.set('l', source.layer);
  catalog.searchParams.set('t', frame);
  const span = source.daily ? 2 : 6;
  catalog.searchParams.set('v', [point.lng - span, point.lat - span, point.lng + span, point.lat + span].join(','));
  $('catalog').href = catalog.href;
  $('catalog').textContent = 'Ver no NASA Worldview ↗';

  if (recenter) focusArea();
  const layer = retryTileLayer(gibsTileUrl(source, frame), {
    opacity: Number($('opacity').value), maxNativeZoom: source.zoom, maxZoom: 22,
    attribution: source.attribution, keepBuffer: 1, noWrap: true, crossOrigin: 'anonymous',
  });
  showSceneTiles(layer, source.short, source.resolution);
}

function normalizedTemplate(raw){try{const u=new URL(raw);if(!['http:','https:'].includes(u.protocol))return null;u.protocol='https:';return u.href.replaceAll('%7B','{').replaceAll('%7D','}');}catch{return null;}}
function normalizeOAM(x){
const resolution=x.properties?.resolution_in_meters;const projectedMeters=typeof x.projection==='string'&&/PROJ(CS|CRS)/.test(x.projection)&&!/UNIT\["(US survey foot|foot)"/i.test(x.projection);const meters=Number.isFinite(resolution)&&resolution>0?resolution:projectedMeters&&Number.isFinite(x.gsd)&&x.gsd>0?x.gsd:null;
return {id:x._id,collection:'oam',geometry:x.geojson,bbox:x.bbox,properties:{datetime:x.acquisition_start},assets:{visual:{href:x.uuid,'bdc:size':x.file_size},thumbnail:{href:x.properties?.thumbnail}},_resolution:meters,_title:x.title,_provider:x.provider||x.user?.name||'Contribuidor OpenAerialMap',_tileURL:normalizedTemplate(x.properties?.tms)};}
async function searchOAM(){clearResults();setSearchBusy(true);searchAbort=new AbortController();try{const collected=[];let found=0;for(let page=1;page<=20;page++){status('Consultando imagens aéreas'+(page>1?' · página '+page:'')+'…');const u=new URL('/api/aerial',location.origin);u.searchParams.set('bbox',[area.getWest(),area.getSouth(),area.getEast(),area.getNorth()].join(','));u.searchParams.set('limit','100');u.searchParams.set('page',String(page));u.searchParams.set('order_by','acquisition_start');u.searchParams.set('sort','desc');const days=Number($('period').value);if(days){const start=new Date();start.setUTCDate(start.getUTCDate()-days);u.searchParams.set('acquisition_from',start.toISOString());}const data=await getJSON(u.href,searchAbort.signal);if(!Array.isArray(data.results))throw Error('O OpenAerialMap retornou uma resposta inesperada.');found=Number(data.meta?.found)||0;collected.push(...data.results.map(normalizeOAM).filter(x=>canRender(x)&&Number.isFinite(Date.parse(dateOf(x)))&&x.bbox?.length===4&&x.geometry));if(collected.length>=10||page*100>=found||!data.results.length)break;}
items=[...new Map(collected.map(x=>[x.id,x])).values()].sort((a,b)=>Date.parse(dateOf(b))-Date.parse(dateOf(a)));if(!items.length){status('Nenhuma imagem aérea com visualização encontrada nesta área e período. A cobertura é localizada: amplie o retângulo ou consulte “Todo o acervo”.');return;}renderResults();status(found+' registros no catálogo. Exibindo até 10 imagens disponíveis, da captura mais recente à mais antiga.');selectScene(items[0]);const credit=document.createElement('p');credit.className='hint';credit.textContent='Resolução e captura declaradas pelos produtores. O crédito da imagem selecionada aparece no mapa.';$('results').prepend(credit);
}catch(error){status(error.name==='AbortError'?'A consulta aérea demorou ou foi cancelada. Tente novamente.':error.message,true);}finally{setSearchBusy(false);}}
async function searchWayback(){setSearchBusy(true);try{if(!waybackReleases.length){status('Consultando versões históricas da Esri…');const data=await getJSON(WAYBACK_CONFIG);waybackReleases=Object.entries(data).map(([id,x])=>({id,itemID:x.itemID,date:x.itemTitle?.match(/\d{4}-\d{2}-\d{2}/)?.[0],tileURL:normalizedTemplate(x.itemURL?.replace('{level}','{z}').replace('{row}','{y}').replace('{col}','{x}'))})).filter(x=>x.date&&x.tileURL&&x.itemID).sort((a,b)=>b.date.localeCompare(a.date));}if(!waybackReleases.length)throw Error('O catálogo histórico não retornou versões.');showEsri(true,waybackReleases[0]);status(waybackReleases.length+' versões do mosaico. Escolha uma data de publicação para explorar.');}catch(error){status(error.message,true);}finally{setSearchBusy(false);}}
function renderWaybackList(selected){const root=$('results');const label=document.createElement('label');label.htmlFor='waybackVersion';label.className='results-label';label.textContent='VERSÃO PUBLICADA EM';const select=document.createElement('select');select.id='waybackVersion';for(const release of waybackReleases){const o=document.createElement('option');o.value=release.id;o.textContent=new Intl.DateTimeFormat('pt-BR',{timeZone:'UTC'}).format(new Date(release.date+'T00:00:00Z'));o.selected=release.id===selected.id;select.append(o);}select.onchange=()=>{const release=waybackReleases.find(r=>r.id===select.value);if(release)showEsri(false,release);};root.append(label,select);}
for(const id of ['openSources','sourceHelp','footerSources'])$(id).onclick=()=>$('sourcesDialog').showModal();$('closeSources').onclick=()=>$('sourcesDialog').close();$('sourcesDialog').onclick=e=>{if(e.target===$('sourcesDialog')){const rect=$('sourcesDialog').getBoundingClientRect();if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)$('sourcesDialog').close();}};
$('panelToggle').onclick=()=>{document.body.classList.toggle('sidebar-hidden');const open=!document.body.classList.contains('sidebar-hidden');$('panelToggle').setAttribute('aria-expanded',String(open));$('panelToggle').setAttribute('aria-label',open?'Recolher painel de busca':'Expandir painel de busca');map.invalidateSize();};
// Isolate the three gray-band tile layers, tint each channel and combine with screen blending.
// This keeps downloads bounded to map tiles and avoids loading whole GeoTIFFs into browser memory.
function createLandsatLayer(item,options){
const paneName='landsat-rgb-'+renderGeneration,pane=map.createPane(paneName);pane.classList.add('rgb-pane');pane.style.zIndex='400';pane.style.opacity=String(options.opacity);pane.style.pointerEvents='none';
const layers=['red','green','blue'].map(channel=>retryTileLayer(tileURL(item.assets[channel].href,'&rescale=7273%2C20000'),{...options,opacity:1,pane:paneName,className:'rgb-channel rgb-'+channel,attribution:channel==='red'?options.attribution:''}));
const group=L.layerGroup(layers);const pending=new Set();
for(const layer of layers){layer.on('loading',()=>{if(!pending.size)group.fire('loading');pending.add(layer);});layer.on('tileload',()=>group.fire('tileload'));layer.on('tileerror',()=>group.fire('tileerror'));layer.on('load',()=>{pending.delete(layer);if(!pending.size)group.fire('load');});}
group.setOpacity=value=>{pane.style.opacity=String(value);return group;};
group.on('remove',()=>{pane.remove();delete map._panes[paneName];});return group;}
setPoint(-15.7939,-47.8828);status('Brasília está selecionada como exemplo. Busque ou escolha outro lugar.');
