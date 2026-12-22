/**
 * Agendakader — agenda en foto's doorgeven aan de webpagina
 *
 * Geeft de afspraken van vandaag en morgen door, plus de foto's van personen
 * wier naam in een afspraak staat. Foto's staan in een Drive-map; de bestandsnaam
 * is de naam van de persoon (bijvoorbeeld "Jan.jpg").
 *
 * Met ?dia=1 achter het adres geeft het script in plaats daarvan de foto's voor de
 * diavoorstelling (tweede map) en de afbeelding van het weekmenu van het rusthuis.
 */

// Agenda-ID: Google Agenda > instellingen van de agenda > "Agenda integreren" > Agenda-ID
const AGENDA_ID = 'PLAK_HIER_DE_AGENDA_ID@group.calendar.google.com';

// ID van de Drive-map met foto's (het laatste stuk van het adres van de map)
const FOTOMAP_ID = 'PLAK_HIER_DE_MAP_ID';

// Tweede map: foto's voor de diavoorstelling (rustige momenten)
const DIA_MAP_ID = 'PLAK_HIER_DE_DIA_MAP_ID';
const MAX_DIA_FOTOS = 12;        // meer foto's maakt het gegevensadres te zwaar voor het kader
const MAX_DIA_BYTES = 450000;    // grotere foto's worden eerst verkleind via een miniatuur

// Pagina van het rusthuis waar het weekmenu als afbeelding op staat
const MENU_PAGINA = 'https://www.zorg-saam.be/sint-rafael/ons-aanbod/seniorenrestaurant';
const MENU_SITE = 'https://www.zorg-saam.be';

// Foto's groter dan dit worden overgeslagen (te zwaar voor het kader). 1,5 MB.
const MAX_FOTO_BYTES = 1500000;

function doGet(e) {
  // ?dia=1 geeft enkel de diavoorstelling terug (de pagina vraagt dat zelden op, want het is zwaar)
  if (e && e.parameter && e.parameter.dia === '1') {
    return json({ slides: dia(), menu: menu(), generated: new Date().toISOString() });
  }

  const agenda = CalendarApp.getCalendarById(AGENDA_ID);
  if (!agenda) {
    return json({ error: 'Agenda niet gevonden. Controleer AGENDA_ID.' });
  }

  // Vandaag 00:00 tot overmorgen 00:00 (tijdzone van het project)
  const nu = new Date();
  const begin = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate());
  const einde = new Date(begin);
  einde.setDate(einde.getDate() + 2);

  const events = agenda.getEvents(begin, einde).map(function (e) {
    return {
      title: e.getTitle(),
      start: e.getStartTime().toISOString(),
      end: e.getEndTime().toISOString(),
      allDay: e.isAllDayEvent()
    };
  });

  const photos = fotosVoor(events.map(function (e) { return e.title; }));

  return json({ events: events, photos: photos, generated: nu.toISOString() });
}

// Foto's voor de diavoorstelling: maximaal MAX_DIA_FOTOS, op bestandsnaam gesorteerd
function dia() {
  const lijst = [];
  let map;
  try { map = DriveApp.getFolderById(DIA_MAP_ID); } catch (err) { return lijst; }
  const bestanden = map.getFiles();
  const alle = [];
  while (bestanden.hasNext()) {
    const f = bestanden.next();
    if (f.getMimeType().indexOf('image/') === 0) alle.push(f);
  }
  alle.sort(function (a, b) { return a.getName().localeCompare(b.getName()); });
  alle.slice(0, MAX_DIA_FOTOS).forEach(function (f) {
    try {
      let blob = f.getBlob();
      if (f.getSize() > MAX_DIA_BYTES) {
        // Verkleinde versie (breedte 1000 px) via Drive; lukt dat niet, dan slaan we de foto over
        const r = UrlFetchApp.fetch('https://drive.google.com/thumbnail?id=' + f.getId() + '&sz=w1000',
          { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
        if (r.getResponseCode() === 200) {
          blob = r.getBlob();
        } else if (f.getSize() > MAX_FOTO_BYTES) {
          Logger.log('Foto overgeslagen (te groot): ' + f.getName()); return;
        }  // anders: de originele foto gebruiken, die is nog net licht genoeg
      }
      lijst.push({ naam: f.getName().replace(/\.[^.]+$/, ''),
                   src: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) });
    } catch (err) { Logger.log('Foto overgeslagen: ' + f.getName() + ' ' + err); }
  });
  return lijst;
}

// Weekmenu van het rusthuis: zoekt op de pagina naar de afbeelding van deze week (bv. .../week-52.png).
// Vindt het script geen afbeelding voor de huidige week, dan geeft het niets terug (liever geen menu dan een oud menu).
function menu() {
  try {
    const r = UrlFetchApp.fetch(MENU_PAGINA, { muteHttpExceptions: true, followRedirects: true });
    if (r.getResponseCode() !== 200) { Logger.log('Menupagina gaf ' + r.getResponseCode()); return null; }
    const html = r.getContentText();
    const week = isoWeek(new Date());
    const re = /(?:https?:)?(?:\/\/(?:www\.)?zorg-saam\.be)?(\/public\/[^"'\s)<>]*?week[-_ ]?0*(\d{1,2})[^"'\s)<>]*?\.(?:png|jpe?g|webp))/gi;
    let m, gevonden = null;
    while ((m = re.exec(html)) !== null) {
      Logger.log('Menu-afbeelding gevonden: ' + m[1]);
      if (parseInt(m[2], 10) === week) { gevonden = m[1]; break; }
    }
    if (!gevonden) { Logger.log('Geen menu gevonden voor week ' + week); return null; }
    return { url: MENU_SITE + gevonden.replace(/ /g, '%20'), week: week };
  } catch (err) {
    Logger.log('Menu ophalen mislukt: ' + err);
    return null;
  }
}

// ISO-weeknummer (maandag is de eerste dag van de week)
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const j = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - j) / 86400000 + 1) / 7);
}

// Zoekt in de fotomap naar foto's van personen die in een van de titels voorkomen
function fotosVoor(titels) {
  const result = {};
  if (!titels.length || FOTOMAP_ID.indexOf('PLAK_HIER') === 0) return result;

  let map;
  try { map = DriveApp.getFolderById(FOTOMAP_ID); } catch (err) { return result; }

  const bestanden = map.getFiles();
  while (bestanden.hasNext()) {
    const f = bestanden.next();
    const mime = f.getMimeType();
    if (mime.indexOf('image/') !== 0) continue;
    const naam = f.getName().replace(/\.[^.]+$/, '').trim();
    if (!naam) continue;
    if (!titels.some(function (t) { return bevatNaam(t, naam); })) continue;
    if (f.getSize() > MAX_FOTO_BYTES) {
      Logger.log('Foto te groot, overgeslagen: ' + f.getName());
      continue;
    }
    result[naam] = 'data:' + mime + ';base64,' + Utilities.base64Encode(f.getBlob().getBytes());
  }
  return result;
}

// Staat de naam als los woord in de titel? ("Jan" past bij "Jan komt", niet bij "Janssens")
function bevatNaam(titel, naam) {
  const esc = naam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^\\p{L}])' + esc + '([^\\p{L}]|$)', 'iu').test(titel);
}

function json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// Testfunctie: kies "test" bovenaan en klik op Uitvoeren om te zien wat er doorgegeven wordt
function test() {
  const inhoud = doGet().getContent();
  const dia1 = doGet({ parameter: { dia: '1' } }).getContent();
  const d = JSON.parse(dia1);
  Logger.log('Diavoorstelling: ' + d.slides.length + ' foto(\'s), ' + Math.round(dia1.length / 1024) + ' KB, menu: ' + (d.menu ? d.menu.url : 'geen'));
  // Foto's inkorten in het logboek, anders wordt het onleesbaar
  Logger.log(inhoud.replace(/base64,[A-Za-z0-9+\/=]{40,}/g, 'base64,…'));
}
