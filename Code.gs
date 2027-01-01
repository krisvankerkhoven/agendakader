/**
 * Agendakader — agenda en foto's doorgeven aan de webpagina
 *
 * Geeft de afspraken van vandaag en morgen door, plus de foto's van personen
 * wier naam in een afspraak staat. Foto's staan in een Drive-map; de bestandsnaam
 * is de naam van de persoon (bijvoorbeeld "Jan.jpg").
 *
 * Met ?dia=1 achter het adres geeft het script in plaats daarvan de foto's voor de
 * diavoorstelling (tweede map) en de maaltijden van elke dag uit het weekmenu van het rusthuis.
 */

// Verschijnt in de Sheet bij Status, zodat je ziet of de nieuwste versie echt in gebruik is
const SCRIPT_VERSIE = '1 januari 2027, versie 10';

// Agenda-ID: Google Agenda > instellingen van de agenda > "Agenda integreren" > Agenda-ID
const AGENDA_ID = 'PLAK_HIER_DE_AGENDA_ID@group.calendar.google.com';

// ID van de Drive-map met foto's (het laatste stuk van het adres van de map)
const FOTOMAP_ID = 'PLAK_HIER_DE_MAP_ID';

// Tweede map: foto's voor de diavoorstelling (rustige momenten)
const DIA_MAP_ID = 'PLAK_HIER_DE_DIA_MAP_ID';
const MAX_DIA_FOTOS = 12;        // meer foto's maakt het gegevensadres te zwaar voor het kader
const VOLGEND_DAGEN = 14;        // hoeveel dagen vooruit het eerstvolgende bezoek gezocht wordt
const OUDE_DOOS = 'oude doos';   // submap van de dia-map met oude foto's (naam van de map, hoofdletters maken niet uit)
const TEKENINGEN = 'tekeningen'; // submap van de dia-map met tekeningen; de laatst toegevoegde is de tekening van de week
const MAX_DIA_BYTES = 450000;    // grotere foto's worden eerst verkleind via een miniatuur

// Pagina van het rusthuis waar het weekmenu als afbeelding op staat
const MENU_PAGINA = 'https://www.zorg-saam.be/sint-rafael/ons-aanbod/seniorenrestaurant';
const MENU_SITE = 'https://www.zorg-saam.be';

// Gemini leest de afbeelding van het weekmenu. De sleutel staat in Projectinstellingen > Scripteigenschappen, als GEMINI_SLEUTEL.
// Lukt het eerste model niet (te druk, bestaat niet meer), dan probeert het script het volgende.
const MENU_MODELLEN = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const MENU_VRAAG = 'Dit is het weekmenu van een Belgisch rusthuis: een tabel met een rij per dag en de kolommen Ontbijt, Middagmaal en Avondmaal. ' +
  'Geef voor elke dag de volledige tekst van elke maaltijd: ontbijt (kolom Ontbijt), middag (kolom Middagmaal) en avond (kolom Avondmaal). ' +
  'Laat niets weg: ook soep, groenten, aardappelen en dessert horen erbij, in de volgorde van de tabel. Zet een komma tussen de gerechten. ' +
  'Een gerecht dat over meerdere regels loopt, is één gerecht, zonder komma ertussen. ' +
  'Schrijf met kleine letters, behalve het eerste woord van elke maaltijd en eigennamen. Verbeter duidelijke typfouten en verzin niets. ' +
  'Antwoord enkel met JSON in deze vorm, met de datum die in de tabel staat: ' +
  '{"2026-01-31": {"ontbijt": "Honing", "middag": "Preisoep, kalkoenfilet met champignonsaus, erwtjes, kroketten, vanillepudding", "avond": "Hollandse kaas, vers fruit"}}';

// Foto's groter dan dit worden overgeslagen (te zwaar voor het kader). 1,5 MB.
const MAX_FOTO_BYTES = 1500000;
const MAX_PORTRET_BYTES = 200000;   // zwaardere portretten worden eerst verkleind

function doGet(e) {
  // ?dia=1 geeft enkel de diavoorstelling terug (de pagina vraagt dat zelden op, want het is zwaar)
  if (e && e.parameter && e.parameter.dia === '1') {
    return json({ slides: dia(), menu: menu(), generated: new Date().toISOString() });
  }

  const kader = e && e.parameter && e.parameter.kader === '1' ? e.parameter : null;
  const agenda = CalendarApp.getCalendarById(AGENDA_ID);
  if (!agenda) {
    if (kader) meldStatus(kader, 'Agenda niet gevonden');
    return json({ error: 'Agenda niet gevonden. Controleer AGENDA_ID.' });
  }

  // Vandaag 00:00 tot overmorgen 00:00 (tijdzone van het project)
  const nu = new Date();
  const begin = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate());
  const einde = new Date(begin);
  einde.setDate(einde.getDate() + 2);

  const events = agenda.getEvents(begin, einde).map(alsGegevens);
  if (kader) meldStatus(kader, events.length + ' vandaag en morgen, berichten en verjaardagen inbegrepen');

  // Eerstvolgende bezoek na morgen, zodat er op stille dagen iets is om naar uit te kijken
  const ver = new Date(begin);
  ver.setDate(ver.getDate() + VOLGEND_DAGEN + 1);
  const straks = agenda.getEvents(einde, ver);
  const later = straks.filter(function (e) {
    return e.getStartTime() >= einde && !/^\s*(bericht|verjaardag|menu|verpleging)\b/i.test(e.getTitle());
  }).sort(function (a, b) { return a.getStartTime() - b.getStartTime(); });
  const volgend = later.length ? alsGegevens(later[0]) : null;

  // Verjaardagen van de komende dagen, om naar af te tellen
  const verjaardagen = straks.filter(function (e) { return /^\s*verjaardag\b/i.test(e.getTitle()); }).map(alsGegevens);

  const photos = fotosVoor(events.concat(volgend || []).map(function (e) { return e.title; }));

  return json({ events: events, volgend: volgend, verjaardagen: verjaardagen, photos: photos, instellingen: leesInstellingen(), dia: diaKenmerk(), generated: nu.toISOString() });
}

function alsGegevens(e) {
  return {
    title: e.getTitle(),
    start: e.getStartTime().toISOString(),
    end: e.getEndTime().toISOString(),
    allDay: e.isAllDayEvent()
  };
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
  ['DIA_MENU_SECONDEN', 30, 'Hoelang de agenda tussen de foto\'s blijft staan (minstens 5 seconden)'],
  ['DIA_MENU_ELKE', 6, 'Na hoeveel foto\'s de agenda even terugkomt'],
  ['FOTO_TEKST', 'nee', 'Dag, uur, weer en berichten onder de foto: ja of nee. Bij nee is de foto schermvullend'],
  ['WEER_SCHERM', 'ja', 'Apart weerscherm met grote tekst tussen de foto\'s en de agenda: ja of nee'],
  ['WEER_MORGEN_UUR', 16, 'Vanaf dit uur het weer van morgen (0 tot 24; 24 = nooit)'],
  ['VOETBAL', 'ja', 'Wedstrijden, livescore en eindstand van RSC Anderlecht: ja of nee'],
  ['VOETBAL_TOT_UUR', 12, 'De dag na de match blijft de eindstand staan tot dit uur (0 tot 24)'],
  ['MAALTIJDEN', 'ja', 'Ontbijt, lunch en avondeten in de agenda: ja of nee'],
  ['ONTBIJT_UUR', 8, 'Uur van het ontbijt (0 tot 23)'],
  ['LUNCH_UUR', 12, 'Uur van de lunch (0 tot 23)'],
  ['AVONDETEN_UUR', 17, 'Uur van het avondeten (0 tot 23)'],
  ['FOTO_NAAM', 'ja', 'Enkel met FOTO_TEKST: bestandsnaam als tekst bij de foto: ja of nee. Namen zoals IMG_1234 blijven weg'],
  ['DIA_NIEUW_ELKE', 3, 'Een nieuwe foto komt een dag lang terug na zoveel andere foto\'s'],
  ['DIA_OUD_AANTAL', 2, 'Hoeveel foto\'s per dag uit de map Oude doos komen (0 tot 12)'],
  ['TEKENING_DAGEN', 7, 'Hoeveel dagen de laatste tekening uit de map Tekeningen vaker in beeld komt (0 tot 60)'],
  ['TEKENING_ELKE', 4, 'De tekening van de week komt terug na zoveel andere foto\'s (1 tot 100)'],
  ['AFTELLEN', 'ja', 'Aftellen naar verjaardagen en feestdagen: ja of nee'],
  ['AFTEL_DAGEN', 10, 'Vanaf hoeveel dagen vooraf aftellen (1 tot 14)'],
  ['FEESTDAGEN', 'ja', 'Feestdagen tonen, met een wens op de dag zelf: ja of nee'],
  ['VOLGEND_BEZOEK', 'ja', 'Eerstvolgend bezoek tonen: ja of nee'],
  ['WEER_AAN', 'ja', 'Weer tonen: ja of nee'],
  ['DIM_AAN', 'ja', '\'s Avonds donkere kleuren: ja of nee'],
  ['DIM_VAN_UUR', 20, 'Donkere kleuren vanaf dit uur'],
  ['DIM_TOT_UUR', 8, 'Donkere kleuren tot dit uur'],
  ['TOON_NACHTSCHERM', 'nee', 'Bijna zwart scherm met enkel een nachtboodschap tonen: ja of nee'],
  ['NACHT', 22, 'Nachtscherm vanaf dit uur'],
  ['OCHTEND', 7, 'Nachtscherm tot dit uur'],
  ['STANDAARD_BERICHT', '', 'Tekst onderaan als er geen bericht in de agenda staat'],
  ['ALARM_NA_UREN', 3, 'Mail sturen als het kader zich zoveel uren niet meldt. 0 = geen mail'],
  ['ALARM_MAIL', '', 'Mailadres voor die melding. Leeg = je eigen Google-adres']
];

// Uitvoeren bij de installatie: maakt de Sheet in je Drive, onthoudt welke het is en zet de bewaking aan.
// Opnieuw uitvoeren mag altijd: je waarden blijven staan en nieuwe instellingen komen er onderaan bij.
function maakInstellingen() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);   // ontbreekt er een recht, dan vraagt Google het opnieuw
  zetBewakingAan();
  const props = PropertiesService.getScriptProperties();
  const bestaand = props.getProperty('INSTELLINGEN_ID');
  if (bestaand) {
    const boek = SpreadsheetApp.openById(bestaand);
    const lijst = boek.getSheetByName('Instellingen');
    const namen = lijst.getDataRange().getValues().map(function (r) { return String(r[0]).trim(); });
    const nieuw = INSTELLINGEN.filter(function (r) { return namen.indexOf(r[0]) < 0; });
    if (nieuw.length) lijst.getRange(namen.length + 1, 1, nieuw.length, 3).setValues(nieuw);
    Logger.log('Sheet bestond al, ' + nieuw.length + ' instelling(en) toegevoegd: ' + boek.getUrl());
    return;
  }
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

// Instellingen voor de pagina. ALARM_... blijft hier: het mailadres hoort niet in het gegevensadres.
function leesInstellingen() {
  const alle = leesSheet();
  if (alle) Object.keys(alle).forEach(function (k) { if (k.indexOf('ALARM_') === 0) delete alle[k]; });
  return alle;
}

// { MODUS: 'auto', ... } of null als er geen Sheet is; een fout hier mag de agenda nooit tegenhouden
function leesSheet() {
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
function meldStatus(p, afspraken) {
  try {
    const props = PropertiesService.getScriptProperties();
    props.setProperty('LAATSTE_CONTACT', String(Date.now()));
    const id = props.getProperty('INSTELLINGEN_ID');
    if (!id) return;
    const schoon = function (t) { return String(t || '').replace(/[^A-Za-z0-9 .]/g, '').slice(0, 40); };
    SpreadsheetApp.openById(id).getSheetByName('Status').getRange(1, 1, 7, 2).setValues([
      ['Laatste contact met het kader', Utilities.formatDate(new Date(), 'Europe/Brussels', "dd/MM 'om' HH:mm")],
      ['Schermgrootte', schoon(p.scherm)], ['Browserversie', schoon(p.browser)], ['Toont nu', schoon(p.toont)],
      ['Versie van het script', SCRIPT_VERSIE], ['Afspraken', afspraken],
      ['Weekmenu', props.getProperty('MENU_STATUS') || 'nog niet opgevraagd']]);
  } catch (err) { Logger.log('Status niet bewaard: ' + err); }
}

// ===== Mail als het kader uitvalt =====

// Laat Google elk uur bewaakKader uitvoeren (één keer instellen is genoeg)
function zetBewakingAan() {
  const loopt = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'bewaakKader'; });
  if (!loopt) ScriptApp.newTrigger('bewaakKader').timeBased().everyHours(1).create();
}

// Eén mail als het kader te lang zwijgt, en één als het terug is. Zwijgt zolang het kader zich nog nooit meldde.
function bewaakKader() {
  const props = PropertiesService.getScriptProperties();
  const laatst = Number(props.getProperty('LAATSTE_CONTACT'));
  if (!laatst) return;
  const inst = leesSheet() || {};
  const ruw = inst.ALARM_NA_UREN;
  const uren = ruw === undefined || ruw === '' || isNaN(Number(ruw)) ? 3 : Number(ruw);
  if (uren <= 0) return;
  const weg = Date.now() - laatst > uren * 3600 * 1000;
  const gemeld = props.getProperty('ALARM_VERSTUURD') === 'ja';
  if (weg === gemeld) return;
  const naar = String(inst.ALARM_MAIL || '').trim() || Session.getEffectiveUser().getEmail();
  const toen = Utilities.formatDate(new Date(laatst), 'Europe/Brussels', "dd/MM 'om' HH:mm");
  if (weg) {
    MailApp.sendEmail(naar, 'Agendakader reageert niet',
      'Het kader meldde zich het laatst op ' + toen + '.\n\n' +
      'Mogelijke oorzaken: het kader staat uit, de stekker is uit of de wifi werkt niet.\n' +
      'Vraag iemand ter plaatse om het kader uit en weer aan te zetten.\n\n' +
      'Je krijgt een nieuwe mail zodra het kader terug is.');
  } else {
    MailApp.sendEmail(naar, 'Agendakader werkt weer', 'Het kader meldde zich opnieuw, het laatst op ' + toen + '.');
  }
  props.setProperty('ALARM_VERSTUURD', weg ? 'ja' : 'nee');   // pas na het versturen, zodat een mislukte mail opnieuw geprobeerd wordt
}

// De laatst toegevoegde foto, als die minder dan 24 uur in de map staat
function nieuwsteFoto(alle, nu) { return laatsteBinnen(alle, nu, 1); }

function laatsteBinnen(alle, nu, dagen) {
  const vers = alle.filter(function (f) { return nu - f.getDateCreated() < dagen * 24 * 3600 * 1000; });
  return vers.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); })[0] || null;
}

// Kiest de foto's van vandaag. Volgorde op ID: willekeurig door elkaar, maar elke keer dezelfde.
// Elke dag schuift de keuze op met het gevraagde aantal, zodat alle foto's aan de beurt komen.
function fotosVanDeDag(alle, datum, aantal) {
  if (alle.length <= aantal) return alle;
  const lijst = alle.slice().sort(function (a, b) { return a.getId() < b.getId() ? -1 : 1; });
  const dag = Math.floor(Date.UTC(datum.getFullYear(), datum.getMonth(), datum.getDate()) / 86400000);
  const start = (dag * aantal) % lijst.length;
  return lijst.concat(lijst).slice(start, start + aantal);
}

// Verandert zodra er een foto bijkomt, weggaat of een andere naam krijgt; de pagina haalt de foto's dan meteen opnieuw op
function diaKenmerk() {
  try {
    const map = DriveApp.getFolderById(DIA_MAP_ID);
    const lijst = beeldenIn(map).concat(oudeFotos(map), tekeningenIn(map)).map(function (f) { return f.getId() + f.getName(); }).sort().join('|');
    return md5(lijst);
  } catch (err) { return ''; }
}

function beeldenIn(map) {
  const uit = [], bestanden = map.getFiles();
  while (bestanden.hasNext()) {
    const f = bestanden.next();
    if (f.getMimeType().indexOf('image/') === 0) uit.push(f);
  }
  return uit;
}

// Foto's uit de submappen "Oude doos" en "Tekeningen" van de dia-map; bestaat de submap niet, dan een lege lijst
function oudeFotos(map) { return uitSubmap(map, OUDE_DOOS); }
function tekeningenIn(map) { return uitSubmap(map, TEKENINGEN); }

function uitSubmap(map, naam) {
  const mappen = map.getFolders();
  while (mappen.hasNext()) {
    const m = mappen.next();
    if (m.getName().trim().toLowerCase() === naam) return beeldenIn(m);
  }
  return [];
}

function aantalOud() { return getalUitSheet('DIA_OUD_AANTAL', 2, MAX_DIA_FOTOS); }

// Geheel getal van 0 tot max uit de Sheet; anders de standaardwaarde
function getalUitSheet(naam, standaard, max) {
  const w = (leesSheet() || {})[naam];
  const n = w === undefined || w === '' ? standaard : Number(w);
  return n >= 0 && n <= max && n % 1 === 0 ? n : standaard;
}

// Stelt de foto's van vandaag samen: de nieuwste eerst, dan de tekening van de week, en de oude foto's verspreid
// tussen de andere. Eerdere tekeningen draaien mee met de gewone foto's.
function kiesDia(foto, oud, nu, maxOud, tekeningen, tekeningDagen) {
  const week = laatsteBinnen(tekeningen, nu, tekeningDagen);
  const gewoon = foto.concat(tekeningen.filter(function (f) { return f !== week; }));
  const isTekening = function (f) { return tekeningen.indexOf(f) >= 0; };
  const nieuw = nieuwsteFoto(foto, nu);
  const uitOud = maxOud ? fotosVanDeDag(oud, nu, maxOud) : [];
  const plaats = MAX_DIA_FOTOS - uitOud.length - (nieuw ? 1 : 0) - (week ? 1 : 0);
  const rest = plaats > 0 ? fotosVanDeDag(gewoon.filter(function (f) { return f !== nieuw; }), nu, plaats) : [];
  const keuze = rest.map(function (f) { return { f: f, tekening: isTekening(f) }; });
  uitOud.forEach(function (f, i) {
    keuze.splice(Math.floor((i + 1) * rest.length / (uitOud.length + 1)) + i, 0, { f: f, oud: true });
  });
  if (week) keuze.unshift({ f: week, tekening: true, week: true });
  if (nieuw) keuze.unshift({ f: nieuw, nieuw: true });
  return keuze.slice(0, MAX_DIA_FOTOS);
}

// Foto's voor de diavoorstelling: maximaal MAX_DIA_FOTOS, elke dag andere
// Geeft de foto zelf, of een verkleinde versie via Drive als ze zwaarder is dan maxBytes. Lukt verkleinen niet
// en is de foto te zwaar voor het kader, dan null.
function lichteFoto(f, maxBytes, breedte) {
  if (f.getSize() <= maxBytes) return f.getBlob();
  const r = UrlFetchApp.fetch('https://drive.google.com/thumbnail?id=' + f.getId() + '&sz=w' + breedte,
    { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (r.getResponseCode() === 200) return r.getBlob();
  if (f.getSize() <= MAX_FOTO_BYTES) return f.getBlob();
  Logger.log('Foto overgeslagen (te groot): ' + f.getName());
  return null;
}

function dia() {
  const lijst = [];
  let map;
  try { map = DriveApp.getFolderById(DIA_MAP_ID); } catch (err) { return lijst; }
  kiesDia(beeldenIn(map), oudeFotos(map), new Date(), aantalOud(), tekeningenIn(map), getalUitSheet('TEKENING_DAGEN', 7, 60)).forEach(function (k) {
    const f = k.f;
    try {
      const blob = lichteFoto(f, MAX_DIA_BYTES, 1000);
      if (!blob) return;
      lijst.push({ nieuw: !!k.nieuw, oud: !!k.oud, tekening: !!k.tekening, week: !!k.week, naam: f.getName().replace(/\.[^.]+$/, ''),
                   src: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) });
    } catch (err) { Logger.log('Foto overgeslagen: ' + f.getName() + ' ' + err); }
  });
  return lijst;
}

// Weekmenu van het rusthuis: zoekt op de pagina naar de afbeelding van deze week (bv. .../week-52.png).
// Op zondag ook naar die van volgende week, want 's avonds toont het kader het menu van morgen.
// Vindt het script geen afbeelding voor de huidige week, dan geeft het niets terug (liever geen menu dan een oud menu).
// Bewaart hoe het met het weekmenu staat, voor het blad Status, en zet het in het logboek
function menuStatus(tekst) {
  Logger.log('Weekmenu: ' + tekst);
  PropertiesService.getScriptProperties().setProperty('MENU_STATUS', Utilities.formatDate(new Date(), 'Europe/Brussels', "dd/MM 'om' HH:mm") + ': ' + tekst);
}

function menu() {
  try {
    const r = UrlFetchApp.fetch(MENU_PAGINA, { muteHttpExceptions: true, followRedirects: true });
    if (r.getResponseCode() !== 200) { menuStatus('pagina van het rusthuis gaf fout ' + r.getResponseCode()); return null; }
    const html = r.getContentText();
    const nu = new Date();
    const morgen = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate() + 1);
    const week = isoWeek(nu), volgende = isoWeek(morgen);
    const re = /(?:https?:)?(?:\/\/(?:www\.)?zorg-saam\.be)?(\/public\/[^"'\s)<>]*?week[-_ ]?0*(\d{1,2})[^"'\s)<>]*?\.(?:png|jpe?g|webp))/gi;
    const online = {};   // weeknummer -> adres van de afbeelding
    let m;
    while ((m = re.exec(html)) !== null) {
      const nr = parseInt(m[2], 10);
      if (!online[nr]) { online[nr] = MENU_SITE + m[1].replace(/ /g, '%20'); Logger.log('Menu-afbeelding gevonden: ' + m[1]); }
    }
    const deze = online[week] ? menuDagen(online[week], nu, 'MENU_WEEK') : null;
    if (!online[week]) menuStatus('geen menu gevonden voor week ' + week);
    if (volgende === week) return deze && { week: week, dagen: deze };
    const straks = online[volgende] ? menuDagen(online[volgende], morgen, 'MENU_WEEK_VOLGEND') : null;
    if (!online[volgende]) menuStatus('week ' + week + (deze ? ' gelezen' : ' niet gevonden') + ', week ' + volgende + ' staat nog niet online');
    return deze || straks ? { week: week, dagen: Object.assign({}, deze, straks) } : null;
  } catch (err) {
    menuStatus('ophalen mislukt: ' + String(err).slice(0, 150));
    return null;
  }
}

// Maaltijden per dag, { '2026-12-28': { ontbijt: 'Honing', middag: 'Preisoep, ...', avond: '...' } }.
// De sleutel wordt enkel gebruikt als de afbeelding veranderd is, dus normaal één keer per week. De afbeelding zelf
// vergelijken we één keer per dag, voor als het rusthuis iets verbetert. Mislukt het lezen, dan wachten we 3 uur.
const MENU_WACHT_UREN = 3;
// Bewaart onder `vak`: MENU_WEEK voor deze week, MENU_WEEK_VOLGEND voor volgende week. `dag` is een dag uit die week.
function menuDagen(url, dag, vak) {
  const props = PropertiesService.getScriptProperties();
  const vandaag = datumSleutel(new Date());
  const lees = function (v) { try { return JSON.parse(props.getProperty(v) || '{}'); } catch (err) { return {}; } };
  let m = lees(vak);
  if (m.url !== url && lees('MENU_WEEK_VOLGEND').url === url) m = lees('MENU_WEEK_VOLGEND');   // zondag al gelezen
  const bekend = m.url === url ? m.dagen || {} : {};
  const klaar = function (d) { menuStatus(Object.keys(d).length + ' dagen gelezen, tot ' + (Object.keys(d).sort().pop() || '?').split('-').reverse().slice(0, 2).join('/')); };
  if (m.url === url && m.op === vandaag) { klaar(bekend); return bekend; }
  const sleutel = props.getProperty('GEMINI_SLEUTEL');
  if (!sleutel) { menuStatus('niet gelezen, GEMINI_SLEUTEL ontbreekt bij de scripteigenschappen'); return bekend; }
  if (Date.now() - Number(props.getProperty('MENU_MISLUKT') || 0) < MENU_WACHT_UREN * 3600000) return bekend;

  const beeld = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (beeld.getResponseCode() !== 200) { menuStatus('afbeelding gaf fout ' + beeld.getResponseCode()); return bekend; }
  const blob = beeld.getBlob();
  // De vraag telt mee: verandert die in een nieuwe versie van het script, dan lezen we ook opnieuw
  const kenmerk = md5(Utilities.base64Encode(blob.getBytes()) + MENU_VRAAG);
  let dagen = m.url === url && m.kenmerk === kenmerk ? bekend : null;
  if (dagen) {
    Logger.log('Menu-afbeelding niet veranderd, sleutel niet gebruikt');
  } else {
    dagen = leesMenu(blob, sleutel, dag);
    if (!dagen) {
      props.setProperty('MENU_MISLUKT', String(Date.now()));
      menuStatus('lezen mislukt, nieuwe poging na ' + MENU_WACHT_UREN + ' uur');
      return bekend;
    }
  }
  klaar(dagen);
  props.setProperty(vak, JSON.stringify({ url: url, op: vandaag, kenmerk: kenmerk, dagen: dagen }));
  return dagen;
}

function md5(tekst) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, tekst, Utilities.Charset.UTF_8));
}

function leesMenu(blob, sleutel, dag) {
  const vraag = JSON.stringify({ contents: [{ parts: [
    { inline_data: { mime_type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) } }, { text: MENU_VRAAG }] }] });
  for (let i = 0; i < MENU_MODELLEN.length; i++) {
    try {
      const r = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + MENU_MODELLEN[i] + ':generateContent',
        { method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': sleutel }, payload: vraag, muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) { Logger.log(MENU_MODELLEN[i] + ' gaf ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200)); continue; }
      const dagen = menuUitAntwoord(JSON.parse(r.getContentText()), dag);
      if (Object.keys(dagen).length) return dagen;
      Logger.log(MENU_MODELLEN[i] + ' vond geen gerechten voor deze week');
    } catch (err) { Logger.log(MENU_MODELLEN[i] + ' mislukt: ' + err); }
  }
  return null;
}

// Houdt enkel de dagen van de week van `nu` over, zodat een oud menu nooit op het scherm komt
function menuUitAntwoord(antwoord, nu) {
  const tekst = antwoord.candidates[0].content.parts.map(function (p) { return p.thought ? '' : p.text || ''; }).join('');
  const alles = JSON.parse(tekst.slice(tekst.indexOf('{'), tekst.lastIndexOf('}') + 1));
  const dagen = {};
  for (let i = 0; i < 7; i++) {
    const sleutel = datumSleutel(new Date(nu.getFullYear(), nu.getMonth(), nu.getDate() - (nu.getDay() || 7) + 1 + i));
    const dag = {};
    ['ontbijt', 'middag', 'avond'].forEach(function (m) {
      const gerecht = alles[sleutel] && typeof alles[sleutel][m] === 'string' ? alles[sleutel][m].replace(/\s+/g, ' ').trim().slice(0, 250) : '';
      if (gerecht) dag[m] = gerecht;
    });
    if (Object.keys(dag).length) dagen[sleutel] = dag;
  }
  return dagen;
}

function datumSleutel(d) {
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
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
    try {
      const blob = lichteFoto(f, MAX_PORTRET_BYTES, 400);
      if (blob) result[naam] = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
    } catch (err) { Logger.log('Foto overgeslagen: ' + f.getName() + ' ' + err); }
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
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);   // ontbreekt er een recht, dan vraagt Google het opnieuw
  PropertiesService.getScriptProperties().deleteProperty('MENU_MISLUKT');   // meteen opnieuw proberen, niet wachten
  const inhoud = doGet().getContent();
  const dia1 = doGet({ parameter: { dia: '1' } }).getContent();
  const d = JSON.parse(dia1);
  Logger.log('Diavoorstelling: ' + d.slides.length + ' foto(\'s), waarvan ' + d.slides.filter(function (x) { return x.oud; }).length + ' uit de oude doos en ' + d.slides.filter(function (x) { return x.tekening; }).length + ' tekening(en), ' + Math.round(dia1.length / 1024) + ' KB');
  Logger.log('Maaltijden deze week: ' + (d.menu && Object.keys(d.menu.dagen).length ? JSON.stringify(d.menu.dagen) : 'niet gevonden'));
  Logger.log('Bewaking: ' + (ScriptApp.getProjectTriggers().length ? 'aan' : 'uit, voer maakInstellingen uit'));
  Logger.log('Instellingen: ' + JSON.stringify(leesInstellingen()));
  // Foto's inkorten in het logboek, anders wordt het onleesbaar
  Logger.log(inhoud.replace(/base64,[A-Za-z0-9+\/=]{40,}/g, 'base64,…'));
}
