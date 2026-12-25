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

  if (e && e.parameter && e.parameter.kader === '1') meldStatus(e.parameter);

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

  return json({ events: events, photos: photos, instellingen: leesInstellingen(), generated: nu.toISOString() });
}

// ===== Instellingen vanop afstand (Google Sheet) =====

// De instellingen die in de Sheet komen: [naam, beginwaarde, uitleg]. De pagina controleert zelf de waarden.
const INSTELLINGEN = [
  ['MODUS', 'auto', 'auto = foto\'s op rustige momenten, agenda = altijd de agenda, foto = altijd foto\'s'],
  ['HERLAAD', 1, 'Verhoog dit getal om de pagina op het kader opnieuw te laden (binnen 5 minuten)'],
  ['DIA_VAN_UUR', 8, 'Foto\'s vanaf dit uur (0 tot 24)'],
  ['DIA_TOT_UUR', 20, 'Foto\'s tot dit uur (0 tot 24)'],
  ['DIA_VOOR_MIN', 120, 'Agenda tonen vanaf zoveel minuten voor een afspraak'],
  ['DIA_NA_MIN', 30, 'Agenda tonen tot zoveel minuten na een afspraak'],
  ['DIA_SECONDEN', 20, 'Hoelang elke foto blijft staan (minstens 5 seconden)'],
  ['DIA_MENU_SECONDEN', 30, 'Hoelang het menu blijft staan (minstens 5 seconden)'],
  ['DIA_MENU_ELKE', 6, 'Na hoeveel foto\'s het menu terugkomt'],
  ['WEER_AAN', 'ja', 'Weer tonen: ja of nee'],
  ['TOON_NACHTSCHERM', 'nee', 'Donker nachtscherm tonen: ja of nee'],
  ['NACHT', 22, 'Nachtscherm vanaf dit uur'],
  ['OCHTEND', 7, 'Nachtscherm tot dit uur'],
  ['STANDAARD_BERICHT', '', 'Tekst onderaan als er geen bericht in de agenda staat']
];

// Eén keer uitvoeren: maakt de Sheet in je Drive en onthoudt welke het is. Het adres staat in het logboek.
function maakInstellingen() {
  const props = PropertiesService.getScriptProperties();
  const bestaand = props.getProperty('INSTELLINGEN_ID');
  if (bestaand) { Logger.log('Bestaat al: ' + SpreadsheetApp.openById(bestaand).getUrl()); return; }
  const ss = SpreadsheetApp.create('Agendakader instellingen');
  const blad = ss.getSheets()[0].setName('Instellingen');
  const rijen = [['Instelling', 'Waarde', 'Uitleg']].concat(INSTELLINGEN);
  blad.getRange(1, 1, rijen.length, 3).setValues(rijen);
  blad.getRange(1, 1, 1, 3).setFontWeight('bold');
  blad.setFrozenRows(1);
  blad.autoResizeColumns(1, 3);
  ss.insertSheet('Status').getRange(1, 1, 4, 2).setValues([
    ['Laatste contact met het kader', 'nog geen'], ['Schermgrootte', ''], ['Browserversie', ''], ['Toont nu', '']]);
  props.setProperty('INSTELLINGEN_ID', ss.getId());
  Logger.log('Sheet gemaakt: ' + ss.getUrl());
}

// { MODUS: 'auto', ... } of null als er geen Sheet is; een fout hier mag de agenda nooit tegenhouden
function leesInstellingen() {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('INSTELLINGEN_ID');
    if (!id) return null;
    const uit = {};
    SpreadsheetApp.openById(id).getSheetByName('Instellingen').getDataRange().getValues().slice(1)
      .forEach(function (r) { if (r[0]) uit[String(r[0]).trim()] = r[1]; });
    return uit;
  } catch (err) { Logger.log('Instellingen niet gelezen: ' + err); return null; }
}

// Het kader meldt zich bij elke ophaalbeurt. Alleen eenvoudige tekens, zodat niemand een formule in de Sheet kan zetten.
function meldStatus(p) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('INSTELLINGEN_ID');
    if (!id) return;
    const schoon = function (t) { return String(t || '').replace(/[^A-Za-z0-9 .]/g, '').slice(0, 40); };
    SpreadsheetApp.openById(id).getSheetByName('Status').getRange(1, 2, 4, 1).setValues([
      [new Date()], [schoon(p.scherm)], [schoon(p.browser)], [schoon(p.toont)]]);
  } catch (err) { Logger.log('Status niet bewaard: ' + err); }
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
  Logger.log('Instellingen: ' + JSON.stringify(leesInstellingen()));
  // Foto's inkorten in het logboek, anders wordt het onleesbaar
  Logger.log(inhoud.replace(/base64,[A-Za-z0-9+\/=]{40,}/g, 'base64,…'));
}
