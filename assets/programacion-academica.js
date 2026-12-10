/** IBERO — Programación central, selección temporal y sincronización de vistas.
 * Sin escrituras, peticiones de pago ni acceso al registro de certificados.
 * Los datos se leen exclusivamente de programacion-academica.config.js.
 */
(function () {
  'use strict';
  const config = window.IBERO_PROGRAMACION_CONFIG || {};
  const TIME_ZONE = config.timeZone || 'America/Guayaquil';
  const OFFSET = config.utcOffset || '-05:00';
  const PENDING = 'Próxima cohorte por confirmar';
  const MONTHS = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
  const SHORT = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  const programs = config.programs || {};
  const errors = [];
  const pad = n => String(n).padStart(2, '0');
  const title = s => s.charAt(0).toUpperCase() + s.slice(1);
  const normalize = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const clone = o => JSON.parse(JSON.stringify(o));

  function selectedMarket() {
    if(document.documentElement.dataset.iberoFixedCountry==='ES')return 'ES';
    if (window.IBERO_MERCADOS) return window.IBERO_MERCADOS.getCountry();
    const params=new URLSearchParams(window.location.search||'');
    const explicit=params.get('pais')||params.get('country');
    if(explicit) return explicit.toUpperCase();
    if (/\/espana(?:\/|$)/.test(window.location.pathname)) return 'ES';
    try {const saved=JSON.parse(localStorage.getItem('ibero.market.v1')||'null');if(saved&&saved.country)return saved.country;}catch(_){}
    return document.documentElement.dataset.iberoCountry || 'EC';
  }
  // Resolve a wall-clock time against IANA rules for its actual session date.
  function zonedDate(date,time,zone=TIME_ZONE) {
    const wanted=Date.parse(date+'T'+fullTime(time)+'Z');
    let result=wanted;
    for(let i=0;i<3;i++) {
      const p=localParts(new Date(result),zone);
      const observed=Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
      const delta=wanted-observed;
      result+=delta;if(!delta)break;
    }
    return new Date(result);
  }
  function localParts(reference = new Date(), zone = TIME_ZONE) {
    // A bare date is interpreted in Ecuador, never in the visitor's timezone.
    if (typeof reference === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(reference)) reference += 'T00:00:00' + OFFSET;
    const date = reference instanceof Date ? reference : new Date(reference);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).reduce((out, p) => {
      if (p.type !== 'literal') out[p.type] = p.value;
      return out;
    }, {});
  }
  function todayString(reference) {
    const p = localParts(reference);
    return `${p.year}-${p.month}-${p.day}`;
  }
  function localStamp(reference, zone=TIME_ZONE) {
    const p = localParts(reference,zone);
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
  }
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(value + 'T12:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
  }
  function validTime(value) { return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value); }
  function fullTime(value) { return value.length === 5 ? value + ':00' : value; }
  function dateParts(value) {
    const [year, month, day] = value.split('-').map(Number);
    return { year, month, day };
  }
  function addDays(value, count) {
    const date = new Date(value + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
  }
  function weekday(value) { return new Date(value + 'T12:00:00Z').getUTCDay(); }
  function weekStart(value) { return addDays(value, -((weekday(value) + 6) % 7)); }

  function getCohorts(key, market=selectedMarket()) {
    const p = programs[key];
    if (!p) return [];
    const regional=p.regionalCohorts && p.regionalCohorts[market];
    const source = regional || (config.diplomadoAppsAplazado === true && Array.isArray(p.postponedCohorts) ? p.postponedCohorts : p.cohorts);
    if (!Array.isArray(source)) return [];
    const seen = new Set();
    return source.reduce((out, c) => {
      if (!c || (c.status && c.status !== 'confirmed')) return out;
      const startTime = c.startTime || p.startTime || '19:00';
      const endTime = c.endTime || p.endTime || '21:00';
      const id = c.id || key + '-' + c.start;
      if (!validDate(c.start) || !validDate(c.end) || !validTime(startTime) || !validTime(endTime) ||
          c.end + 'T' + fullTime(endTime) <= c.start + 'T' + fullTime(startTime) || seen.has(id)) {
        const error = 'Cohorte inválida o duplicada: ' + key + '/' + id;
        if (!errors.includes(error)) errors.push(error);
        return out;
      }
      seen.add(id);
      out.push({ ...clone(c), id, programId: key, startTime, endTime, timeZone:c.timeZone||TIME_ZONE });
      return out;
    }, []).sort((a, b) => a.start.localeCompare(b.start) || a.startTime.localeCompare(b.startTime) || a.id.localeCompare(b.id));
  }
  function publicRolloverMode(key) {
    // La promoción de todos los programas termina al comenzar la primera sesión.
    // Las clases y consultas de una cohorte concreta siguen en el calendario.
    return 'startDay';
  }
  function isPublicCandidate(key, cohort, reference) {
    if (!cohort || cohort.registrationClosed === true) return false;
    return localStamp(reference,cohort.timeZone) < cohort.start+'T'+fullTime(cohort.startTime);
  }
  function findCohortById(cohorts, id) {
    return id && cohorts.find(c => c.id === id || c.previousIds?.includes(id));
  }
  function updateReplacedCohortLink() {
    const url = new URL(window.location.href);
    const requested = url.searchParams.get('cohorte');
    if (!requested) return;
    const replacement = findCohortById(getCohorts('agents'), requested);
    if (replacement && replacement.id !== requested) {
      url.searchParams.set('cohorte', replacement.id);
      window.history.replaceState(window.history.state, '', url);
    }
  }
  function getPublishedCohort(key, reference, market=selectedMarket()) {
    const cohorts=getCohorts(key,market);
    const requested=new URLSearchParams(window.location.search||'').get('cohorte');
    const chosen=findCohortById(cohorts,requested);
    return chosen && isPublicCandidate(key,chosen,reference) ? chosen : cohorts.find(c => isPublicCandidate(key, c, reference)) || null;
  }
  function getDisplayedCohort(key, reference, market=selectedMarket()) {
    // Los enlaces comerciales antiguos no fijan una cohorte ya iniciada.
    // Un evento académico conserva su cohorte mediante getRegistrationState(key, id).
    return getPublishedCohort(key,reference,market);
  }
  function getStatus(key, reference, market=selectedMarket()) {
    const cohort = getDisplayedCohort(key, reference, market);
    if (!cohort) return 'pending';
    if(localStamp(reference,cohort.timeZone)>=cohort.end+'T'+fullTime(cohort.endTime))return 'ended';
    return localStamp(reference,cohort.timeZone) >= cohort.start + 'T' + fullTime(cohort.startTime) ? 'active' : 'upcoming';
  }
  function hasConfirmedPublicCohort(key, reference, market=selectedMarket()) {
    const c=getDisplayedCohort(key,reference,market);return !!c&&isPublicCandidate(key,c,reference);
  }
  function isRegistrationPending(cohort, reference = new Date()) {
    if (cohort?.registrationPending !== true) return false;
    const opensAt=cohort.registrationOpensAt;
    if (typeof opensAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(opensAt)) return true;
    if (!validDate(opensAt.slice(0,10)) || !validTime(opensAt.slice(11,-1))) return true;
    return !(new Date(reference).getTime() >= Date.parse(opensAt));
  }
  function commercialLabel(key, reference, market=selectedMarket()) {
    const cohort = getDisplayedCohort(key, reference, market);
    if (!cohort) return PENDING;
    return isRegistrationPending(cohort,reference) ? 'Consulta con Admisiones' : 'Matrículas abiertas';
  }
  function formatStart(item, style = 'long') {
    if (!item) return PENDING;
    const s = dateParts(item.start);
    if (style === 'shortTitle') return `${s.day} ${title(SHORT[s.month-1])} ${s.year}`;
    if (style === 'shortNoYear') return `${s.day} ${title(SHORT[s.month-1])}`;
    if (style === 'noYear') return `${s.day} de ${MONTHS[s.month-1]}`;
    if (style === 'weekday') return `${title(new Intl.DateTimeFormat('es-EC',{weekday:'long',timeZone:'UTC'}).format(new Date(item.start+'T12:00:00Z')))} ${s.day} de ${MONTHS[s.month-1]} de ${s.year}`;
    return `${s.day} de ${MONTHS[s.month-1]} de ${s.year}`;
  }
  function formatRange(item, style = 'long') {
    if (!item) return PENDING;
    const s = dateParts(item.start), e = dateParts(item.end);
    const sameMonth = s.year === e.year && s.month === e.month;
    const sameYear = s.year === e.year;
    const noYear = ['noYear','noYearDash','shortNoYear','badgeNoYear','compactNoYear','titleNoDe','shortAl'].includes(style);
    if (item.start === item.end) return formatStart(item, noYear ? 'noYear' : 'long');
    if (style === 'monthEnd') return `${formatStart(item)} a ${MONTHS[e.month-1]} de ${e.year}`;
    const short = ['short','badge','shortNoYear','badgeNoYear','shortAl'].includes(style);
    const cap = ['badge','badgeNoYear','titleNoDe','shortAl'].includes(style);
    const monthName = m => cap ? title((short ? SHORT : MONTHS)[m-1]) : (short ? SHORT : MONTHS)[m-1];
    const join = ['dash','short','badge','compact','noYearDash','shortNoYear','badgeNoYear','compactNoYear'].includes(style) ? '–' : ' al ';
    const de = ['long','dash','noYear','noYearDash'].includes(style) ? ' de ' : ' ';
    const start = sameMonth ? String(s.day) : `${s.day}${de}${monthName(s.month)}${!sameYear ? ' de '+s.year : ''}`;
    const end = `${e.day}${de}${monthName(e.month)}${!noYear || !sameYear ? (short || ['compact'].includes(style) ? ' ' : ' de ') + e.year : ''}`;
    return start + join + end;
  }
  function fieldText(key, field = 'range', style = 'long', reference, market=selectedMarket()) {
    const cohort = getDisplayedCohort(key, reference, market);
    const state = getStatus(key, reference, market);
    const p = programs[key] || {};
    if (field === 'status') {
      if (p.type === 'curso') return commercialLabel(key, reference, market);
      return state === 'active' ? 'En curso' : state === 'upcoming' ? 'Próxima cohorte' : PENDING;
    }
    if (field === 'summary') return cohort ? `${state === 'ended' ? 'Cohorte finalizada · consulta histórica' : state === 'active' ? 'Cohorte en curso · matrícula cerrada' : 'Próxima cohorte'}: ${formatRange(cohort, style)}` : PENDING;
    if (field === 'schedule') return (cohort && cohort.schedule) || p.schedule || PENDING;
    if (field === 'scheduleRegional') return (cohort && cohort.scheduleRegional) || p.scheduleRegional || (cohort && cohort.schedule) || p.schedule || PENDING;
    if (field === 'scheduleEC') return (cohort && cohort.scheduleEC) || p.scheduleEC || (cohort && cohort.schedule) || p.schedule || PENDING;
    if (field === 'scheduleMX') return (cohort && cohort.scheduleMX) || p.scheduleMX || (cohort && cohort.schedule) || p.schedule || PENDING;
    if (!cohort) return PENDING;
    if (field === 'start') return formatStart(cohort, style);
    if (field === 'end') return formatStart({start:cohort.end}, style);
    if (field === 'endMonth') { const e = dateParts(cohort.end); return MONTHS[e.month-1] + ' de ' + e.year; }
    return formatRange(cohort, style);
  }
  function renderTemplate(text, reference) {
    return String(text).replace(/\[\[ibero:([\w]+):([\w]+):([\w]+)(?::([A-Z]{2}))?\]\]/g,
      (_, key, field, style, market) => fieldText(key, field, style, reference, market));
  }
  function programFromValue(value) {
    const n = normalize(value);
    // URL aliases are exact path segments. Master/diploma names must precede certificates.
    for (const key of Object.keys(programs)) {
      if ((programs[key].aliases || []).some(a => n === a || n.includes('/' + a + '/') || n.endsWith('/' + a))) return key;
      if (n === normalize(programs[key].name) || n === normalize(programs[key].calendarTitle)) return key;
    }
    if (n.includes('master ejecutivo')) return 'master';
    if (n.includes('diplomado') && n.includes('marketing digital')) return 'marketingDiploma';
    if (n.includes('diplomado') && (n.includes('aplicaciones') || n.includes('productos digitales'))) return 'appsDiploma';
    if (n.includes('productividad') && n.includes('automatizacion')) return 'agents';
    if (n.includes('marketing digital') && (n.includes('certific') || n.includes('inteligencia artificial'))) return 'marketing';
    if (n.includes('creacion de cursos') || n.includes('diseno y produccion de cursos')) return 'courses';
    if (n.includes('comunicacion efectiva') || n.includes('oratoria profesional')) return 'communication';
    if (n.includes('gerentes') || n.includes('gestion gerencial')) return 'managers';
    return null;
  }
  function pageProgramKey() { return programFromValue(window.location ? window.location.pathname.replace(/index\.html$/, '') : ''); }

  function getCalendarEvents() {
    const events = [];
    for (const [key, p] of Object.entries(programs)) {
      for (const c of getCohorts(key)) {
        const event = {title:(p.calendarTitle || p.name)+(c.market==='ES'?' · España':''), type:p.type, start:c.start, end:c.end,
          startTime:c.startTime, endTime:c.endTime, timeZone:c.timeZone, market:c.market||null, schedule:c.schedule || p.schedule,
          desc:p.description || '', link:'https://ibero.education' + p.url + (c.market==='ES'?'?pais=ES&cohorte='+encodeURIComponent(c.id):c.registrationPending?'?cohorte='+encodeURIComponent(c.id):''), programId:key, cohortId:c.id,
          weekdays:clone(c.weekdays || p.weekdays || [1,2,3,4]),
          registrationClosed:c.registrationClosed === true, registrationPending:c.registrationPending === true, cohortStart:c.start, cohortEnd:c.end};
        if (p.type === 'diplomado' || p.type === 'master') {
          // New cohorts automatically generate weeks from their actual boundaries.
          const explicit = Array.isArray(c.modules) && c.modules.length ? c.modules : null;
          let blocks = [];
          if (explicit) {
            blocks = explicit.filter(m => validDate(m.start) && validDate(m.end) && m.start >= c.start && m.end <= c.end && m.start <= m.end);
          } else {
            for (let monday = weekStart(c.start); monday <= c.end; monday = addDays(monday, 7)) {
              const days = [];
              for (let i=0;i<7;i++) {
                const d = addDays(monday, i);
                if (d >= c.start && d <= c.end && (p.weekdays || [1,2,3,4]).includes(weekday(d))) days.push(d);
              }
              if (days.length) blocks.push({start:days[0], end:days[days.length-1]});
            }
          }
          blocks.forEach((m,i) => events.push({...event,...m,moduleIndex:i,
            desc:m.desc || (p.moduleDescriptions || [])[i] || (p.type === 'diplomado' ? `Módulo ${i+1}: ` : '') + event.desc}));
        } else events.push(event);
        if (p.type === 'master' && !event.registrationClosed) events.push({...event,
          title:'⚫ Recordatorio de matrícula: '+event.title, type:'inscripcion', relatedType:'master',
          start:addDays(c.start,-(p.registrationDaysBefore || 28)), end:addDays(c.start,-(p.registrationDaysBefore || 28)),
          startTime:'00:00',endTime:'23:59:59',schedule:'Inicia el '+formatStart(c,'noYear'),
          desc:'Recordatorio de matrícula del Máster Ejecutivo. Consulta la convocatoria y sus cupos; este hito no define la apertura de inscripciones.'});
      }
    }
    return events.sort((a,b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  }

  // Estado por COHORTE, no solamente por el nombre del programa.
  // La regla de apertura comercial no se infiere de un recordatorio del calendario.
  function getRegistrationState(key, cohortId, reference) {
    const p = programs[key];
    const c = cohortId ? findCohortById(getCohorts(key),cohortId) : getDisplayedCohort(key,reference);
    const routeCohort=c && isPublicCandidate(key,c,reference) ? c : getPublishedCohort(key,reference);
    const routeQuery=routeCohort && routeCohort.market==='ES'?'?pais=ES&cohorte='+encodeURIComponent(routeCohort.id):routeCohort?.registrationPending?'?cohorte='+encodeURIComponent(routeCohort.id):selectedMarket()==='ES'?'?pais=ES':'';
    const programUrl = p ? 'https://www.ibero.education' + p.url + routeQuery : 'https://www.ibero.education/registro-y-admisiones/';
    if (!p || !c) return {state:'pending',canRegister:false,cohort:null,programUrl,label:PENDING};
    const closed = !isPublicCandidate(key,c,reference);
    if (closed) return {state:'closed',canRegister:false,cohort:c,programUrl,label:'Matrículas cerradas para esta cohorte'};
    if (isRegistrationPending(c,reference)) return {state:'scheduled',canRegister:false,cohort:c,programUrl,label:'Fecha confirmada · consulta con Admisiones'};
    return {state:'open',canRegister:true,cohort:c,programUrl,label:'Matrículas abiertas'};
  }

  function eventTimes(event) {
    const p = programs[event.programId] || {};
    if (validTime(event.startTime) && validTime(event.endTime)) return [event.startTime,event.endTime];
    if (validTime(p.startTime) && validTime(p.endTime)) return [p.startTime,p.endTime];
    // Compatibilidad con sesiones históricas sin campos de hora estructurados.
    const values=Array.from(String(event.schedule||'').matchAll(/(\d{1,2}):(\d{2})\s*(AM|PM)/gi));
    if (values.length===2) return values.map(m=>pad((Number(m[1])%12)+(m[3].toUpperCase()==='PM'?12:0))+':'+m[2]);
    return null; // No exportar horas inventadas si el evento no permite resolverlas.
  }

  function getEventSessions(event) {
    if (!event || !validDate(event.start) || !validDate(event.end) || event.end<event.start) return [];
    if (event.type==='inscripcion' || event.type==='comercial') return [{date:event.start,endDate:addDays(event.end,1),allDay:true}];
    const times=eventTimes(event);
    if (!times) return [];
    const p=programs[event.programId]||{};
    const days=event.weekdays || p.weekdays || [0,1,2,3,4,5,6];
    const sessions=[];
    for (let day=event.start,count=0;day<=event.end && count<2000;day=addDays(day,1),count++) {
      if (!days.includes(weekday(day))) continue;
      const endDay=times[1]<=times[0]?addDays(day,1):day;
      const start=zonedDate(day,times[0],event.timeZone||TIME_ZONE);
      const end=zonedDate(endDay,times[1],event.timeZone||TIME_ZONE);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end<=start) continue;
      sessions.push({date:day,endDate:endDay,startTime:times[0],endTime:times[1],startUTC:start.toISOString(),endUTC:end.toISOString(),allDay:false});
    }
    return sessions;
  }

  // RFC 5545: horas absolutas UTC, fin exclusivo, escape y plegado UTF-8 a 75 octetos.
  function calendarText(value) { return String(value||'').replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,'); }
  function foldCalendarLine(value) {
    const encoder=new TextEncoder();let line='',length=0;const lines=[];
    for(const ch of String(value)) {
      const n=encoder.encode(ch).length;
      if(length+n>75){lines.push(line);line=' ';length=1;}
      line+=ch;length+=n;
    }
    lines.push(line);return lines.join('\r\n');
  }
  function buildCalendarICS(event, reference=new Date()) {
    const sessions=getEventSessions(event);
    if(!sessions.length) return '';
    const utc=value=>new Date(value).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
    const dtstamp=utc(reference);
    const slug=value=>normalize(value).replace(/[^a-z0-9-]+/g,'-').slice(0,150);
    const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Centro Iberoamericano//Programacion Academica//ES','CALSCALE:GREGORIAN','X-WR-CALNAME:'+calendarText('IBERO · '+event.title)];
    sessions.forEach(session=>{
      const kind=session.allDay?'recordatorio':'clase';
      const uid=slug(event.cohortId||event.programId||event.title)+'-'+session.date+'-'+kind+'@ibero.education';
      lines.push('BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+dtstamp);
      if(session.allDay)lines.push('DTSTART;VALUE=DATE:'+session.date.replace(/-/g,''),'DTEND;VALUE=DATE:'+session.endDate.replace(/-/g,''));
      else lines.push('DTSTART:'+utc(session.startUTC),'DTEND:'+utc(session.endUTC));
      const description=(event.desc||'')+(session.allDay?'':'\nHorario base: '+session.startTime+'–'+session.endTime+' · '+(event.timeZone||TIME_ZONE))+
        (event.link?'\nInformación del programa: '+event.link:'')+'\nEl acceso a las clases se consulta en QLASE. Este archivo no confirma ni crea una matrícula.';
      lines.push('SUMMARY:'+calendarText('IBERO · '+event.title),'DESCRIPTION:'+calendarText(description),'TRANSP:'+(session.allDay?'TRANSPARENT':'OPAQUE'));
      if(/^https?:\/\//i.test(event.link||''))lines.push('URL:'+event.link);
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');return lines.map(foldCalendarLine).join('\r\n')+'\r\n';
  }

  function eventEndTime(event) {
    if (event.endTime) return fullTime(event.endTime);
    if (event.type === 'inscripcion' || event.type === 'comercial') return '23:59:59';
    if (event.type === 'master') return '22:00:00';
    if (event.type === 'gratis') return '22:20:00';
    if (event.type === 'taller' || /9:00 AM/.test(event.schedule || '')) return '13:00:00';
    return '21:00:00';
  }
  function isEventExpired(event, reference) { return localStamp(reference,event.timeZone||TIME_ZONE) >= event.end + 'T' + eventEndTime(event); }
  function isEventActive(event, reference) {
    const startTime = event.startTime || (event.type === 'master' || event.type === 'gratis' ? '21:00' : event.type === 'taller' ? '09:00' : '19:00');
    return !isEventExpired(event, reference) && localStamp(reference,event.timeZone||TIME_ZONE) >= event.start + 'T' + fullTime(startTime);
  }
  function getDiplomaApps(reference) {
    const c = getPublishedCohort('appsDiploma', reference);
    if (!c) return null;
    return {...c,modules:getCalendarEvents().filter(e=>e.programId==='appsDiploma' && e.cohortId===c.id && e.type==='diplomado').map(e=>({start:e.start,end:e.end}))};
  }

  const schemaTemplates = new Map();
  function hydrateSchema(value, inheritedKey, reference) {
    if (Array.isArray(value)) return value.map(v=>hydrateSchema(v,inheritedKey,reference));
    if (typeof value === 'string') return renderTemplate(value,reference);
    if (!value || typeof value !== 'object') return value;
    const instance = Array.isArray(value.hasCourseInstance) ? value.hasCourseInstance[0] : value.hasCourseInstance;
    const key = programFromValue(value.url) || programFromValue(value['@id']) || programFromValue(value.name) ||
      programFromValue(instance && instance.location && instance.location.url) || inheritedKey;
    const out = {};
    Object.entries(value).forEach(([k,v])=> {out[k]=hydrateSchema(v,key,reference);});
    const type = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
    if(type.includes('Offer')&&key&&selectedMarket()==='ES'&&value.priceCurrency==='USD'&&window.IBERO_MERCADOS){
      const info=window.IBERO_MERCADOS.priceInfo(key,Number(value.price),'ES');
      if(Number.isFinite(info.value)){out.price=info.value;out.priceCurrency='EUR';out.url=key==='agents'?'https://www.paypal.com/ncp/payment/CEG8W8MVU3R9Q':window.IBERO_MERCADOS.consultationLink(key,Number(value.price));}
    }
    if(type.includes('Course') && key && !getRegistrationState(key,undefined,reference).canRegister){
      delete out.offers;
    }
    if (type.includes('Course') && key && programs[key]) {
      const cohorts = getCohorts(key).filter(c=>isPublicCandidate(key,c,reference));
      if (!cohorts.length) delete out.hasCourseInstance;
      else {
        const old = Array.isArray(value.hasCourseInstance) ? value.hasCourseInstance[0] : value.hasCourseInstance;
        const template = old || {'@type':'CourseInstance',courseMode:key==='communication'?'onsite':'online',location:{'@type':key==='communication'?'Place':'VirtualLocation',url:'https://ibero.education'+programs[key].url}};
        const instances = cohorts.map(c=>({...hydrateSchema(template,key,reference),startDate:c.start,endDate:c.end,
          ...(c.market==='ES'?{'@id':'https://www.ibero.education/productividad-automatizacion-procesos-ia/#'+c.id,
            name:'Crea Agentes IA · España · '+formatRange(c),
            startDate:zonedDate(c.start,c.startTime,c.timeZone).toISOString(),endDate:zonedDate(c.end,c.endTime,c.timeZone).toISOString(),
            courseSchedule:{'@type':'Schedule',scheduleTimezone:c.timeZone,startTime:c.startTime,endTime:c.endTime,repeatFrequency:'P1D',byDay:['Monday','Tuesday','Wednesday','Thursday']},
            offers:{'@type':'Offer',price:50,priceCurrency:'EUR',url:'https://www.paypal.com/ncp/payment/CEG8W8MVU3R9Q',description:'Precio final. Pago único de EUR 50.'}}:{})}));
        instances.forEach((instance,i)=>{if(isRegistrationPending(cohorts[i],reference))delete instance.offers;});
        out.hasCourseInstance = instances.length===1 && !Array.isArray(value.hasCourseInstance) ? instances[0] : instances;
      }
    }
    return out;
  }
  function findWithin(root, selector) {
    const found = root.querySelectorAll ? Array.from(root.querySelectorAll(selector)) : [];
    if (root.matches && root.matches(selector)) found.unshift(root);
    return found;
  }
  function syncBindings(root=document) {
    if (window.location && /^\/diplomas(?:\/|$)/.test(window.location.pathname)) return;
    findWithin(root,'[data-ibero-calendar]').forEach(el=>{
      const all=Object.keys(programs).flatMap(k=>getCohorts(k)).filter(c=>localStamp()<c.end+'T'+fullTime(c.endTime));
      const last=all.reduce((end,c)=>c.end>end?c.end:end,todayString());
      const e=dateParts(last);
      const text=el.getAttribute('data-ibero-calendar')==='year' ? todayString().slice(0,4) :
        all.length ? 'Programación vigente hasta '+MONTHS[e.month-1]+' de '+e.year : 'Próximas cohortes por confirmar';
      if(el.textContent!==text) el.textContent=text;
    });
    findWithin(root,'[data-ibero-date]').forEach(el=>{
      if (el.closest('.chat-msg-user,.chat-bubble-user,[data-ibero-ignore]')) return;
      const key=el.getAttribute('data-ibero-date');
      const market=el.getAttribute('data-ibero-market')||selectedMarket();
      const field=el.getAttribute('data-ibero-field')||'range';
      const localSchedule=el.hasAttribute('data-ibero-local-schedule')||['schedule','scheduleRegional'].includes(field);
      const text=localSchedule&&window.IBERO_MERCADOS?window.IBERO_MERCADOS.scheduleText(key):fieldText(key,field,el.getAttribute('data-ibero-format')||'long',undefined,market);
      if (el.textContent!==text) el.textContent=text;
      const state=getStatus(key,undefined,market);
      if (el.getAttribute('data-ibero-state')!==state) el.setAttribute('data-ibero-state',state);
    });
    // Convocatorias regionales visibles: no conservar fechas iniciadas en textos secundarios.
    findWithin(root,'[data-ibero-es-editions]').forEach(el=>{
      const cohorts=getCohorts('agents','ES').filter(c=>isPublicCandidate('agents',c));
      const style=el.getAttribute('data-ibero-es-editions');
      const signature=style+'|'+cohorts.map(c=>c.id).join('|');
      if(el.getAttribute('data-ibero-es-editions-rendered')===signature)return;
      el.replaceChildren();
      if(!cohorts.length)el.textContent=PENDING;
      else {
        if(style!=='text')el.appendChild(document.createTextNode('Ediciones de España: '));
        cohorts.forEach((c,i)=>{
          if(i)el.appendChild(document.createTextNode(' · '));
          if(style==='text')el.appendChild(document.createTextNode(formatRange(c,'long')));
          else {
            const link=document.createElement('a');
            link.className='inline-block underline underline-offset-4 font-semibold';
            link.setAttribute('href','?pais=ES&cohorte='+encodeURIComponent(c.id)+'#fechas');
            link.textContent=formatRange(c,'long');
            el.appendChild(link);
          }
        });
        el.appendChild(document.createTextNode('. Lun–Jue · 19:00–21:00 Madrid; 18:00–20:00 Canarias.'));
      }
      el.setAttribute('data-ibero-es-editions-rendered',signature);
    });
    // Estado comercial: solo hay "Matrículas abiertas" cuando existe una próxima cohorte confirmada.
    // El rollover público ocurre al inicio de la primera sesión de cada programa, por lo que la tarjeta salta
    // a la siguiente cohorte o queda en "Próxima cohorte por confirmar" sin invitar a pagar.
    findWithin(root,'[data-ibero-commercial-status]').forEach(el=>{
      const key=el.getAttribute('data-ibero-commercial-status');
      const open=getRegistrationState(key).canRegister;
      const text=open ? 'Matrículas Abiertas' : commercialLabel(key);
      if(el.textContent.trim()!==text) {
        const dot=el.querySelector('[data-ibero-commercial-dot]');
        if(dot) {
          Array.from(el.childNodes).filter(n=>n!==dot).forEach(n=>n.remove());
          el.appendChild(document.createTextNode(text));
        } else el.textContent=text;
      }
      el.setAttribute('data-ibero-commercial-state',open?'open':'pending');
      const dot=el.querySelector('[data-ibero-commercial-dot]');
      if(dot) dot.hidden=!open;
    });
    // Older answers in the program assistant can insert a payment link after the page has loaded.
    findWithin(root,'.chat-msg-bot a[href]:not([data-ibero-registration])').forEach(link=>{
      const href=link.getAttribute('href');
      if(!link.dataset.paypalGeneral && !/^https:\/\/www\.paypal\.com\/ncp\//.test(href) &&
         !(href==='#inversion' && /asegurar|inscrib|reservar|pagar/i.test(link.textContent)))return;
      const key=pageProgramKey();
      if(!key)return;
      link.dataset.iberoRegistration=key;
      link.dataset.registrationHref=href;
    });
    findWithin(root,'[data-ibero-registration]').forEach(el=>{
      const key=el.getAttribute('data-ibero-registration');
      const registration=getRegistrationState(key);
      const open=registration.canRegister&&el.dataset.iberoEsPaymentHidden!=='true';
      if(key==='agents') el.setAttribute('data-ibero-registration-cohort',registration.cohort?.id || '');
      el.toggleAttribute('inert',!open);
      if(el.matches('a[data-registration-href]')) {
        if(!open) el.removeAttribute('href');
        else if(!el.hasAttribute('href')) {
          const markets=window.IBERO_MERCADOS;
          const target=el.dataset.paypalGeneral && markets
            ? markets.paymentLink(el.dataset.paypalGeneral,el.dataset.paypalMx,selectedMarket())
            : el.dataset.registrationHref;
          el.setAttribute('href',target);
        }
      }
      if(!open && el.hasAttribute('data-payment-details'))el.classList.add('hidden');
      el.hidden=!open;
      // `hidden` can lose the cascade against utility display classes such as `flex`.
      // Force the commercial CTA off when there is no confirmed public cohort.
      if(!open) el.style.setProperty('display','none','important');
      else el.style.removeProperty('display');
      el.setAttribute('aria-hidden',open?'false':'true');
      if(!open) el.setAttribute('tabindex','-1');
      else if(el.getAttribute('tabindex')==='-1') el.removeAttribute('tabindex');
    });
    findWithin(root,'[data-registration-note]').forEach(el=>{
      const state=getRegistrationState(el.dataset.registrationNote);
      el.hidden=state.canRegister;
      if(!state.canRegister && el.textContent!==state.label)el.textContent=state.label;
    });
    findWithin(root,'[data-ibero-agents-admission]').forEach(el=>{
      const registration=getRegistrationState('agents');
      const scheduled=registration.state==='scheduled';
      el.hidden=!scheduled;
      if(scheduled){
        const url=new URL('/registro-y-admisiones/',window.location.origin);
        const current=new URLSearchParams(window.location.search);
        url.searchParams.set('pais',selectedMarket());
        if(current.get('zona'))url.searchParams.set('zona',current.get('zona'));
        url.searchParams.set('cohorte',registration.cohort.id);
        url.hash='inversion';
        el.setAttribute('href',url.pathname+url.search+url.hash);
        el.style.removeProperty('display');
      }else el.style.setProperty('display','none','important');
    });
    // El brochure general incluye enlaces de pago reutilizables.
    findWithin(root,'a[data-ibero-brochure-key="agents"]').forEach(el=>{
      const open=getRegistrationState('agents').canRegister;
      el.hidden=!open;
      if(!open)el.style.setProperty('display','none','important');
      else el.style.removeProperty('display');
    });
    findWithin(root,'[data-ibero-content-template]').forEach(el=>{
      const text=renderTemplate(el.getAttribute('data-ibero-content-template'));
      const attr=el.getAttribute('data-ibero-content-attribute') || 'content';
      if (attr==='textContent') {if(el.textContent!==text) el.textContent=text;}
      else if(el.getAttribute(attr)!==text) el.setAttribute(attr,text);
    });
    findWithin(root,'script[type="application/ld+json"]').forEach(el=>{
      if (!schemaTemplates.has(el)) {
        try {schemaTemplates.set(el,JSON.parse(el.getAttribute('data-ibero-json-template')||el.textContent));}
        catch (_) {return;}
      }
      const text=JSON.stringify(hydrateSchema(schemaTemplates.get(el),null));
      if (el.textContent!==text) el.textContent=text;
    });
  }
  function refreshPublishedDates(root=document) { syncBindings(root); }
  let fingerprint = '';
  function refresh() {
    // Incluir todos los mercados regionales incluso si el visitante ve otro país
    // o ha elegido expresamente una cohorte posterior a la que acaba de iniciar.
    const regional=Object.keys(programs).flatMap(key=>Object.keys(programs[key].regionalCohorts||{}).map(market=>
      key+':'+market+':'+getCohorts(key,market).filter(c=>isPublicCandidate(key,c)).map(c=>c.id).join(','))).join('|');
    const next = regional+'|'+todayString() + '|'+selectedMarket()+'|'+window.location.search+'|' + Object.keys(programs).map(k=>{
      const c=getPublishedCohort(k);
      return k+':'+(c?c.id:'pending')+':'+getRegistrationState(k).state;
    }).join('|') + '|' + getCalendarEvents().filter(e=>!isEventExpired(e)).map(e=>e.start+e.cohortId).join(',');
    if (next === fingerprint) return;
    fingerprint = next;
    syncBindings(document);
    window.dispatchEvent(new CustomEvent('ibero:programacion-actualizada',{detail:{today:todayString()}}));
  }
  const API = Object.freeze({
    version:config.version,timeZone:TIME_ZONE,isDiplomadoAppsAplazado:config.diplomadoAppsAplazado===true,
    todayString,localStamp,getCohorts,getPublishedCohort,getDisplayedCohort,getStatus,hasConfirmedPublicCohort,commercialLabel,publicRolloverMode,isPublicCandidate,formatRange,formatStart,fieldText,renderTemplate,
    programFromValue,pageProgramKey,getCalendarEvents,getDiplomaApps,addDays,weekStart,isEventExpired,isEventActive,
    getRegistrationState,getEventSessions,buildCalendarICS,zonedDate,selectedMarket,
    refreshPublishedDates,refresh,getConfigurationErrors:()=>errors.slice(),getProgramKeys:()=>Object.keys(programs),
    getProgram:key=>programs[key]?clone(programs[key]):null
  });
  window.IBERO_PROGRAMACION = API;
  updateReplacedCohortLink();
  function guardRegistration(event) {
    const target=event.target && event.target.closest && event.target.closest('[data-ibero-registration]');
    if(!target)return;
    const key=target.getAttribute('data-ibero-registration');
    const registration=getRegistrationState(key);
    const open=registration.canRegister && target.dataset.iberoEsPaymentHidden!=='true';
    const changed=key==='agents' && target.getAttribute('data-ibero-registration-cohort') !== (registration.cohort?.id || '');
    syncBindings(target);
    if(changed) refresh();
    if(!open || changed){event.preventDefault();event.stopImmediatePropagation();}
  }
  function start() {
    syncBindings(document); refresh();
    if (document.body && typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(mutations=>{
        mutations.forEach(m=>m.addedNodes.forEach(n=>{
          if (n.nodeType===1) syncBindings(n);
        }));
        for(const el of schemaTemplates.keys()) if(!el.isConnected) schemaTemplates.delete(el);
      });
      observer.observe(document.body,{childList:true,subtree:true});
    }
    // Time-based recheck also covers a tab left open at the end of a cohort.
    window.setInterval(refresh,1000);
    window.addEventListener('ibero:pais-actualizado',refresh);
    window.addEventListener('focus',refresh);
    window.addEventListener('pageshow',refresh);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden) refresh();});
    // Revalidar también antes de navegar o ejecutar un handler de pago, entre dos ticks.
    document.addEventListener('click',guardRegistration,true);
    document.addEventListener('auxclick',guardRegistration,true);
    window.addEventListener('beforeprint',()=>{refresh();syncBindings(document);});
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start,{once:true});
  else start();
})();


