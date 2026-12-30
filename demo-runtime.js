(()=>{
const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
const error=(message,status=400)=>json({error:message},status);
const all=async(db,sql,...params)=>(await db.prepare(sql).bind(...params).all()).results||[];
const first=async(db,sql,...params)=>db.prepare(sql).bind(...params).first();
const run=async(db,sql,...params)=>db.prepare(sql).bind(...params).run();
const statuses=['Pendiente','Confirmada','Completada','Cancelada'];
const occasions=['Comida o cena','Celebración','Encuentro de negocios'];
const ACTIVE="r.status IN ('Pendiente','Confirmada')";
function colombiaNow(){const f=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});const p=Object.fromEntries(f.formatToParts(new Date()).map(x=>[x.type,x.value]));return {date:p.year+'-'+p.month+'-'+p.day,minute:Number(p.hour)*60+Number(p.minute)}}
function plusDays(d,n){const x=new Date(d+'T12:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10)}
const isDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!isNaN(Date.parse(s+'T12:00:00Z'))&&new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;
const isInt=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
const time=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
const toMinute=s=>typeof s==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(s)?Number(s.slice(0,2))*60+Number(s.slice(3)):NaN;
function validDate(d,now){return isDate(d)&&d>=now.date&&d<=plusDays(now.date,90)}
function slots(date,duration,now){const day=new Date(date+'T12:00:00Z').getUTCDay();if(day===1)return [];const close=[0,5,6].includes(day)?1320:1260;let out=[];for(let m=720;m+duration<=close;m+=30){if(date!==now.date||m>=now.minute+15)out.push(m)}return out}
const tableDto=t=>({id:t.id,name:t.label||'Mesa '+t.id,label:t.label,zone:t.zone,capacity:t.capacity,active:!!t.active});
const bookingDto=r=>({id:r.id,name:r.name,date:r.date,time:time(r.start_min),startMin:r.start_min,endMin:r.start_min+r.duration,endTime:time(r.start_min+r.duration),duration:r.duration,guests:r.guests,occasion:r.occasion,status:r.status,tableId:r.table_id,tableName:r.table_label||'Mesa '+r.table_id,zone:r.zone});
async function init(db){
 if(await first(db,'SELECT id FROM gastro_settings WHERE id=1'))return;
 const defaults=[[2,'Salón'],[2,'Salón'],[2,'Terraza'],[4,'Salón'],[4,'Salón'],[4,'Terraza'],[6,'Salón'],[8,'Privado']];
 await db.batch([...defaults.map(([capacity,zone],i)=>db.prepare('INSERT OR IGNORE INTO gastro_tables(id,capacity,zone) VALUES (?,?,?)').bind(i+1,capacity,zone)),db.prepare('INSERT OR IGNORE INTO gastro_settings(id,duration) VALUES (1,90)')]);
}
const joinSQL='SELECT r.*,t.label AS table_label,t.zone FROM gastro_reservations r JOIN gastro_tables t ON t.id=r.table_id';
async function getBooking(db,id){const row=await first(db,joinSQL+' WHERE r.id=?',id);return row?bookingDto(row):null}
async function parse(request){if(!request.headers.get('content-type')?.includes('application/json'))throw new Error('Formato JSON requerido.');let raw=await request.text();if(raw.length>12000)throw Error('Solicitud demasiado grande.');const b=JSON.parse(raw);if(!b||typeof b!=='object'||Array.isArray(b))throw Error('Solicitud inválida.');return b}
async function api(request,env){
 const db=env.DB;if(!db)return error('La base de datos aún no está disponible.',503);
 const url=new URL(request.url),path=url.pathname,method=request.method,now=colombiaNow();
 if(!['GET','POST','PATCH'].includes(method))return error('Método no permitido.',405);
 if(method!=='GET'){const origin=request.headers.get('origin');if(origin&&origin!==url.origin)return error('Origen no autorizado.',403)}
 try{
 await init(db);
 if(path==='/api/auth/me'&&method==='GET'){const staff=await staffIdentity(request,db,{bootstrap:true});return json({staff:publicStaff(staff),authenticated:!!request.headers.get('oai-authenticated-user-id')})}
 const required=allowedFor(path,method,url),staff=required?await staffIdentity(request,db):null;
 if(required&&(!staff||!required.includes(staff.role)))return error('No tienes permiso para esta operación.',staff?403:401);
 if(/^\/api\/intelligence(?:\/|$)/.test(path)){const res=await intelligenceApi(request,db,url,now,staff);if(method!=='GET'&&res.ok)await audit(db,staff,method,path);return res;}
 if(/^\/api\/(team|cash|inventory|management|marketing)(?:\/|$)/.test(path)){const res=await opsApi(request,db,url,now,staff);if(method!=='GET'&&res.ok)await audit(db,staff,method,path);return res;}
 const duration=(await first(db,'SELECT duration FROM gastro_settings WHERE id=1')).duration;
 if(/^\/api\/(menu|service|dine|orders)(?:\/|$)/.test(path)){const res=await serviceApi(request,db,url,now,duration,staff);if(staff&&method!=='GET'&&res.ok)await audit(db,staff,method,path);return res;}
 if(path==='/api/state'&&method==='GET'){
  const [tables,res,services]=await Promise.all([all(db,'SELECT * FROM gastro_tables ORDER BY id'),all(db,joinSQL+' ORDER BY r.created_at DESC,r.id DESC LIMIT 2000'),all(db,"SELECT table_id,status FROM gastro_service_sessions WHERE status IN ('Abierta','Cuenta solicitada')")]);
  return json({tables:tables.map(tableDto),reservations:res.map(bookingDto),duration,today:now.date,activeServices:services.map(s=>({tableId:s.table_id,status:s.status}))});
 }
 if(path==='/api/availability'&&method==='GET'){
  const date=url.searchParams.get('date'),guests=Number(url.searchParams.get('guests'));
  if(!validDate(date,now)||!isInt(guests,1,20))return error('Selecciona una fecha dentro de los próximos 90 días y un número válido de personas.');
  const [tables,occupied]=await Promise.all([all(db,"SELECT * FROM gastro_tables t WHERE active=1 AND capacity>=? AND (?<>? OR NOT EXISTS(SELECT 1 FROM gastro_service_sessions s WHERE s.table_id=t.id AND s.status IN ('Abierta','Cuenta solicitada'))) ORDER BY capacity,id",guests,date,now.date),all(db,"SELECT table_id,start_min,duration FROM gastro_reservations r WHERE date=? AND "+ACTIVE,date)]);
  const result=slots(date,duration,now).map(m=>({time:time(m),endTime:time(m+duration),tables:tables.filter(t=>!occupied.some(r=>r.table_id===t.id&&r.start_min<m+duration&&r.start_min+r.duration>m)).map(tableDto)}));
  return json({date,guests,duration,slots:result});
 }
 if(path==='/api/reservations'&&method==='POST'){
  const b=await parse(request),date=b.date,start=toMinute(b.time),guests=b.guests,tableId=b.tableId,name=typeof b.name==='string'?b.name.trim():'',occasion=b.occasion,id=b.id;
  if(typeof id!=='string'||!/^MA-[A-F0-9]{12}$/.test(id)||!name||name.length>60||!occasions.includes(occasion)||!validDate(date,now)||!slots(date,duration,now).includes(start)||!isInt(guests,1,20)||!isInt(tableId,1,1000000))return error('Los datos de reserva no son válidos.');
  const previous=await getBooking(db,id);
  if(previous){if(previous.name===name&&previous.date===date&&previous.startMin===start&&previous.tableId===tableId&&previous.guests===guests&&previous.occasion===occasion)return json({reservation:previous});return error('Identificador de reserva en uso.',409)}
  // The availability test and insertion are ONE SQLite write statement, not a read-then-write.
  // D1 serializes writes. A second request for any overlapping interval cannot insert.
  const result=await run(db,"INSERT OR IGNORE INTO gastro_reservations(id,name,date,start_min,duration,guests,occasion,table_id,status) SELECT ?,?,?,?,?,?,?,t.id,'Pendiente' FROM gastro_tables t WHERE t.id=? AND t.active=1 AND t.capacity>=? AND (?<>? OR NOT EXISTS(SELECT 1 FROM gastro_service_sessions ss WHERE ss.table_id=t.id AND ss.status IN ('Abierta','Cuenta solicitada'))) AND NOT EXISTS(SELECT 1 FROM gastro_reservations r WHERE r.table_id=t.id AND r.date=? AND "+ACTIVE+" AND r.start_min<? AND r.start_min+r.duration>?)",id,name,date,start,duration,guests,occasion,tableId,guests,date,now.date,date,start+duration,start);
  if(!result.meta.changes){const retry=await getBooking(db,id);if(retry&&retry.name===name&&retry.date===date&&retry.startMin===start&&retry.tableId===tableId&&retry.guests===guests&&retry.occasion===occasion)return json({reservation:retry});return error('Esta mesa acaba de dejar de estar disponible. Selecciona otra mesa u horario.',409)}
  return json({reservation:await getBooking(db,id)},201);
 }
 const reservationMatch=path.match(/^\/api\/reservations\/(MA-[A-F0-9]{12})$/);
 if(reservationMatch&&method==='PATCH'){
  const b=await parse(request),id=reservationMatch[1];if(!statuses.includes(b.status))return error('Estado inválido.');
  const r=await first(db,'SELECT * FROM gastro_reservations WHERE id=?',id);if(!r)return error('Reserva no encontrada.',404);
  let result;
  if(['Pendiente','Confirmada'].includes(b.status)){
   result=await run(db,"UPDATE gastro_reservations SET status=? WHERE id=? AND EXISTS(SELECT 1 FROM gastro_tables t WHERE t.id=gastro_reservations.table_id AND t.active=1 AND t.capacity>=gastro_reservations.guests) AND (gastro_reservations.date<>? OR NOT EXISTS(SELECT 1 FROM gastro_service_sessions ss WHERE ss.table_id=gastro_reservations.table_id AND ss.status IN ('Abierta','Cuenta solicitada') AND (ss.reservation_id IS NULL OR ss.reservation_id<>gastro_reservations.id))) AND NOT EXISTS(SELECT 1 FROM gastro_reservations r WHERE r.id<>gastro_reservations.id AND r.table_id=gastro_reservations.table_id AND r.date=gastro_reservations.date AND "+ACTIVE+" AND r.start_min<gastro_reservations.start_min+gastro_reservations.duration AND r.start_min+r.duration>gastro_reservations.start_min)",b.status,id,now.date);
  }else result=await run(db,'UPDATE gastro_reservations SET status=? WHERE id=?',b.status,id);
  if(!result.meta.changes)return error('No es posible reactivar: mesa no disponible para ese intervalo.',409);
  await audit(db,staff,method,path);return json({reservation:await getBooking(db,id)});
 }
 if(path==='/api/tables'&&method==='POST'){
  const b=await parse(request),zone=typeof b.zone==='string'?b.zone.trim():'';
  if(!isInt(b.count,1,30)||!isInt(b.capacity,1,20)||!zone||zone.length>40)return error('Indica entre 1 y 30 mesas, capacidad entre 1 y 20 y una zona.');
  const total=(await first(db,'SELECT COUNT(*) AS n FROM gastro_tables')).n;if(total+b.count>100)return error('El máximo de la demostración es de 100 mesas.');
  await db.batch(Array.from({length:b.count},()=>db.prepare('INSERT INTO gastro_tables(capacity,zone) VALUES (?,?)').bind(b.capacity,zone)));
  await audit(db,staff,method,path);return json({ok:true},201);
 }
 const tableMatch=path.match(/^\/api\/tables\/(\d+)$/);
 if(tableMatch&&method==='PATCH'){
  const id=Number(tableMatch[1]),b=await parse(request),label=typeof b.label==='string'?b.label.trim():null,zone=typeof b.zone==='string'?b.zone.trim():'';
  if(label===null||label.length>40||!zone||zone.length>40||!isInt(b.capacity,1,20)||typeof b.active!=='boolean')return error('Datos de mesa inválidos.');
  const result=await run(db,"UPDATE gastro_tables SET label=?,zone=?,capacity=?,active=? WHERE id=? AND (?=1 OR NOT EXISTS(SELECT 1 FROM gastro_service_sessions ss WHERE ss.table_id=gastro_tables.id AND ss.status IN ('Abierta','Cuenta solicitada'))) AND NOT EXISTS(SELECT 1 FROM gastro_reservations r WHERE r.table_id=gastro_tables.id AND "+ACTIVE+" AND (r.date>? OR (r.date=? AND r.start_min+r.duration>?)) AND (?=0 OR r.guests>?))",label,zone,b.capacity,b.active?1:0,id,b.active?1:0,now.date,now.date,now.minute,b.active?1:0,b.capacity);
  if(!result.meta.changes)return error('No puedes desactivar o reducir la capacidad de una mesa con reservas futuras incompatibles. Gestiona esas reservas primero.',409);
  await audit(db,staff,method,path);return json({ok:true});
 }
 if(path==='/api/settings'&&method==='PATCH'){
  const b=await parse(request);if(![60,90,120].includes(b.duration))return error('Duración inválida.');
  await run(db,'UPDATE gastro_settings SET duration=? WHERE id=1',b.duration);
  await audit(db,staff,method,path);return json({duration:b.duration});
 }
 return error('Ruta no encontrada.',404);
 }catch(e){if(e instanceof SyntaxError||['Formato JSON requerido.','Solicitud demasiado grande.','Solicitud inválida.'].includes(e.message))return error('Solicitud inválida.');return error('No pudimos procesar la solicitud. Intenta nuevamente.',503)}
}

const MENU_SEED=[
['m1','Corte de la casa','Chimichurri de hierbas frescas, papas rústicas y reducción al fuego.','Principales',68000,0],
['m2','Risotto de montaña','Arroz cremoso, hongos tostados, parmesano y aceite de hierbas.','Principales',48000,1],
['m3','Trucha de la Sabana','Trucha dorada, vegetales de temporada y mantequilla cítrica.','Principales',56000,2],
['m4','Burrata de huerta','Tomates asados, albahaca, aceite de oliva y pan artesanal.','Entradas',34000,3],
['m5','Tierra de cacao','Chocolate intenso, crumble de café y crema de vainilla.','Postres',24000,4],
['m6','Atardecer de montaña','Cóctel cítrico con notas de naranja, especias y hierbas.','Bebidas',28000,5]];
const code6=()=>String(100000+crypto.getRandomValues(new Uint32Array(1))[0]%900000);
const uid=(prefix)=>prefix+crypto.randomUUID().replace(/-/g,'').slice(0,16).toUpperCase();
const menuDto=m=>({...m,active:!!m.active});
const sessionSelect="SELECT s.*,t.label,t.zone,t.capacity FROM gastro_service_sessions s JOIN gastro_tables t ON t.id=s.table_id";
function sessionDto(s){return {id:s.id,tableId:s.table_id,tableName:s.label||'Mesa '+s.table_id,zone:s.zone,capacity:s.capacity,code:s.code,status:s.status,openedAt:s.opened_at,closedAt:s.closed_at,billNumber:s.bill_number,reservationId:s.reservation_id,assignedTo:s.assigned_to,waiterRequestedAt:s.waiter_requested_at}}
async function menuInit(db){if(!(await first(db,'SELECT id FROM gastro_menu LIMIT 1')))await db.batch(MENU_SEED.map(m=>db.prepare('INSERT OR IGNORE INTO gastro_menu(id,name,description,category,price,image) VALUES (?,?,?,?,?,?)').bind(...m)))}
async function qrInit(db){const missing=await all(db,'SELECT id FROM gastro_tables WHERE qr_token IS NULL');if(missing.length)await db.batch(missing.map(t=>db.prepare('UPDATE gastro_tables SET qr_token=? WHERE id=? AND qr_token IS NULL').bind(crypto.randomUUID().replace(/-/g,''),t.id)))}
async function sessionOrders(db,sessionId){const orders=await all(db,'SELECT * FROM gastro_orders WHERE session_id=? ORDER BY created_at,id',sessionId),lines=await all(db,'SELECT i.* FROM gastro_order_items i JOIN gastro_orders o ON o.id=i.order_id WHERE o.session_id=? ORDER BY i.id',sessionId);return orders.map(o=>({id:o.id,sessionId:o.session_id,status:o.status,note:o.note,createdAt:o.created_at,items:lines.filter(i=>i.order_id===o.id).map(i=>({name:i.name,price:i.price,qty:i.qty,menuId:i.menu_id})),total:lines.filter(i=>i.order_id===o.id).reduce((n,i)=>n+i.price*i.qty,0)}))}
async function sessionData(db,s,guest=false){const orders=await sessionOrders(db,s.id);const dto=sessionDto(s);if(guest){delete dto.code;delete dto.assignedTo;delete dto.reservationId;}return {...dto,orders,total:orders.filter(o=>o.status!=='Anulado').reduce((n,o)=>n+o.total,0)}}
async function guestSession(db,b){if(typeof b.token!=='string'||!/^[a-f0-9]{32}$/.test(b.token)||typeof b.code!=='string'||!/^\d{6}$/.test(b.code))return null;if(!await pinAllowed(db,b.token))return null;const s=await first(db,sessionSelect+" WHERE t.qr_token=? AND s.code=? AND s.status IN ('Abierta','Cuenta solicitada')",b.token,b.code);if(!s)await pinFailure(db,b.token);return s;}
async function serviceApi(request,db,url,now,duration,staff){
 const path=url.pathname,method=request.method;
 await menuInit(db);
 if(path==='/api/menu'&&method==='GET'){return json({items:(await all(db,'SELECT * FROM gastro_menu '+(url.searchParams.get('manage')==='1'?'':'WHERE active=1 ')+'ORDER BY id')).map(menuDto)})}
 if(path==='/api/menu'&&(method==='POST'||method==='PATCH')){
  const b=await parse(request),name=typeof b.name==='string'?b.name.trim():'',description=typeof b.description==='string'?b.description.trim():'';
  if(!name||name.length>80||!description||description.length>180||!['Entradas','Principales','Postres','Bebidas'].includes(b.category)||!isInt(b.price,1000,9999999)||!isInt(b.image,0,5)||typeof b.active!=='boolean')return error('Datos del plato inválidos.');
  if(method==='PATCH'){if(typeof b.id!=='string')return error('Plato inválido.');if(!(await run(db,'UPDATE gastro_menu SET name=?,description=?,category=?,price=?,image=?,active=? WHERE id=?',name,description,b.category,b.price,b.image,b.active?1:0,b.id)).meta.changes)return error('Plato no encontrado.',404)}
  else await run(db,'INSERT INTO gastro_menu(id,name,description,category,price,image,active) VALUES (?,?,?,?,?,?,?)',uid('P-'),name,description,b.category,b.price,b.image,b.active?1:0);
  return json({ok:true});
 }
 if(path==='/api/service'&&method==='GET'){
  await qrInit(db);
  const tables=await all(db,'SELECT * FROM gastro_tables ORDER BY id');
  const sessions=await all(db,sessionSelect+" WHERE s.status<>'Cerrada' OR s.closed_at >= ? ORDER BY s.opened_at DESC",new Date(Date.now()-30*86400000).toISOString());
  const floor=FLOOR_ROLES.includes(staff.role);const visible=staff.role==='waiter'||staff.role==='kitchen'?sessions.filter(s=>s.status!=='Cerrada'):sessions;const payload=await Promise.all(visible.map(s=>sessionData(db,s,!floor||s.status==='Cerrada')));if(staff.role==='kitchen')for(const s of payload){delete s.total;for(const o of s.orders){delete o.total;for(const i of o.items)delete i.price}} const assigned=floor?await all(db,"SELECT id,name,role FROM gastro_staff WHERE active=1 AND role IN ('owner','admin','manager','waiter') ORDER BY name"):[];
  const todayReservations=await all(db,joinSQL+" WHERE r.date=? AND "+ACTIVE,now.date);
  return json({tables:tables.map(t=>({...tableDto(t),...(floor?{qrToken:t.qr_token}:{})})),sessions:payload,reservations:floor?todayReservations.map(bookingDto):[],staff:assigned,now});
 }
 if(path==='/api/service/open'&&method==='POST'){
  const b=await parse(request),tableId=b.tableId,reservationId=b.reservationId||null;
  if(!isInt(tableId,1,1000000)||reservationId!==null&&typeof reservationId!=='string')return error('Mesa inválida.');
  const id=uid('S-'),code=code6(),opened=new Date().toISOString();
  // A walk-in may not claim an interval already booked by another reservation.
  const result=await run(db,"INSERT OR IGNORE INTO gastro_service_sessions(id,table_id,code,status,opened_at,opened_date,start_min,duration,reservation_id) SELECT ?,t.id,?,'Abierta',?,?,?,?,? FROM gastro_tables t WHERE t.id=? AND t.active=1 AND (? IS NULL OR EXISTS(SELECT 1 FROM gastro_reservations r WHERE r.id=? AND r.table_id=t.id AND r.date=? AND "+ACTIVE+" AND r.start_min<=? AND r.start_min+r.duration>?)) AND NOT EXISTS(SELECT 1 FROM gastro_reservations r WHERE r.table_id=t.id AND r.date=? AND "+ACTIVE+" AND (? IS NULL OR r.id<>?) AND r.start_min<? AND r.start_min+r.duration>?)",id,code,opened,now.date,now.minute,duration,reservationId,tableId,reservationId,reservationId,now.date,now.minute,now.minute,now.date,reservationId,reservationId,now.minute+duration,now.minute);
  if(result.meta.changes){await run(db,'UPDATE gastro_service_sessions SET assigned_to=? WHERE id=?',staff.id,id);await run(db,'DELETE FROM gastro_pin_attempts WHERE token=(SELECT qr_token FROM gastro_tables WHERE id=?)',tableId)}
  if(!result.meta.changes)return error('La mesa está ocupada, inactiva o tiene una reserva incompatible. Selecciona la reserva que corresponde.',409);
  return json({session:sessionDto(await first(db,sessionSelect+' WHERE s.id=?',id))},201)
 }
 if(path==='/api/dine'&&method==='GET'){
  const token=url.searchParams.get('token');if(!token||!/^[a-f0-9]{32}$/.test(token))return error('QR inválido.',404);
  const t=await first(db,'SELECT * FROM gastro_tables WHERE qr_token=?',token);if(!t)return error('No encontramos esa mesa.',404);
  const s=await first(db,"SELECT status FROM gastro_service_sessions WHERE table_id=? AND status IN ('Abierta','Cuenta solicitada')",t.id);
  return json({table:tableDto(t),status:s?.status||'Sin servicio',items:(await all(db,'SELECT * FROM gastro_menu WHERE active=1 ORDER BY id')).map(menuDto)})
 }
 if(path==='/api/dine/enter'&&method==='POST'){const b=await parse(request),s=await guestSession(db,b);if(!s)return error('Código incorrecto o mesa sin servicio activo.',403);return json({session:await sessionData(db,s,true)})}
 if(path==='/api/dine/order'&&method==='POST'){
  const b=await parse(request),s=await guestSession(db,b);if(!s||s.id!==b.sessionId)return error('Servicio no disponible. Solicita un código nuevo al personal.',403);
  return placeOrder(db,b,s);
 }
 if(path==='/api/service/manual'&&method==='POST'){const b=await parse(request),s=await first(db,sessionSelect+' WHERE s.id=?',b.sessionId);if(!s||s.status!=='Abierta')return error('Mesa no abierta.',409);return placeOrder(db,b,s)}
 if(path==='/api/service/assign'&&method==='POST'){const b=await parse(request);if(!await first(db,"SELECT id FROM gastro_staff WHERE id=? AND active=1 AND role IN ('owner','admin','manager','waiter')",b.staffId))return error('Colaborador no disponible.');const r=await run(db,"UPDATE gastro_service_sessions SET assigned_to=? WHERE id=? AND status<>'Cerrada'",b.staffId,b.sessionId);return r.meta.changes?json({ok:true}):error('Mesa cerrada.',409)}
 if(path==='/api/service/waiter'&&method==='POST'){const b=await parse(request);const r=await run(db,"UPDATE gastro_service_sessions SET waiter_requested_at=NULL WHERE id=? AND status<>'Cerrada'",b.sessionId);return r.meta.changes?json({ok:true}):error('Mesa cerrada.',409)}
 if(path==='/api/dine/waiter'&&method==='POST'){const b=await parse(request),s=await guestSession(db,b);if(!s||s.id!==b.sessionId)return error('Servicio no disponible.',403);await run(db,"UPDATE gastro_service_sessions SET waiter_requested_at=? WHERE id=? AND waiter_requested_at IS NULL AND status<>'Cerrada'",new Date().toISOString(),s.id);return json({ok:true})}
 if(path==='/api/dine/bill'&&method==='POST'){
  const b=await parse(request),s=await guestSession(db,b);if(!s||s.id!==b.sessionId)return error('Servicio no disponible.',403);
  await run(db,"UPDATE gastro_service_sessions SET status='Cuenta solicitada' WHERE id=? AND status='Abierta'",s.id);
  return json({session:await sessionData(db,await first(db,sessionSelect+' WHERE s.id=?',s.id),true)})
 }
 const orderMatch=path.match(/^\/api\/orders\/(O-[A-F0-9]{16})$/);
 if(orderMatch&&method==='PATCH'){
  const b=await parse(request),id=orderMatch[1],transitions={Recibido:['En preparación','Anulado'],'En preparación':['Listo','Anulado'],Listo:['Entregado','Anulado'],Entregado:['Anulado'],Anulado:[]};
  const o=await first(db,'SELECT status FROM gastro_orders WHERE id=?',id);if(staff.role==='waiter'&&!['Entregado','Anulado'].includes(b.status)||staff.role==='waiter'&&b.status==='Anulado'&&o?.status!=='Recibido'||staff.role==='kitchen'&&!['En preparación','Listo','Anulado'].includes(b.status)||staff.role==='kitchen'&&b.status==='Anulado'&&o?.status==='Entregado')return error('Tu rol no permite esa transición.',403);if(!o||!transitions[o.status]?.includes(b.status))return error('Transición de pedido inválida.',409);
  const r=await run(db,"UPDATE gastro_orders SET status=? WHERE id=? AND status=? AND EXISTS(SELECT 1 FROM gastro_service_sessions s WHERE s.id=gastro_orders.session_id AND s.status<>'Cerrada')",b.status,id,o.status);return r.meta.changes?json({ok:true}):error('Pedido ya actualizado o cuenta cerrada.',409)
 }
 const svcMatch=path.match(/^\/api\/service\/(S-[A-F0-9]{16})$/);
 if(svcMatch&&method==='PATCH'){
  const b=await parse(request),id=svcMatch[1];
  if(b.action==='reopen'){const r=await run(db,"UPDATE gastro_service_sessions SET status='Abierta' WHERE id=? AND status='Cuenta solicitada'",id);return r.meta.changes?json({ok:true}):error('No se puede reabrir.',409)}
  if(b.action==='bill'){const r=await run(db,"UPDATE gastro_service_sessions SET status='Cuenta solicitada' WHERE id=? AND status='Abierta'",id);return r.meta.changes?json({ok:true}):error('La mesa no está abierta.',409)}
  if(b.action==='close'){
   if(!CASH_ROLES.includes(staff.role))return error('Solo caja o gerencia puede cerrar cuentas.',403);
   const s=await first(db,'SELECT * FROM gastro_service_sessions WHERE id=?',id);if(!s||s.status==='Cerrada')return error('La cuenta ya está cerrada.',409); const data=await sessionData(db,await first(db,sessionSelect+' WHERE s.id=?',id),true);if(data.total>0)return error('Registra la liquidación en Caja para cerrar cuentas con consumo.',409);
   const bill=uid('C-'),closed=new Date().toISOString();
   const r=await run(db,"UPDATE gastro_service_sessions SET status='Cerrada',closed_at=?,bill_number=? WHERE id=? AND status<>'Cerrada' AND NOT EXISTS(SELECT 1 FROM gastro_orders o WHERE o.session_id=gastro_service_sessions.id AND o.status NOT IN ('Entregado','Anulado'))",closed,bill,id);
   if(!r.meta.changes)return error('Entrega o anula todos los pedidos pendientes antes de cerrar la cuenta.',409);
   if(s.reservation_id)await run(db,"UPDATE gastro_reservations SET status='Completada' WHERE id=? AND status IN ('Pendiente','Confirmada')",s.reservation_id);
   return json({ok:true,billNumber:bill})
  }
  return error('Acción inválida.');
 }
 return error('Ruta no encontrada.',404);
}
async function placeOrder(db,b,s){
  const note=typeof b.note==='string'?b.note.trim():'';
  if(typeof b.id!=='string'||!/^O-[A-F0-9]{16}$/.test(b.id)||!Array.isArray(b.items)||!b.items.length||b.items.length>20||note.length>180||new Set(b.items.map(x=>x?.id)).size!==b.items.length||!b.items.every(x=>x&&typeof x.id==='string'&&isInt(x.qty,1,20)&&isInt(x.price,1000,9999999)))return error('Pedido inválido.');
  const hash=JSON.stringify({id:s.id,items:b.items.map(x=>[x.id,x.qty,x.price]).sort(),note});
  const existing=await first(db,'SELECT * FROM gastro_orders WHERE id=?',b.id);
  if(existing){if(existing.session_id===s.id&&existing.request_hash===hash)return json({session:await sessionData(db,s,true)});return error('Identificador de pedido en uso.',409)}
  if(s.status!=='Abierta')return error('La cuenta fue solicitada. Pide al personal reabrir el servicio.',409);
  try{
   // The order and immutable price snapshots are a D1 atomic batch. A closed session
   // or a changed/unavailable dish makes a line insert fail and rolls back the batch.
   const stmts=[db.prepare("INSERT INTO gastro_orders(id,session_id,status,note,created_at,request_hash) SELECT ?,id,'Recibido',?,?,? FROM gastro_service_sessions WHERE id=? AND status='Abierta'").bind(b.id,note,new Date().toISOString(),hash,s.id)];
   for(const i of b.items)stmts.push(db.prepare("INSERT INTO gastro_order_items(order_id,menu_id,name,price,qty) VALUES ((SELECT id FROM gastro_orders WHERE id=? AND session_id=?),?,(SELECT name FROM gastro_menu WHERE id=? AND active=1 AND price=?),(SELECT price FROM gastro_menu WHERE id=? AND active=1 AND price=?),?)").bind(b.id,s.id,i.id,i.id,i.price,i.id,i.price,i.qty));
   await db.batch(stmts);
  }catch{const existing=await first(db,'SELECT * FROM gastro_orders WHERE id=?',b.id);if(!existing||existing.request_hash!==hash||existing.session_id!==s.id)return error('Algún plato cambió de precio, se agotó o la mesa cerró. Actualiza la carta y comprueba el inventario antes de volver a enviar.',409)}
  return json({session:await sessionData(db,await first(db,sessionSelect+' WHERE s.id=?',s.id),true)},201);
}

const ROLE_TABS={owner:['overview','reservations','tables','service','kitchen','bills','catalog','team','cash','inventory','management','marketing','intelligence'],admin:['overview','reservations','tables','service','kitchen','bills','catalog','cash','inventory','management','marketing','intelligence'],manager:['overview','reservations','tables','service','kitchen','bills','catalog','cash','inventory','management','marketing','intelligence'],waiter:['reservations','service'],kitchen:['kitchen'],cashier:['bills','cash'],marketing:['marketing']};
const STAFF_ROLES=['admin','manager','waiter','kitchen','cashier','marketing'];
const MANAGERS=['owner','admin','manager'], CASH_ROLES=[...MANAGERS,'cashier'], FLOOR_ROLES=[...MANAGERS,'waiter'], ORDER_ROLES=[...MANAGERS,'kitchen','waiter'];
const str=(v,max=100)=>typeof v==='string'?v.trim().slice(0,max):'';
const emailOk=e=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)&&e.length<=254;
const stamp=()=>new Date().toISOString();
const intMoney=n=>isInt(n,0,999999999);
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
async function staffIdentity(request,db,{bootstrap=false}={}){
 const userId=request.headers.get('oai-authenticated-user-id'),email=str(request.headers.get('oai-authenticated-user-email'),254).toLowerCase();
 if(!userId)return null;
 let row=await first(db,'SELECT * FROM gastro_staff WHERE user_id=?',userId);
 if(row)return row.active?row:null;
 // Owner-only Sites gateway was verified on deployment. Once bound, owner cannot
 // be reassigned; never widen the Site audience before this first binding.
 if(bootstrap&&!(await first(db,"SELECT id FROM gastro_staff WHERE role='owner'"))){
  await run(db,"INSERT OR IGNORE INTO gastro_staff(id,email,user_id,name,role) VALUES(?,?,?,?, 'owner')",uid('U-'),emailOk(email)?email:'owner@site.local',userId,'Propietario');
  row=await first(db,'SELECT * FROM gastro_staff WHERE user_id=?',userId);
  if(row)return row.active?row:null;
 }
 if(emailOk(email)){
  await run(db,"UPDATE gastro_staff SET user_id=? WHERE email=? AND user_id IS NULL AND active=1 AND role<>'owner'",userId,email);
  row=await first(db,'SELECT * FROM gastro_staff WHERE user_id=?',userId);
 }
 return row?.active?row:null;
}
function allowedFor(path,method,url){
 if(path==='/api/auth/me'&&method==='GET')return null;
 if(path==='/api/availability'&&method==='GET'||path==='/api/reservations'&&method==='POST'||path==='/api/menu'&&method==='GET'&&url.searchParams.get('manage')!=='1'||path.startsWith('/api/dine'))return null;
 if(path.startsWith('/api/team'))return ['owner'];
 if(path.startsWith('/api/cash'))return CASH_ROLES;
 if(path.startsWith('/api/inventory'))return MANAGERS;
 if(path.startsWith('/api/management')||path.startsWith('/api/intelligence'))return MANAGERS;
 if(path.startsWith('/api/marketing'))return [...MANAGERS,'marketing'];
 if(path==='/api/state')return FLOOR_ROLES;
 if(path==='/api/service'&&method==='GET')return [...FLOOR_ROLES,'kitchen','cashier'];
 if(path==='/api/service/open'||path.startsWith('/api/service/assign')||path.startsWith('/api/service/manual')||path.startsWith('/api/service/waiter'))return FLOOR_ROLES;
 if(path.startsWith('/api/service/'))return [...FLOOR_ROLES,'cashier'];
 if(path.startsWith('/api/orders/'))return ORDER_ROLES;
 if(path.startsWith('/api/reservations/'))return FLOOR_ROLES;
 if(path.startsWith('/api/menu')||path.startsWith('/api/tables')||path.startsWith('/api/settings'))return MANAGERS;
 return ['owner']; // unknown API paths default deny
}
function publicStaff(s){return s?{id:s.id,name:s.name,role:s.role,tabs:ROLE_TABS[s.role]||[]}:null}
async function pinAllowed(db,token){
 if(typeof token!=='string'||!/^[a-f0-9]{32}$/.test(token))return false;
 const table=await first(db,'SELECT id FROM gastro_tables WHERE qr_token=?',token);if(!table)return false;
 const now=Date.now(),window=300000;
 // Limit failed attempts in a table QR window. Valid polling does not consume attempts.
 const old=await first(db,'SELECT * FROM gastro_pin_attempts WHERE token=?',token);
 return !old||old.window_start<now-window||old.count<10;
}
async function pinFailure(db,token){const now=Date.now();await run(db,"INSERT INTO gastro_pin_attempts(token,count,window_start) SELECT ?,1,? WHERE EXISTS(SELECT 1 FROM gastro_tables WHERE qr_token=?) ON CONFLICT(token) DO UPDATE SET count=CASE WHEN window_start<? THEN 1 ELSE count+1 END,window_start=CASE WHEN window_start<? THEN excluded.window_start ELSE window_start END",token,now,token,now-300000,now-300000)}
async function audit(db,staff,action,entity){if(staff)await run(db,'INSERT INTO gastro_audit(staff_id,action,entity) VALUES(?,?,?)',staff.id,action,entity)}
async function opsApi(request,db,url,now,staff){
 const path=url.pathname,method=request.method,b=method==='GET'?null:await parse(request);
 if(path==='/api/team'&&method==='GET'){
  const rows=await all(db,'SELECT id,email,name,role,active,user_id IS NOT NULL AS linked,created_at FROM gastro_staff ORDER BY role,name');
  const logs=await all(db,'SELECT a.action,a.entity,a.at,s.name FROM gastro_audit a LEFT JOIN gastro_staff s ON s.id=a.staff_id ORDER BY a.id DESC LIMIT 60');
  return json({staff:rows,logs,roles:STAFF_ROLES})
 }
 if(path==='/api/team'&&method==='POST'){
  const email=str(b.email,254).toLowerCase(),name=str(b.name,80);if(!emailOk(email)||!name||!STAFF_ROLES.includes(b.role))return error('Nombre, correo de inicio de sesión y rol válidos requeridos.');
  if(await first(db,'SELECT id FROM gastro_staff WHERE email=?',email))return error('El correo ya está registrado.',409);
  await run(db,'INSERT INTO gastro_staff(id,email,name,role) VALUES(?,?,?,?)',uid('U-'),email,name,b.role);return json({ok:true},201)
 }
 if(path.startsWith('/api/team/')&&method==='PATCH'){
  const id=path.split('/').pop(),name=str(b.name,80);if(!name||!STAFF_ROLES.includes(b.role)||typeof b.active!=='boolean')return error('Datos de colaborador inválidos.');
  const r=await run(db,"UPDATE gastro_staff SET name=?,role=?,active=? WHERE id=? AND role<>'owner'",name,b.role,b.active?1:0,id);return r.meta.changes?json({ok:true}):error('No se puede cambiar el propietario.',409)
 }
 if(path==='/api/inventory'&&method==='GET'){
  const [ingredients,suppliers,recipes,menu,moves]=await Promise.all([all(db,'SELECT * FROM gastro_ingredients ORDER BY name'),all(db,'SELECT * FROM gastro_suppliers ORDER BY name'),all(db,'SELECT r.*,i.name,i.unit,i.unit_cost,i.qty AS stock FROM gastro_recipes r JOIN gastro_ingredients i ON i.id=r.ingredient_id ORDER BY i.name'),all(db,'SELECT * FROM gastro_menu ORDER BY name'),all(db,'SELECT m.*,i.name,i.unit,p.name AS supplier FROM gastro_stock_moves m JOIN gastro_ingredients i ON i.id=m.ingredient_id LEFT JOIN gastro_suppliers p ON p.id=m.supplier_id ORDER BY m.at DESC,m.rowid DESC LIMIT 150')]);
  return json({ingredients,suppliers,recipes,menu,moves})
 }
 if(path==='/api/inventory/ingredient'&&method==='POST'){
  const name=str(b.name,80);if(!name||!['g','ml','ud'].includes(b.unit)||!isInt(b.minQty,0,100000000)||!intMoney(b.unitCost))return error('Ingrediente inválido.');
  if(await first(db,'SELECT id FROM gastro_ingredients WHERE name=?',name))return error('Ya existe un ingrediente con ese nombre.',409);
  await run(db,'INSERT INTO gastro_ingredients(id,name,unit,min_qty,unit_cost) VALUES(?,?,?,?,?)',uid('I-'),name,b.unit,b.minQty,b.unitCost);return json({ok:true},201)
 }
 if(path.startsWith('/api/inventory/ingredient/')&&method==='PATCH'){
  const id=path.split('/').pop(),name=str(b.name,80);if(!name||!isInt(b.minQty,0,100000000)||typeof b.active!=='boolean')return error('Datos inválidos.');
  if(!b.active&&await first(db,'SELECT menu_id FROM gastro_recipes WHERE ingredient_id=? LIMIT 1',id))return error('Elimina el ingrediente de las recetas antes de desactivarlo.',409);
  const r=await run(db,'UPDATE gastro_ingredients SET name=?,min_qty=?,active=? WHERE id=?',name,b.minQty,b.active?1:0,id);return r.meta.changes?json({ok:true}):error('Ingrediente no encontrado.',404)
 }
 if(path==='/api/inventory/supplier'&&method==='POST'){
  const name=str(b.name,80),reference=str(b.reference,160);if(!name)return error('Nombre requerido.');if(await first(db,'SELECT id FROM gastro_suppliers WHERE name=?',name))return error('Proveedor existente.',409);
  await run(db,'INSERT INTO gastro_suppliers(id,name,reference) VALUES(?,?,?)',uid('V-'),name,reference);return json({ok:true},201)
 }
 if(path==='/api/inventory/move'&&method==='POST'){
  const id=str(b.ingredientId),supplier=b.supplierId||null,note=str(b.note,160),qty=b.delta,kind=b.kind;
  if(!['Entrada','Ajuste','Merma'].includes(kind)||!isInt(qty,-100000000,100000000)||qty===0||kind==='Entrada'&&qty<1||kind==='Merma'&&qty>0||!note)return error('Movimiento inválido. Incluye motivo.');
  const i=await first(db,'SELECT * FROM gastro_ingredients WHERE id=? AND active=1',id);if(!i)return error('Ingrediente no disponible.',404);
  if(kind==='Entrada'&&!intMoney(b.unitCost))return error('Costo unitario requerido.');
  if(supplier&&!await first(db,'SELECT id FROM gastro_suppliers WHERE id=? AND active=1',supplier))return error('Proveedor inválido.');
  try{await run(db,'INSERT INTO gastro_stock_moves(id,ingredient_id,delta,unit_cost,kind,supplier_id,note,staff_id) VALUES(?,?,?,?,?,?,?,?)',uid('M-'),id,qty,kind==='Entrada'?b.unitCost:i.unit_cost,kind,supplier,note,staff.id)}catch{return error('El movimiento dejaría un saldo negativo o no es válido.',409)}
  return json({ok:true},201)
 }
 if(path==='/api/inventory/recipe'&&method==='POST'){
  const menuId=str(b.menuId),ingredientId=str(b.ingredientId);if(!isInt(b.qty,0,100000000))return error('Cantidad inválida.');
  if(!await first(db,'SELECT id FROM gastro_menu WHERE id=?',menuId)||!await first(db,'SELECT id FROM gastro_ingredients WHERE id=? AND active=1',ingredientId))return error('Plato o ingrediente no encontrado.');
  if(b.qty===0)await run(db,'DELETE FROM gastro_recipes WHERE menu_id=? AND ingredient_id=?',menuId,ingredientId);
  else await run(db,'INSERT INTO gastro_recipes(menu_id,ingredient_id,qty) VALUES(?,?,?) ON CONFLICT(menu_id,ingredient_id) DO UPDATE SET qty=excluded.qty',menuId,ingredientId,b.qty);
  return json({ok:true})
 }
 if(path==='/api/cash'&&method==='GET'){
  const [shifts,settlements,moves,members,promos,sessions]=await Promise.all([all(db,'SELECT sh.*,st.name AS staff FROM gastro_shifts sh JOIN gastro_staff st ON st.id=sh.staff_id ORDER BY sh.opened_at DESC LIMIT 50'),all(db,'SELECT g.*,s.bill_number,t.label,t.id AS table_id FROM gastro_settlements g JOIN gastro_service_sessions s ON s.id=g.session_id JOIN gastro_tables t ON t.id=s.table_id ORDER BY g.at DESC LIMIT 250'),all(db,'SELECT * FROM gastro_cash_moves ORDER BY at DESC LIMIT 250'),all(db,'SELECT id,alias,points FROM gastro_members WHERE consent=1 ORDER BY alias'),all(db,'SELECT * FROM gastro_promos WHERE active=1 AND starts<=? AND ends>=? ORDER BY code',now.date,now.date),all(db,sessionSelect+" WHERE s.status<>'Cerrada' ORDER BY s.opened_at")]);
  const payments=await all(db,'SELECT p.*,s.session_id,s.shift_id FROM gastro_payments p JOIN gastro_settlements s ON s.id=p.settlement_id ORDER BY s.at DESC LIMIT 1000');
  const live=await Promise.all(sessions.map(s=>sessionData(db,s,true)));
  const active=shifts.find(s=>!s.closed_at);let summary=null;
  if(active){summary=await shiftSummary(db,active.id);}
  return json({shifts,settlements,moves,payments,members,promos,sessions:live,summary,today:now.date,manualDiscount:MANAGERS.includes(staff.role)})
 }
 if(path==='/api/cash/receipt'&&method==='GET'){
  const id=url.searchParams.get('id');const settlement=await first(db,'SELECT g.*,s.bill_number FROM gastro_settlements g JOIN gastro_service_sessions s ON s.id=g.session_id WHERE g.id=?',id);if(!settlement)return error('Cuenta no encontrada.',404);
  const session=await first(db,sessionSelect+' WHERE s.id=?',settlement.session_id);return json({settlement,session:await sessionData(db,session,true),payments:await all(db,'SELECT method,amount FROM gastro_payments WHERE settlement_id=?',id)})
 }
 if(path==='/api/cash/open'&&method==='POST'){
  if(!intMoney(b.opening))return error('Monto de apertura inválido.');
  try{await run(db,'INSERT INTO gastro_shifts(id,staff_id,opening,opened_at) VALUES(?,?,?,?)',uid('J-'),staff.id,b.opening,stamp());return json({ok:true},201)}catch{return error('Ya hay un turno de caja abierto.',409)}
 }
 if(path==='/api/cash/move'&&method==='POST'){
  const note=str(b.note,160);if(!['Ingreso','Egreso'].includes(b.kind)||!isInt(b.amount,1,999999999)||!note)return error('Monto y motivo requeridos.');
  const s=await first(db,'SELECT id FROM gastro_shifts WHERE closed_at IS NULL');if(!s)return error('Abre un turno primero.',409);
  try{await run(db,'INSERT INTO gastro_cash_moves(id,shift_id,staff_id,kind,amount,note,at) VALUES(?,?,?,?,?,?,?)',uid('X-'),s.id,staff.id,b.kind,b.amount,note,stamp());return json({ok:true},201)}catch{return error('Turno cerrado.',409)}
 }
 if(path==='/api/cash/close'&&method==='POST'){
  if(!intMoney(b.counted))return error('Saldo contado inválido.');
  const sh=await first(db,'SELECT id FROM gastro_shifts WHERE closed_at IS NULL');if(!sh||sh.id!==b.shiftId)return error('El turno ya no está abierto.',409);
  // Calculate expected and close in one SQL statement, using latest persisted ledger.
  const amt="opening+COALESCE((SELECT SUM(p.amount) FROM gastro_payments p JOIN gastro_settlements g ON g.id=p.settlement_id WHERE g.shift_id=gastro_shifts.id AND p.method='Efectivo'),0)+COALESCE((SELECT SUM(CASE WHEN kind='Ingreso' THEN amount ELSE -amount END) FROM gastro_cash_moves WHERE shift_id=gastro_shifts.id),0)";
  const r=await run(db,"UPDATE gastro_shifts SET counted=?,expected="+amt+",difference=?-("+amt+"),closed_at=? WHERE id=? AND closed_at IS NULL",b.counted,b.counted,stamp(),sh.id);
  return r.meta.changes?json({ok:true}):error('El turno ya cerró.',409)
 }
 if(path==='/api/cash/settle'&&method==='POST')return settleSession(db,b,staff,now);
 if(path==='/api/management'&&method==='GET')return managementReport(db,url,now);
 if(path==='/api/marketing'&&method==='GET'){
  const members=await all(db,"SELECT m.*,COUNT(s.id) AS visits,COALESCE(SUM(s.gross-s.discount),0) AS spend,MAX(s.at) AS last_visit FROM gastro_members m LEFT JOIN gastro_settlements s ON s.member_id=m.id GROUP BY m.id ORDER BY m.created_at DESC");
  return json({members,campaigns:await all(db,'SELECT * FROM gastro_campaigns ORDER BY scheduled_date DESC'),promos:await all(db,'SELECT * FROM gastro_promos ORDER BY starts DESC'),today:now.date})
 }
 if(path==='/api/marketing/member'&&method==='POST'){
  const alias=str(b.alias,80);if(!alias||b.consent!==true)return error('Alias ficticio y consentimiento de prueba requeridos.');
  await run(db,'INSERT INTO gastro_members(id,alias,consent) VALUES(?,?,1)',uid('L-'),alias);return json({ok:true},201)
 }
 if(path.startsWith('/api/marketing/member/')&&method==='PATCH'){
  if(typeof b.consent!=='boolean')return error('Estado inválido.');
  const r=await run(db,'UPDATE gastro_members SET consent=? WHERE id=?',b.consent?1:0,path.split('/').pop());return r.meta.changes?json({ok:true}):error('Miembro no encontrado.',404)
 }
 if(path==='/api/marketing/campaign'&&method==='POST'||path.startsWith('/api/marketing/campaign/')&&method==='PATCH'){
  const title=str(b.title,100),content=str(b.content,1500);
  if(!title||!content||!['Instagram','WhatsApp','Email','En el local','Otro'].includes(b.channel)||!['Todos','Frecuentes','Nuevos','Inactivos'].includes(b.segment)||!isDate(b.date)||!['Borrador','Planificada','Archivada'].includes(b.status))return error('Datos de campaña inválidos.');
  if(method==='POST')await run(db,'INSERT INTO gastro_campaigns(id,title,channel,segment,scheduled_date,content,status) VALUES(?,?,?,?,?,?,?)',uid('K-'),title,b.channel,b.segment,b.date,content,b.status);
  else if(!(await run(db,'UPDATE gastro_campaigns SET title=?,channel=?,segment=?,scheduled_date=?,content=?,status=? WHERE id=?',title,b.channel,b.segment,b.date,content,b.status,path.split('/').pop())).meta.changes)return error('Campaña no encontrada.',404);
  return json({ok:true})
 }
 if(path==='/api/marketing/promo'&&method==='POST'||path.startsWith('/api/marketing/promo/')&&method==='PATCH'){
  const code=str(b.code,24).toUpperCase(),name=str(b.name,100);if(!/^[A-Z0-9_-]{3,24}$/.test(code)||!name||!isInt(b.percent,1,50)||!isDate(b.starts)||!isDate(b.ends)||b.ends<b.starts||typeof b.active!=='boolean')return error('Datos de promoción inválidos.');
  try{if(method==='POST')await run(db,'INSERT INTO gastro_promos(id,code,name,percent,starts,ends,active) VALUES(?,?,?,?,?,?,?)',uid('D-'),code,name,b.percent,b.starts,b.ends,b.active?1:0);else if(!(await run(db,'UPDATE gastro_promos SET code=?,name=?,percent=?,starts=?,ends=?,active=? WHERE id=?',code,name,b.percent,b.starts,b.ends,b.active?1:0,path.split('/').pop())).meta.changes)return error('Promoción no encontrada.',404)}catch{return error('El código ya existe o no se puede modificar.',409)}
  return json({ok:true})
 }
 return error('Ruta no encontrada.',404);
}
async function shiftSummary(db,id){
 return first(db,"SELECT sh.*,COALESCE((SELECT SUM(total) FROM gastro_settlements WHERE shift_id=sh.id),0) AS collected,COALESCE((SELECT SUM(gross-discount) FROM gastro_settlements WHERE shift_id=sh.id),0) AS net_sales,COALESCE((SELECT SUM(tip) FROM gastro_settlements WHERE shift_id=sh.id),0) AS tips,COALESCE((SELECT SUM(p.amount) FROM gastro_payments p JOIN gastro_settlements g ON g.id=p.settlement_id WHERE g.shift_id=sh.id AND p.method='Efectivo'),0) AS cash_sales,COALESCE((SELECT SUM(CASE WHEN kind='Ingreso' THEN amount ELSE -amount END) FROM gastro_cash_moves WHERE shift_id=sh.id),0) AS net_moves FROM gastro_shifts sh WHERE id=?",id)
}
async function settleSession(db,b,staff,now){
 const id=str(b.id,30),sessionId=str(b.sessionId,30),shiftId=str(b.shiftId,30);
 if(!/^F-[A-F0-9]{16}$/.test(id)||!/^S-[A-F0-9]{16}$/.test(sessionId)||!intMoney(b.discount)||!intMoney(b.tip)||!Array.isArray(b.payments)||b.payments.length>12||!b.payments.every(p=>p&&['Efectivo','Tarjeta','Transferencia','Otro'].includes(p.method)&&isInt(p.amount,1,999999999)))return error('Datos de liquidación inválidos.');
 const old=await first(db,'SELECT * FROM gastro_settlements WHERE id=? AND session_id=?',id,sessionId);if(old)return json({ok:true,settlement:old,repeated:true});
 const s=await first(db,sessionSelect+' WHERE s.id=?',sessionId);if(!s||s.status==='Cerrada')return error('La cuenta ya se cerró.',409);
 const data=await sessionData(db,s,true);if(data.orders.some(o=>!['Entregado','Anulado'].includes(o.status)))return error('Entrega o anula los pedidos pendientes.',409);
 const gross=data.total;let discount=b.discount,promo=null;
 if(b.promoId){promo=await first(db,'SELECT * FROM gastro_promos WHERE id=? AND active=1 AND starts<=? AND ends>=?',b.promoId,now.date,now.date);if(!promo)return error('Promoción vencida o inactiva.',409);discount=Math.floor(gross*promo.percent/100);if(b.discount!==discount)return error('El descuento debe coincidir con el cupón.',409)}
 else if(discount&&!MANAGERS.includes(staff.role))return error('El descuento manual requiere autorización de gerencia.',403);
 const total=gross-discount+b.tip;if(discount>gross||!intMoney(total)||b.payments.reduce((n,p)=>n+p.amount,0)!==total)return error('Los pagos deben sumar exactamente el total.');
 let member=null;if(b.memberId){member=await first(db,'SELECT * FROM gastro_members WHERE id=? AND consent=1',b.memberId);if(!member)return error('Miembro no disponible.',409)}
 const earned=member?Math.floor((gross-discount)/1000):0,at=stamp(),bill=uid('C-');
 try{
 const stmts=[stmt(db,'INSERT INTO gastro_settlements(id,session_id,shift_id,staff_id,gross,discount,tip,total,promo_id,member_id,earned,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,sessionId,shiftId,staff.id,gross,discount,b.tip,total,promo?.id??null,member?.id??null,earned,at),...b.payments.map(p=>stmt(db,'INSERT INTO gastro_payments(id,settlement_id,method,amount) VALUES(?,?,?,?)',uid('Y-'),id,p.method,p.amount)),stmt(db,"UPDATE gastro_service_sessions SET status='Cerrada',closed_at=?,bill_number=? WHERE id=? AND status<>'Cerrada'",at,bill,sessionId)];
 if(s.reservation_id)stmts.push(stmt(db,"UPDATE gastro_reservations SET status='Completada' WHERE id=? AND status IN ('Pendiente','Confirmada')",s.reservation_id));
 await db.batch(stmts);
 }catch{const retry=await first(db,'SELECT * FROM gastro_settlements WHERE id=? AND session_id=?',id,sessionId);if(retry)return json({ok:true,settlement:retry,repeated:true});return error('Cambió la cuenta, el turno o la disponibilidad. Actualiza antes de volver a liquidar.',409)}
 return json({ok:true,settlement:await first(db,'SELECT * FROM gastro_settlements WHERE id=?',id),billNumber:bill},201)
}
async function managementReport(db,url,now){
 const period=Number(url.searchParams.get('days')||7);if(![7,30,90].includes(period))return error('Periodo inválido.');
 const start=plusDays(now.date,-period+1),from=start+'T05:00:00.000Z',to=plusDays(now.date,1)+'T05:00:00.000Z';
 const [sales,products,methods,costs,res,stock,service,expenses]=await Promise.all([
 all(db,"SELECT date(datetime(at,'-5 hours')) AS day,COUNT(*) AS tickets,SUM(gross) AS gross,SUM(discount) AS discount,SUM(gross-discount) AS sales,SUM(tip) AS tips,SUM(total) AS collected FROM gastro_settlements WHERE at>=? AND at<? GROUP BY day ORDER BY day",from,to),
 all(db,"SELECT i.menu_id,i.name,SUM(i.qty) AS qty,SUM(i.price*i.qty) AS gross FROM gastro_order_items i JOIN gastro_orders o ON o.id=i.order_id JOIN gastro_settlements s ON s.session_id=o.session_id WHERE o.status='Entregado' AND s.at>=? AND s.at<? GROUP BY i.menu_id,i.name ORDER BY gross DESC LIMIT 20",from,to),
 all(db,"SELECT p.method,SUM(p.amount) AS value FROM gastro_payments p JOIN gastro_settlements s ON s.id=p.settlement_id WHERE s.at>=? AND s.at<? GROUP BY p.method",from,to),
 first(db,"SELECT COALESCE(SUM(-m.delta*m.unit_cost),0) AS cost FROM gastro_stock_moves m JOIN gastro_orders o ON o.id=m.order_id JOIN gastro_settlements s ON s.session_id=o.session_id WHERE s.at>=? AND s.at<? AND m.kind IN ('Consumo','Devolución')",from,to),
 first(db,"SELECT COUNT(*) AS reservations,COALESCE(SUM(guests),0) AS guests FROM gastro_reservations WHERE date>=? AND date<=? AND status<>'Cancelada'",start,now.date),
 first(db,'SELECT COUNT(*) AS ingredients,COALESCE(SUM(CASE WHEN qty<=min_qty THEN 1 ELSE 0 END),0) AS low,COALESCE(SUM(qty*unit_cost),0) AS value FROM gastro_ingredients WHERE active=1'),
 first(db,"SELECT (SELECT COUNT(*) FROM gastro_tables WHERE active=1) AS tables,(SELECT COUNT(*) FROM gastro_service_sessions WHERE status<>'Cerrada') AS occupied,(SELECT COUNT(*) FROM gastro_orders WHERE status IN ('Recibido','En preparación','Listo')) AS pending"),
 first(db,"SELECT COALESCE(SUM(CASE WHEN kind='Egreso' THEN amount ELSE 0 END),0) AS expenses,COALESCE(SUM(CASE WHEN kind='Ingreso' THEN amount ELSE 0 END),0) AS other_income FROM gastro_cash_moves WHERE at>=? AND at<?",from,to)
 ]);
 const coverage=await first(db,"SELECT COUNT(*) AS lines,COALESCE(SUM(CASE WHEN EXISTS(SELECT 1 FROM gastro_stock_moves m WHERE m.line_id=i.id AND m.kind='Consumo') THEN 1 ELSE 0 END),0) AS costed FROM gastro_order_items i JOIN gastro_orders o ON o.id=i.order_id JOIN gastro_settlements s ON s.session_id=o.session_id WHERE s.at>=? AND s.at<? AND o.status='Entregado'",from,to);
 return json({start,end:now.date,period,sales,products,methods,costs,res,stock,service,expenses,coverage})
}

const INTEL_VERSION='1.0';
const intelMoney=n=>new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:0}).format(Math.round(n||0));
const intelNum=n=>new Intl.NumberFormat('es-CO',{maximumFractionDigits:1}).format(n||0);
const intelPct=n=>intelNum(n)+'%';
const minAge=(value,ms)=>Math.max(0,Math.floor((ms-Date.parse(value))/60000));
const businessDate=iso=>new Date(Date.parse(iso)-5*3600000).toISOString().slice(0,10);
const intelDate=d=>d+'T05:00:00.000Z';
const weekdays=['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
const sumRows=(rows,key)=>rows.reduce((n,x)=>n+Number(x[key]||0),0);
const between=(x,a,b)=>x>=a&&x<=b;
function intelWindow(today,period){return {start:plusDays(today,-period),end:plusDays(today,-1),previousStart:plusDays(today,-2*period),previousEnd:plusDays(today,-period-1)}}
function evaluateIntelligence(data,today,period,ms=Date.now()){
 const range=intelWindow(today,period),signals=[],coverage=[];
 const add=(key,category,severity,title,evidence,action,rule,route,signature)=>signals.push({key,category,severity,title,evidence,action,rule,route,signature});
 const current=data.sales.filter(s=>between(s.day,range.start,range.end)),previous=data.sales.filter(s=>between(s.day,range.previousStart,range.previousEnd)),td=data.sales.find(x=>x.day===today)||{sales:0,tickets:0,tips:0,discount:0};
 const cur=sumRows(current,'sales'),prev=sumRows(previous,'sales'),ct=sumRows(current,'tickets'),pt=sumRows(previous,'tickets'),delta=prev>0?(cur-prev)/prev*100:null,comparable=ct>=5&&pt>=5&&prev>0;
 coverage.push({category:'Ventas',status:comparable?'Listo':'Sin muestra suficiente',detail:ct+' cuentas en el periodo / '+pt+' en el periodo anterior; mínimo 5 en cada uno.'});
 if(comparable&&delta<=-15)add('sales-decline','Ventas','attention','Caída en ventas netas',intelMoney(cur)+' frente a '+intelMoney(prev)+' ('+intelPct(delta)+'). '+ct+' frente a '+pt+' cuentas liquidadas.','Revisar el número de visitas, ticket promedio, días cerrados y promociones antes de atribuir una causa.','Variación ≤ −15% en periodos completos y comparables; al menos 5 cuentas en ambos.','management',[range.start,cur,prev,ct,pt]);
 if(comparable&&delta>=15)add('sales-growth','Ventas','opportunity','Crecimiento en ventas netas',intelMoney(cur)+' frente a '+intelMoney(prev)+' (+'+intelPct(delta)+').','Identificar qué productos, horarios y acciones pudieron contribuir; no asumir causalidad.','Variación ≥ 15% en periodos completos; al menos 5 cuentas en ambos.','management',[range.start,cur,prev,ct,pt]);
 if(comparable&&ct>0&&pt>0&&(cur/ct)<(prev/pt)*.85)add('ticket-decline','Ventas','attention','Menor ticket promedio',intelMoney(cur/ct)+' frente a '+intelMoney(prev/pt)+' por cuenta.','Revisar mezcla de productos, descuentos y opciones complementarias.','Ticket medio baja más de 15%; periodos de la misma duración con al menos 5 cuentas.','management',[range.start,cur,prev,ct,pt]);
 const best=data.products[0];if(ct>=5&&best&&best.qty>=5){add('best-seller','Ventas','opportunity','Producto de mayor ingreso bruto',best.name+': '+intelNum(best.qty)+' unidades, '+intelMoney(best.gross)+' antes de descuentos.','Comprueba su costo de receta y disponibilidad; considera destacarlo en la carta.','Mayor ingreso bruto entre platos entregados y liquidados del periodo; al menos 5 unidades y 5 cuentas.','catalog',[range.start,best.menu_id,best.qty,best.gross]);}
 const incomplete=data.menu.filter(x=>!x.recipe_lines);const marginRisk=data.menu.filter(x=>x.recipe_lines&&x.cost>0&&x.cost/x.price>=.45).sort((a,b)=>b.cost/b.price-a.cost/a.price);
 coverage.push({category:'Costos',status:data.menu.length&&incomplete.length===0?'Recetas presentes':'Cobertura incompleta',detail:(data.menu.length-incomplete.length)+' de '+data.menu.length+' platos activos con al menos un ingrediente; la receta debe ser revisada manualmente.'});
 if(data.menu.length&&incomplete.length)add('missing-recipes','Costos','attention','Platos sin receta configurada',incomplete.length+' de '+data.menu.length+' platos activos no tienen ingredientes asociados. '+incomplete.slice(0,5).map(x=>x.name).join(', ')+'.','Completar recetas y costos unitarios antes de estimar márgenes o depender del descuento de existencias.','Una receta vacía no permite estimar costos ni deducir ingredientes.','inventory',incomplete.map(x=>x.id).sort());
 if(marginRisk.length)add('recipe-cost-high','Costos','attention','Costo de ingredientes elevado',marginRisk.slice(0,5).map(x=>x.name+' '+intelPct(x.cost/x.price*100)+' ('+intelMoney(x.cost)+' por porción)').join(' · ') +(marginRisk.length>5?' · y '+(marginRisk.length-5)+' más':''),'Verificar cantidades, precios de compra y precios de carta; no confundir margen de ingredientes con rentabilidad neta.','Costo de receta registrada ≥ 45% del precio de carta. Umbral operativo de referencia.','inventory',marginRisk.map(x=>[x.id,x.cost,x.price]));
 const ingredients=data.ingredients,zero=ingredients.filter(i=>i.qty===0),low=ingredients.filter(i=>i.qty>0&&i.qty<=i.min_qty);
 coverage.push({category:'Inventario',status:ingredients.length?'Registrado':'Sin inventario',detail:ingredients.length+' ingredientes activos; '+ingredients.filter(i=>i.days>=3&&i.used>0).length+' con consumo en al menos 3 días de los últimos 14 días completos.'});
 if(zero.length)add('stock-empty','Inventario','critical','Ingredientes agotados',zero.slice(0,8).map(i=>i.name+' (0 '+i.unit+')').join(' · ')+(zero.length>8?' · y '+(zero.length-8)+' más':''),'Confirmar existencias físicas, registrar entrada o ajustar la disponibilidad de platos afectados.','Cantidad registrada = 0 en ingrediente activo.','inventory',zero.map(i=>i.id).sort());
 if(low.length)add('stock-low','Inventario','attention','Existencias por debajo del mínimo',low.slice(0,8).map(i=>i.name+': '+intelNum(i.qty)+' / '+intelNum(i.min_qty)+' '+i.unit).join(' · ')+(low.length>8?' · y '+(low.length-8)+' más':''),'Revisar inventario físico y preparar una reposición autorizada.','Cantidad positiva igual o inferior al mínimo configurado.','inventory',low.map(i=>[i.id,i.qty,i.min_qty]));
 const reorder=ingredients.filter(i=>i.days>=3&&i.used>0&&i.qty>0).map(i=>({...i,rate:i.used/14,daysLeft:i.qty/(i.used/14),suggest:Math.max(0,Math.ceil((i.used/14)*7-i.qty))})).filter(i=>i.daysLeft<=3).sort((a,b)=>a.daysLeft-b.daysLeft);
 if(reorder.length)add('stock-forecast','Inventario','attention','Riesgo de faltante según consumo reciente',reorder.slice(0,6).map(i=>i.name+': '+intelNum(i.daysLeft)+' días de cobertura; referencia para llegar a 7 días: '+intelNum(i.suggest)+' '+i.unit).join(' · '),'Verificar entregas, reservas y demanda antes de comprar. La estimación no crea órdenes de compra.','Consumo neto registrado de 14 días completos dividido entre 14; mínimo 3 días con consumo; alerta si cobertura ≤ 3 días.','inventory',reorder.map(i=>[i.id,i.qty,i.used,i.days]));
 const blocked=data.menu.filter(x=>x.blocked>0);
 if(blocked.length)add('recipe-blocked','Inventario','critical','Platos sin stock para una porción',blocked.slice(0,8).map(x=>x.name+' ('+x.blocked+' ingrediente(s) insuficiente(s))').join(' · ')+(blocked.length>8?' · y '+(blocked.length-8)+' más':''),'Ocultar temporalmente estos platos si no pueden servirse y actualizar existencias.','Una cantidad de receta excede el stock de su ingrediente o el ingrediente está inactivo.','catalog',blocked.map(x=>[x.id,x.blocked]));
 const delayed=data.orders.map(o=>({...o,age:minAge(o.created_at,ms)})).filter(o=>o.age>=25).sort((a,b)=>b.age-a.age);
 const calls=data.sessions.filter(s=>s.waiter_requested_at).map(s=>({...s,waitAge:minAge(s.waiter_requested_at,ms)})).filter(s=>s.waitAge>=5).sort((a,b)=>b.waitAge-a.waitAge);
 const overdue=data.sessions.map(s=>({...s,age:minAge(s.opened_at,ms)})).filter(s=>s.age>=s.duration+15).sort((a,b)=>b.age-a.age);
 const waiting=data.sessions.filter(s=>s.status==='Cuenta solicitada');
 coverage.push({category:'Operaciones',status:'En vivo',detail:data.orders.length+' comandas pendientes; '+data.sessions.length+' mesas con servicio abierto.'});
 if(delayed.length)add('orders-delayed','Operaciones','critical','Comandas pendientes desde hace 25 min o más',delayed.slice(0,6).map(o=>o.table_name+' · '+o.status+' · '+o.age+' min desde recepción').join(' · ')+(delayed.length>6?' · y '+(delayed.length-6)+' más':''),'Revisar con cocina y sala el estado de cada comanda. El tiempo medido es desde recepción, no por etapa.','Comanda Recibido, En preparación o Listo con edad ≥ 25 minutos.','kitchen',delayed.map(o=>[o.id,o.status,o.created_at]));
 if(calls.length)add('waiter-calls','Operaciones','critical','Comensales esperando mesero',calls.slice(0,6).map(s=>s.table_name+' · '+s.waitAge+' min').join(' · '),'Atender las solicitudes y marcarlas como atendidas en sala.','Solicitud sin atender durante al menos 5 minutos.','service',calls.map(s=>[s.id,s.waiter_requested_at]));
 if(overdue.length)add('service-overrun','Operaciones','attention','Servicios que exceden el tiempo previsto',overdue.slice(0,6).map(s=>s.table_name+' · '+s.age+' min (referencia '+s.duration+' min)').join(' · '),'Coordinar con sala y revisar reservas próximas; no cerrar mesas automáticamente.','Tiempo de servicio superior en 15 min o más a la duración configurada al abrir.','service',overdue.map(s=>[s.id,s.opened_at,s.duration]));
 if(waiting.length)add('bill-requests','Operaciones','attention','Cuentas solicitadas pendientes',waiting.length+' mesas pidieron la cuenta: '+waiting.slice(0,6).map(s=>s.table_name).join(', ')+'.','Priorizar cuentas, comprobar pedidos entregados y registrar pagos en caja.','Mesa en estado Cuenta solicitada y todavía abierta.','cash',waiting.map(s=>s.id).sort());
 if(data.conflicts.length)add('reservation-conflicts','Operaciones','critical','Reservas próximas en mesas aún ocupadas',data.conflicts.slice(0,6).map(x=>x.table_name+' · '+Math.floor(x.start_min/60).toString().padStart(2,'0')+':'+String(x.start_min%60).padStart(2,'0')).join(' · ') +(data.conflicts.length>6?' · y '+(data.conflicts.length-6)+' más':''),'Revisar capacidad y coordinar una mesa alternativa antes de que lleguen los comensales.','Reserva activa durante los próximos 90 min en una mesa con servicio abierto no asociado a esa reserva.','reservations',data.conflicts.map(x=>[x.id,x.session_id]));
 coverage.push({category:'Caja',status:data.shifts.closed.length||data.shifts.open?'Registrado':'Sin turnos',detail:data.shifts.closed.length+' turnos cerrados del periodo incluido hoy.'});
 const discrepancies=data.shifts.closed.filter(s=>s.difference!==null&&s.difference!==0);
 if(discrepancies.length)add('cash-diff','Caja','attention','Arqueos con diferencias',discrepancies.length+' turno(s) con diferencia; total absoluto: '+intelMoney(discrepancies.reduce((n,s)=>n+Math.abs(s.difference),0))+'. Última diferencia: '+intelMoney(discrepancies[0].difference)+'.','Conciliar cierres con los registros de caja. No se identifica automáticamente culpabilidad ni causa.','Cierre de caja con diferencia distinta de 0. Se suman magnitudes absolutas, no se compensan faltantes y sobrantes.','cash',discrepancies.map(s=>[s.id,s.difference]));
 if(data.shifts.open&&minAge(data.shifts.open.opened_at,ms)>=720)add('cash-long-shift','Caja','attention','Turno de caja lleva más de 12 horas abierto','Inicio: '+businessDate(data.shifts.open.opened_at)+'; '+intelNum(minAge(data.shifts.open.opened_at,ms)/60)+' horas.','Revisar si debe realizarse un arqueo y relevo autorizado.','Turno abierto por 12 horas o más.','cash',[data.shifts.open.id,data.shifts.open.opened_at]);
 const planned=data.campaigns.filter(c=>c.status==='Planificada'&&c.scheduled_date<=today);
 if(planned.length)add('campaign-due','Marketing','attention','Campañas planificadas para revisar',planned.length+' con fecha prevista hoy o anterior. '+planned.slice(0,5).map(c=>c.title+' · '+c.scheduled_date).join(' · ')+'; su publicación externa no está verificada.','Revisar el calendario y publicar manualmente solo si corresponde; después archivar el registro.','Campaña planificada con fecha prevista ≤ fecha actual.','marketing',planned.map(c=>[c.id,c.scheduled_date]));
 const inactive=data.loyalty.inactive,eligible=data.loyalty.eligible;
 coverage.push({category:'Marketing',status:eligible?'Segmento disponible':'Sin miembros elegibles',detail:eligible+' miembros con consentimiento; únicamente se usan agregados.'});
 if(inactive>=3)add('loyalty-inactive','Marketing','opportunity','Segmento con oportunidades de reactivación',inactive+' miembros con consentimiento registraron su última visita hace más de 30 días.','Diseñar una campaña interna para ese segmento; revisar consentimiento antes de cualquier comunicación.','Miembros activos con última liquidación anterior a 30 días y mínimo 3 elegibles.','marketing',[inactive,eligible]);
 const promoNow=data.promos.filter(p=>p.active&&p.ends>=today&&p.starts<=today&&p.ends<=plusDays(today,2));
 if(promoNow.length)add('promos-expiring','Marketing','attention','Promociones próximas a vencer',promoNow.slice(0,5).map(p=>p.code+' · '+p.ends).join(' · '),'Revisar resultados antes de extender o reemplazar una promoción.','Promoción activa vigente que termina en los próximos 2 días.','marketing',promoNow.map(p=>[p.id,p.ends]));
 const wStart=plusDays(today,-28),pattern=Array.from({length:7},(_,i)=>{const ds=data.sales.filter(s=>s.day>=wStart&&s.day<today&&new Date(s.day+'T12:00:00Z').getUTCDay()===i&&s.tickets>0);return {day:weekdays[i],observedDays:ds.length,tickets:sumRows(ds,'tickets'),avg:ds.length?Math.round(sumRows(ds,'sales')/ds.length):0}}).filter(x=>x.observedDays>=3&&x.tickets>=5).sort((a,b)=>b.avg-a.avg);
 if(pattern.length>=3&&pattern[0].avg>0&&pattern.at(-1).avg<=pattern[0].avg*.65)add('weekday-opportunity','Marketing','opportunity','Día con menor venta media observada',pattern.at(-1).day+': '+intelMoney(pattern.at(-1).avg)+' vs. '+pattern[0].day+': '+intelMoney(pattern[0].avg)+'.','Evaluar una campaña para el día más débil si realmente estuvo abierto; no atribuir la diferencia a falta de publicidad.','Últimos 28 días completos, al menos 3 días con ventas y 5 cuentas por día de la semana analizado; mínimo 3 días de semana comparables. Excluye fechas sin ventas (apertura no verificada).','marketing',pattern);
 coverage.push({category:'Patrones semanales',status:pattern.length>=3?'Muestra disponible':'Sin muestra suficiente',detail:pattern.length+' días de semana con al menos 3 observaciones y 5 cuentas en los últimos 28 días.'});
 const priority={critical:0,attention:1,opportunity:2};signals.sort((a,b)=>priority[a.severity]-priority[b.severity]||a.key.localeCompare(b.key));
 return {engineVersion:INTEL_VERSION,period,range,asOf:new Date(ms).toISOString(),businessDate:today,metrics:{todaySales:td.sales||0,todayTickets:td.tickets||0,periodSales:cur,previousSales:prev,periodTickets:ct,previousTickets:pt,delta:comparable?delta:null,activeTables:data.sessions.length,pendingOrders:data.orders.length,stockAlerts:zero.length+low.length},signals,coverage,pattern,forecast:reorder.map(i=>({name:i.name,unit:i.unit,stock:i.qty,daily:i.rate,daysLeft:i.daysLeft,suggest:i.suggest,days:i.days}))}
}
async function readIntelData(db,now,period){
 const range=intelWindow(now.date,period),start=range.previousStart<plusDays(now.date,-28)?range.previousStart:plusDays(now.date,-28);
 const [sales,products,ingredients,menu,orders,sessions,closed,open,loyalty,campaigns,promos,conflicts]=await Promise.all([
 all(db,"SELECT date(datetime(at,'-5 hours')) AS day,COUNT(*) AS tickets,COALESCE(SUM(gross-discount),0) AS sales,COALESCE(SUM(discount),0) AS discount,COALESCE(SUM(tip),0) AS tips FROM gastro_settlements WHERE at>=? AND at<? GROUP BY day ORDER BY day",intelDate(start),intelDate(plusDays(now.date,1))),
 all(db,"SELECT i.menu_id,i.name,SUM(i.qty) AS qty,SUM(i.price*i.qty) AS gross FROM gastro_order_items i JOIN gastro_orders o ON o.id=i.order_id JOIN gastro_settlements s ON s.session_id=o.session_id WHERE o.status='Entregado' AND s.at>=? AND s.at<? GROUP BY i.menu_id,i.name ORDER BY gross DESC LIMIT 20",intelDate(range.start),intelDate(now.date)),
 all(db,"SELECT i.id,i.name,i.unit,i.qty,i.min_qty,i.unit_cost,COALESCE(m.used,0) AS used,COALESCE(m.days,0) AS days FROM gastro_ingredients i LEFT JOIN (SELECT ingredient_id,SUM(daily_used) AS used,SUM(CASE WHEN daily_used>0 THEN 1 ELSE 0 END) AS days FROM (SELECT ingredient_id,date(datetime(at,'-5 hours')) AS day,SUM(-delta) AS daily_used FROM gastro_stock_moves WHERE kind IN ('Consumo','Devolución') AND datetime(at)>=datetime(?) AND datetime(at)<datetime(?) GROUP BY ingredient_id,day) GROUP BY ingredient_id) m ON m.ingredient_id=i.id WHERE i.active=1 ORDER BY i.name",intelDate(plusDays(now.date,-14)),intelDate(now.date)),
 all(db,"SELECT m.id,m.name,m.price,COUNT(r.ingredient_id) AS recipe_lines,COALESCE(SUM(r.qty*i.unit_cost),0) AS cost,COALESCE(SUM(CASE WHEN r.ingredient_id IS NOT NULL AND (i.qty<r.qty OR i.active=0) THEN 1 ELSE 0 END),0) AS blocked FROM gastro_menu m LEFT JOIN gastro_recipes r ON r.menu_id=m.id LEFT JOIN gastro_ingredients i ON i.id=r.ingredient_id WHERE m.active=1 GROUP BY m.id ORDER BY m.name"),
 all(db,"SELECT o.id,o.status,o.created_at,COALESCE(NULLIF(t.label,''),'Mesa '||t.id) AS table_name FROM gastro_orders o JOIN gastro_service_sessions s ON s.id=o.session_id JOIN gastro_tables t ON t.id=s.table_id WHERE s.status<>'Cerrada' AND o.status IN ('Recibido','En preparación','Listo') ORDER BY o.created_at"),
 all(db,"SELECT s.id,s.status,s.opened_at,s.duration,s.waiter_requested_at,COALESCE(NULLIF(t.label,''),'Mesa '||t.id) AS table_name FROM gastro_service_sessions s JOIN gastro_tables t ON t.id=s.table_id WHERE s.status<>'Cerrada' ORDER BY s.opened_at"),
 all(db,"SELECT id,closed_at,difference FROM gastro_shifts WHERE closed_at>=? AND closed_at<? ORDER BY closed_at DESC",intelDate(range.start),intelDate(plusDays(now.date,1))),
 first(db,"SELECT id,opened_at FROM gastro_shifts WHERE closed_at IS NULL"),
 first(db,"SELECT COUNT(*) AS eligible,COALESCE(SUM(CASE WHEN last_visit IS NOT NULL AND last_visit<? THEN 1 ELSE 0 END),0) AS inactive FROM (SELECT m.id,MAX(s.at) AS last_visit FROM gastro_members m LEFT JOIN gastro_settlements s ON s.member_id=m.id WHERE m.consent=1 GROUP BY m.id)",intelDate(plusDays(now.date,-30))),
 all(db,"SELECT id,title,status,scheduled_date FROM gastro_campaigns WHERE status='Planificada' AND scheduled_date<=? ORDER BY scheduled_date",now.date),
 all(db,"SELECT id,code,starts,ends,active FROM gastro_promos WHERE active=1 AND starts<=? AND ends>=? AND ends<=? ORDER BY ends",now.date,now.date,plusDays(now.date,2)),
 all(db,"SELECT r.id,r.start_min,s.id AS session_id,COALESCE(NULLIF(t.label,''),'Mesa '||t.id) AS table_name FROM gastro_reservations r JOIN gastro_service_sessions s ON s.table_id=r.table_id JOIN gastro_tables t ON t.id=r.table_id WHERE r.date=? AND r.status IN ('Pendiente','Confirmada') AND s.status<>'Cerrada' AND (s.reservation_id IS NULL OR s.reservation_id<>r.id) AND r.start_min>=? AND r.start_min<=? ORDER BY r.start_min",now.date,now.minute,Math.min(1439,now.minute+90))
 ]);
 return {sales,products,ingredients,menu,orders,sessions,shifts:{closed,open},loyalty,campaigns,promos,conflicts}
}
async function createIntelReport(db,now,period){
 const data=await readIntelData(db,now,period),report=evaluateIntelligence(data,now.date,period);
 const reviews=new Map((await all(db,'SELECT rule_key,fingerprint,reviewed,updated_at FROM gastro_insight_reviews')).map(r=>[r.rule_key,r]));
 for(const signal of report.signals){const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([INTEL_VERSION,signal.key,signal.signature])));signal.fingerprint=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');const r=reviews.get(signal.key);signal.reviewed=!!(r&&r.reviewed&&r.fingerprint===signal.fingerprint);if(signal.reviewed)signal.reviewedAt=r.updated_at;delete signal.signature}
 return report
}
async function intelligenceApi(request,db,url,now,staff){
 const path=url.pathname,method=request.method,period=Number(url.searchParams.get('days')||7);
 if(![7,14,30].includes(period))return error('Periodo no válido.');
 if(path==='/api/intelligence'&&method==='GET'){
  const report=await createIntelReport(db,now,period);
  const history=await all(db,'SELECT id,business_date,period,created_at FROM gastro_insight_snapshots ORDER BY business_date DESC,created_at DESC LIMIT 30');
  return json({...report,history})
 }
 if(path==='/api/intelligence/review'&&method==='POST'){
  const b=await parse(request);if(typeof b.key!=='string'||typeof b.fingerprint!=='string'||typeof b.reviewed!=='boolean'||![7,14,30].includes(b.period))return error('Datos de revisión inválidos.');
  const report=await createIntelReport(db,now,b.period),s=report.signals.find(s=>s.key===b.key&&s.fingerprint===b.fingerprint);
  if(!s)return error('La señal cambió. Actualiza el análisis antes de marcarla.',409);
  await run(db,"INSERT INTO gastro_insight_reviews(rule_key,fingerprint,reviewed,staff_id,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(rule_key) DO UPDATE SET fingerprint=excluded.fingerprint,reviewed=excluded.reviewed,staff_id=excluded.staff_id,updated_at=excluded.updated_at",s.key,s.fingerprint,b.reviewed?1:0,staff.id,new Date().toISOString());return json({ok:true})
 }
 if(path==='/api/intelligence/snapshot'&&method==='POST'){
  const b=await parse(request);if(![7,14,30].includes(b.period))return error('Periodo no válido.');
  const report=await createIntelReport(db,now,b.period),id=uid('IN-');
  await run(db,'INSERT INTO gastro_insight_snapshots(id,business_date,period,report_json,staff_id,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(business_date,period) DO UPDATE SET report_json=excluded.report_json,staff_id=excluded.staff_id,created_at=excluded.created_at',id,now.date,b.period,JSON.stringify(report),staff.id,new Date().toISOString());
  const saved=await first(db,'SELECT id,business_date,period,created_at FROM gastro_insight_snapshots WHERE business_date=? AND period=?',now.date,b.period);return json({ok:true,snapshot:saved})
 }
 if(path==='/api/intelligence/snapshot'&&method==='GET'){
  const id=url.searchParams.get('id'),row=await first(db,'SELECT report_json FROM gastro_insight_snapshots WHERE id=?',id);if(!row)return error('Informe no encontrado.',404);return json({report:JSON.parse(row.report_json)})
 }
 return error('Ruta no encontrada.',404)
}


const MIGRATIONS="CREATE TABLE gastro_settings (id INTEGER PRIMARY KEY CHECK(id=1), duration INTEGER NOT NULL CHECK(duration IN (60,90,120)));\n--> statement-breakpoint\nCREATE TABLE gastro_tables (\n id INTEGER PRIMARY KEY AUTOINCREMENT,\n label TEXT NOT NULL DEFAULT '',\n zone TEXT NOT NULL DEFAULT 'Salón',\n capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 20),\n active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))\n);\n--> statement-breakpoint\nCREATE TABLE gastro_reservations (\n id TEXT PRIMARY KEY,\n name TEXT NOT NULL,\n date TEXT NOT NULL,\n start_min INTEGER NOT NULL CHECK(start_min BETWEEN 0 AND 1439),\n duration INTEGER NOT NULL CHECK(duration IN (60,90,120)),\n guests INTEGER NOT NULL CHECK(guests BETWEEN 1 AND 20),\n occasion TEXT NOT NULL,\n table_id INTEGER NOT NULL REFERENCES gastro_tables(id),\n status TEXT NOT NULL CHECK(status IN ('Pendiente','Confirmada','Completada','Cancelada')),\n created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n--> statement-breakpoint\nCREATE INDEX gastro_reservation_lookup ON gastro_reservations(table_id,date,start_min,status);\n\nALTER TABLE gastro_tables ADD COLUMN qr_token TEXT;\n--> statement-breakpoint\nCREATE UNIQUE INDEX gastro_table_qr_unique ON gastro_tables(qr_token);\n--> statement-breakpoint\nCREATE TABLE gastro_menu (\n id TEXT PRIMARY KEY,\n name TEXT NOT NULL,\n description TEXT NOT NULL,\n category TEXT NOT NULL,\n price INTEGER NOT NULL CHECK(price BETWEEN 1000 AND 9999999),\n image INTEGER NOT NULL CHECK(image BETWEEN 0 AND 5),\n active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))\n);\n--> statement-breakpoint\nCREATE TABLE gastro_service_sessions (\n id TEXT PRIMARY KEY,\n table_id INTEGER NOT NULL REFERENCES gastro_tables(id),\n code TEXT NOT NULL,\n status TEXT NOT NULL CHECK(status IN ('Abierta','Cuenta solicitada','Cerrada')),\n opened_at TEXT NOT NULL,\n opened_date TEXT NOT NULL,\n start_min INTEGER NOT NULL,\n duration INTEGER NOT NULL,\n reservation_id TEXT REFERENCES gastro_reservations(id),\n closed_at TEXT,\n bill_number TEXT UNIQUE\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX gastro_active_table_session ON gastro_service_sessions(table_id) WHERE status IN ('Abierta','Cuenta solicitada');\n--> statement-breakpoint\nCREATE TABLE gastro_orders (\n id TEXT PRIMARY KEY,\n session_id TEXT NOT NULL REFERENCES gastro_service_sessions(id),\n status TEXT NOT NULL CHECK(status IN ('Recibido','En preparación','Listo','Entregado','Anulado')),\n note TEXT NOT NULL DEFAULT '',\n created_at TEXT NOT NULL,\n request_hash TEXT NOT NULL\n);\n--> statement-breakpoint\nCREATE TABLE gastro_order_items (\n id INTEGER PRIMARY KEY AUTOINCREMENT,\n order_id TEXT NOT NULL REFERENCES gastro_orders(id),\n menu_id TEXT NOT NULL REFERENCES gastro_menu(id),\n name TEXT NOT NULL,\n price INTEGER NOT NULL CHECK(price>=1000),\n qty INTEGER NOT NULL CHECK(qty BETWEEN 1 AND 20)\n);\n--> statement-breakpoint\nCREATE INDEX gastro_orders_session ON gastro_orders(session_id,created_at);\n\nCREATE TABLE gastro_staff (\n id TEXT PRIMARY KEY,\n email TEXT NOT NULL COLLATE NOCASE UNIQUE,\n user_id TEXT UNIQUE,\n name TEXT NOT NULL,\n role TEXT NOT NULL CHECK(role IN ('owner','admin','manager','waiter','kitchen','cashier','marketing')),\n active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),\n created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX gastro_owner_unique ON gastro_staff(role) WHERE role='owner';\n--> statement-breakpoint\nCREATE TABLE gastro_audit (\n id INTEGER PRIMARY KEY AUTOINCREMENT,\n staff_id TEXT REFERENCES gastro_staff(id),\n action TEXT NOT NULL,\n entity TEXT NOT NULL,\n at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n--> statement-breakpoint\nCREATE TABLE gastro_pin_attempts (\n token TEXT PRIMARY KEY,\n count INTEGER NOT NULL,\n window_start INTEGER NOT NULL\n);\n--> statement-breakpoint\nALTER TABLE gastro_service_sessions ADD COLUMN assigned_to TEXT REFERENCES gastro_staff(id);\n--> statement-breakpoint\nALTER TABLE gastro_service_sessions ADD COLUMN waiter_requested_at TEXT;\n--> statement-breakpoint\nCREATE TABLE gastro_ingredients (\n id TEXT PRIMARY KEY,\n name TEXT NOT NULL COLLATE NOCASE UNIQUE,\n unit TEXT NOT NULL CHECK(unit IN ('g','ml','ud')),\n qty INTEGER NOT NULL DEFAULT 0 CHECK(qty>=0),\n min_qty INTEGER NOT NULL CHECK(min_qty>=0),\n unit_cost INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost>=0),\n active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))\n);\n--> statement-breakpoint\nCREATE TABLE gastro_suppliers (\n id TEXT PRIMARY KEY,\n name TEXT NOT NULL COLLATE NOCASE UNIQUE,\n reference TEXT NOT NULL DEFAULT '',\n active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))\n);\n--> statement-breakpoint\nCREATE TABLE gastro_recipes (\n menu_id TEXT NOT NULL REFERENCES gastro_menu(id),\n ingredient_id TEXT NOT NULL REFERENCES gastro_ingredients(id),\n qty INTEGER NOT NULL CHECK(qty>0),\n PRIMARY KEY(menu_id,ingredient_id)\n);\n--> statement-breakpoint\nCREATE TABLE gastro_stock_moves (\n id TEXT PRIMARY KEY,\n ingredient_id TEXT NOT NULL REFERENCES gastro_ingredients(id),\n delta INTEGER NOT NULL CHECK(delta<>0),\n unit_cost INTEGER NOT NULL CHECK(unit_cost>=0),\n kind TEXT NOT NULL CHECK(kind IN ('Entrada','Ajuste','Merma','Consumo','Devolución')),\n supplier_id TEXT REFERENCES gastro_suppliers(id),\n order_id TEXT REFERENCES gastro_orders(id),\n line_id INTEGER REFERENCES gastro_order_items(id),\n note TEXT NOT NULL DEFAULT '',\n staff_id TEXT REFERENCES gastro_staff(id),\n at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n--> statement-breakpoint\nCREATE INDEX gastro_stock_by_order ON gastro_stock_moves(order_id,kind);\n--> statement-breakpoint\nCREATE TRIGGER gastro_apply_stock AFTER INSERT ON gastro_stock_moves BEGIN\n UPDATE gastro_ingredients SET unit_cost=CASE WHEN NEW.kind='Entrada' AND NEW.delta>0 THEN CAST(ROUND((qty*unit_cost+NEW.delta*NEW.unit_cost)*1.0/(qty+NEW.delta)) AS INTEGER) ELSE unit_cost END, qty=qty+NEW.delta WHERE id=NEW.ingredient_id;\nEND;\n--> statement-breakpoint\nCREATE TRIGGER gastro_consume_recipe AFTER INSERT ON gastro_order_items BEGIN\n INSERT INTO gastro_stock_moves(id,ingredient_id,delta,unit_cost,kind,order_id,line_id,note)\n SELECT lower(hex(randomblob(16))),r.ingredient_id,-r.qty*NEW.qty,i.unit_cost,'Consumo',NEW.order_id,NEW.id,'Receta del plato' FROM gastro_recipes r JOIN gastro_ingredients i ON i.id=r.ingredient_id WHERE r.menu_id=NEW.menu_id;\nEND;\n--> statement-breakpoint\nCREATE TRIGGER gastro_return_recipe AFTER UPDATE OF status ON gastro_orders WHEN OLD.status='Recibido' AND NEW.status='Anulado' BEGIN\n INSERT INTO gastro_stock_moves(id,ingredient_id,delta,unit_cost,kind,order_id,line_id,note)\n SELECT lower(hex(randomblob(16))),ingredient_id,-delta,unit_cost,'Devolución',order_id,line_id,'Anulación antes de preparar' FROM gastro_stock_moves WHERE order_id=NEW.id AND kind='Consumo';\nEND;\n--> statement-breakpoint\nCREATE TABLE gastro_shifts (\n id TEXT PRIMARY KEY,\n staff_id TEXT NOT NULL REFERENCES gastro_staff(id),\n opening INTEGER NOT NULL CHECK(opening>=0),\n opened_at TEXT NOT NULL,\n closed_at TEXT,\n counted INTEGER CHECK(counted>=0),\n expected INTEGER,\n difference INTEGER\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX gastro_one_shift ON gastro_shifts((1)) WHERE closed_at IS NULL;\n--> statement-breakpoint\nCREATE TABLE gastro_cash_moves (\n id TEXT PRIMARY KEY,\n shift_id TEXT NOT NULL REFERENCES gastro_shifts(id),\n staff_id TEXT NOT NULL REFERENCES gastro_staff(id),\n kind TEXT NOT NULL CHECK(kind IN ('Ingreso','Egreso')),\n amount INTEGER NOT NULL CHECK(amount>0),\n note TEXT NOT NULL,\n at TEXT NOT NULL\n);\n--> statement-breakpoint\nCREATE TABLE gastro_members (\n id TEXT PRIMARY KEY,\n alias TEXT NOT NULL,\n consent INTEGER NOT NULL CHECK(consent IN (0,1)),\n points INTEGER NOT NULL DEFAULT 0 CHECK(points>=0),\n created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n--> statement-breakpoint\nCREATE TABLE gastro_campaigns (\n id TEXT PRIMARY KEY,\n title TEXT NOT NULL,\n channel TEXT NOT NULL CHECK(channel IN ('Instagram','WhatsApp','Email','En el local','Otro')),\n segment TEXT NOT NULL CHECK(segment IN ('Todos','Frecuentes','Nuevos','Inactivos')),\n scheduled_date TEXT NOT NULL,\n content TEXT NOT NULL,\n status TEXT NOT NULL CHECK(status IN ('Borrador','Planificada','Archivada')),\n created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n--> statement-breakpoint\nCREATE TABLE gastro_promos (\n id TEXT PRIMARY KEY,\n code TEXT NOT NULL COLLATE NOCASE UNIQUE,\n name TEXT NOT NULL,\n percent INTEGER NOT NULL CHECK(percent BETWEEN 1 AND 50),\n starts TEXT NOT NULL,\n ends TEXT NOT NULL,\n active INTEGER NOT NULL CHECK(active IN (0,1))\n);\n--> statement-breakpoint\nCREATE TABLE gastro_settlements (\n id TEXT PRIMARY KEY,\n session_id TEXT NOT NULL UNIQUE REFERENCES gastro_service_sessions(id),\n shift_id TEXT NOT NULL REFERENCES gastro_shifts(id),\n staff_id TEXT NOT NULL REFERENCES gastro_staff(id),\n gross INTEGER NOT NULL CHECK(gross>=0),\n discount INTEGER NOT NULL CHECK(discount>=0 AND discount<=gross),\n tip INTEGER NOT NULL CHECK(tip>=0),\n total INTEGER NOT NULL CHECK(total=gross-discount+tip),\n promo_id TEXT REFERENCES gastro_promos(id),\n member_id TEXT REFERENCES gastro_members(id),\n earned INTEGER NOT NULL DEFAULT 0,\n at TEXT NOT NULL\n);\n--> statement-breakpoint\nCREATE TABLE gastro_payments (\n id TEXT PRIMARY KEY,\n settlement_id TEXT NOT NULL REFERENCES gastro_settlements(id),\n method TEXT NOT NULL CHECK(method IN ('Efectivo','Tarjeta','Transferencia','Otro')),\n amount INTEGER NOT NULL CHECK(amount>0)\n);\n--> statement-breakpoint\nCREATE INDEX gastro_settlement_shift ON gastro_settlements(shift_id);\n--> statement-breakpoint\nCREATE TRIGGER gastro_guard_settlement BEFORE INSERT ON gastro_settlements BEGIN\n SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM gastro_service_sessions WHERE id=NEW.session_id AND status<>'Cerrada') THEN RAISE(ABORT,'session closed') END;\n SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM gastro_shifts WHERE id=NEW.shift_id AND closed_at IS NULL) THEN RAISE(ABORT,'cash shift closed') END;\n SELECT CASE WHEN EXISTS(SELECT 1 FROM gastro_orders WHERE session_id=NEW.session_id AND status NOT IN ('Entregado','Anulado')) THEN RAISE(ABORT,'orders pending') END;\n SELECT CASE WHEN NEW.gross<>(SELECT COALESCE(SUM(i.qty*i.price),0) FROM gastro_order_items i JOIN gastro_orders o ON o.id=i.order_id WHERE o.session_id=NEW.session_id AND o.status<>'Anulado') THEN RAISE(ABORT,'amount changed') END;\n SELECT CASE WHEN NEW.member_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM gastro_members WHERE id=NEW.member_id AND consent=1) THEN RAISE(ABORT,'member unavailable') END;\nEND;\n--> statement-breakpoint\nCREATE TRIGGER gastro_guard_paid_close BEFORE UPDATE OF status ON gastro_service_sessions WHEN NEW.status='Cerrada' AND OLD.status<>'Cerrada' BEGIN\n SELECT CASE WHEN (SELECT COALESCE(SUM(i.qty*i.price),0) FROM gastro_order_items i JOIN gastro_orders o ON o.id=i.order_id WHERE o.session_id=NEW.id AND o.status<>'Anulado')>0 AND NOT EXISTS(SELECT 1 FROM gastro_settlements WHERE session_id=NEW.id) THEN RAISE(ABORT,'unsettled') END;\n SELECT CASE WHEN EXISTS(SELECT 1 FROM gastro_settlements s WHERE s.session_id=NEW.id AND s.total<>(SELECT COALESCE(SUM(p.amount),0) FROM gastro_payments p WHERE p.settlement_id=s.id)) THEN RAISE(ABORT,'unbalanced') END;\nEND;\n--> statement-breakpoint\nCREATE TRIGGER gastro_credit_points AFTER UPDATE OF status ON gastro_service_sessions WHEN NEW.status='Cerrada' AND OLD.status<>'Cerrada' BEGIN\n UPDATE gastro_members SET points=points+(SELECT earned FROM gastro_settlements WHERE session_id=NEW.id) WHERE id=(SELECT member_id FROM gastro_settlements WHERE session_id=NEW.id);\nEND;\n--> statement-breakpoint\nCREATE TRIGGER gastro_guard_cash_move BEFORE INSERT ON gastro_cash_moves BEGIN\n SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM gastro_shifts WHERE id=NEW.shift_id AND closed_at IS NULL) THEN RAISE(ABORT,'cash shift closed') END;\nEND;\n\nCREATE TABLE gastro_insight_reviews (\n rule_key TEXT PRIMARY KEY,\n fingerprint TEXT NOT NULL,\n reviewed INTEGER NOT NULL CHECK(reviewed IN (0,1)),\n staff_id TEXT NOT NULL REFERENCES gastro_staff(id),\n updated_at TEXT NOT NULL\n);\n--> statement-breakpoint\nCREATE TABLE gastro_insight_snapshots (\n id TEXT PRIMARY KEY,\n business_date TEXT NOT NULL,\n period INTEGER NOT NULL CHECK(period IN (7,14,30)),\n report_json TEXT NOT NULL,\n staff_id TEXT NOT NULL REFERENCES gastro_staff(id),\n created_at TEXT NOT NULL,\n UNIQUE(business_date,period)\n);\n--> statement-breakpoint\nCREATE INDEX gastro_intel_snapshots_by_date ON gastro_insight_snapshots(business_date DESC);\n\n";
const STORAGE='galvanstudio.gastro.marea.public.demo.v1';
const SQL=initSqlJs({locateFile:f=>new URL(f,document.baseURI).href});
function createDB(engine){
 let saved=localStorage.getItem(STORAGE);
 let sqlite=new engine.Database(saved?Uint8Array.from(atob(saved),c=>c.charCodeAt(0)):undefined);
 sqlite.run('PRAGMA foreign_keys=ON;');
 if(!saved)sqlite.run(MIGRATIONS);
 function prep(sql,values=[]){
  const rows=()=>{const stmt=sqlite.prepare(sql);try{stmt.bind(values);const r=[];while(stmt.step())r.push(stmt.getAsObject());return r;}finally{stmt.free()}};
  const change=()=>{sqlite.run(sql,values);return {meta:{changes:sqlite.getRowsModified()}}};
  return {bind(...x){return prep(sql,x)},async all(){return {results:rows()}},async first(){return rows()[0]??null},async run(){return change()},_run:change};
 }
 return {prepare:prep,async batch(stmts){sqlite.run('BEGIN');try{const rs=stmts.map(s=>s._run());sqlite.run('COMMIT');return rs}catch(e){sqlite.run('ROLLBACK');throw e}},save(){let parts=[];let a=sqlite.export();for(let i=0;i<a.length;i+=16384)parts.push(String.fromCharCode(...a.subarray(i,i+16384)));localStorage.setItem(STORAGE,btoa(parts.join('')))},close(){sqlite.close()}};
}
const nativeFetch=window.fetch.bind(window);
let queue=Promise.resolve();
function serial(fn){const p=queue.then(()=>navigator.locks?navigator.locks.request(STORAGE,fn):fn());queue=p.catch(()=>{});return p}
window.fetch=(input,init)=>{
 const url=new URL(typeof input==='string'?input:input.url||String(input),location.href);
 if(url.origin!==location.origin||!url.pathname.startsWith('/api/'))return nativeFetch(input,init);
 return serial(async()=>{
  let DB;
  try{
   DB=createDB(await SQL);
   const headers=new Headers(init?.headers);headers.set('oai-authenticated-user-id','public-demo-owner');headers.set('oai-authenticated-user-email','owner@example.test');
   const req=new Request(url,{...init,headers});
   const res=await api(req,{DB});DB.save();return res;
  }catch(e){return json({error:'No se pudo acceder al almacenamiento local. Permite guardar datos del sitio o reinicia el demo.'},503)}
  finally{DB?.close()}
 });
};
document.getElementById('reset-demo').addEventListener('click',()=>{if(confirm('¿Reiniciar únicamente tus datos de prueba en este navegador?'))serial(async()=>{localStorage.removeItem(STORAGE);location.href=location.pathname})});

})();