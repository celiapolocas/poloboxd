/**
 * POLOBOXD — Backend en Google Apps Script
 *
 * SETUP:
 * 1. Crea un Google Sheet nuevo (vacío).
 * 2. En él, Extensiones > Apps Script.
 * 3. Borra el contenido de Code.gs y pega TODO este archivo.
 * 4. Ejecuta la función `setup` una vez desde el editor (▶️) para crear las
 *    pestañas necesarias. Te pedirá autorización, acéptala.
 * 5. Implementar > Nueva implementación > tipo "Aplicación web".
 *    - Ejecutar como: Yo
 *    - Quién tiene acceso: Cualquier usuario
 * 6. Copia la URL que te da (termina en /exec) — esa es tu APPS_SCRIPT_URL
 *    para pegar en app.js.
 *
 * Cada vez que edites este script tendrás que hacer "Nueva implementación"
 * de nuevo (o "Gestionar implementaciones" > editar > nueva versión) para
 * que los cambios se publiquen.
 */

const SWIPES_SHEET = 'Swipes';
const WATCHLIST_SHEET = 'Watchlist';

function setup(){
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if(!ss.getSheetByName(SWIPES_SHEET)){
    const s = ss.insertSheet(SWIPES_SHEET);
    s.appendRow(['key','id','title','year','action','source','rating','genre_ids','ts']);
  }
  if(!ss.getSheetByName(WATCHLIST_SHEET)){
    const w = ss.insertSheet(WATCHLIST_SHEET);
    w.appendRow(['title','year']);
  }
  // borra la hoja "Hoja 1" / "Sheet1" por defecto si sigue vacía
  const def = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if(def && def.getLastRow() === 0) ss.deleteSheet(def);
}

function doGet(e){
  const action = e.parameter.action;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if(action === 'getSwipes'){
    return jsonOut(readSheet(ss.getSheetByName(SWIPES_SHEET)));
  }
  if(action === 'getWatchlist'){
    return jsonOut(readSheet(ss.getSheetByName(WATCHLIST_SHEET)));
  }
  return jsonOut({error:'acción no reconocida'});
}

function doPost(e){
  const body = JSON.parse(e.postData.contents);
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  if(body.type === 'swipe'){
    upsertSwipe(ss.getSheetByName(SWIPES_SHEET), body.entry);
    return jsonOut({ok:true});
  }
  if(body.type === 'importSwipes'){
    const sheet = ss.getSheetByName(SWIPES_SHEET);
    body.entries.forEach(entry => upsertSwipe(sheet, entry));
    return jsonOut({ok:true, count: body.entries.length});
  }
  if(body.type === 'setWatchlist'){
    const sheet = ss.getSheetByName(WATCHLIST_SHEET);
    sheet.clearContents();
    sheet.appendRow(['title','year']);
    const rows = body.items.map(i => [i.title, i.year]);
    if(rows.length) sheet.getRange(2,1,rows.length,2).setValues(rows);
    return jsonOut({ok:true, count: rows.length});
  }
  return jsonOut({error:'tipo no reconocido'});
}

function upsertSwipe(sheet, entry){
  const key = entry.key || `${entry.title}|${entry.year}`;
  const data = sheet.getDataRange().getValues();
  for(let i=1; i<data.length; i++){
    if(data[i][0] === key){
      sheet.getRange(i+1, 1, 1, 9).setValues([[
        key, entry.id||'', entry.title||'', entry.year||'', entry.action||'',
        entry.source||'', entry.rating||'', JSON.stringify(entry.genre_ids||[]), entry.ts||Date.now()
      ]]);
      return;
    }
  }
  sheet.appendRow([
    key, entry.id||'', entry.title||'', entry.year||'', entry.action||'',
    entry.source||'', entry.rating||'', JSON.stringify(entry.genre_ids||[]), entry.ts||Date.now()
  ]);
}

function readSheet(sheet){
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  return data.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, i) => obj[h] = row[i]);
    return obj;
  });
}

function jsonOut(obj){
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
