/**
 * Agendakader — agenda en foto's doorgeven aan de webpagina
 *
 * Geeft de afspraken van vandaag en morgen door, plus de foto's van personen
 * wier naam in een afspraak staat. Foto's staan in een Drive-map; de bestandsnaam
 * is de naam van de persoon (bijvoorbeeld "Jan.jpg").
 */

// Agenda-ID: Google Agenda > instellingen van de agenda > "Agenda integreren" > Agenda-ID
const AGENDA_ID = 'PLAK_HIER_DE_AGENDA_ID@group.calendar.google.com';

// ID van de Drive-map met foto's (het laatste stuk van het adres van de map)
const FOTOMAP_ID = 'PLAK_HIER_DE_MAP_ID';

// Foto's groter dan dit worden overgeslagen (te zwaar voor het kader). 1,5 MB.
const MAX_FOTO_BYTES = 1500000;

function doGet() {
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
  // Foto's inkorten in het logboek, anders wordt het onleesbaar
  Logger.log(inhoud.replace(/base64,[A-Za-z0-9+\/=]{40,}/g, 'base64,…'));
}
