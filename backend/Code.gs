/**
 * pickle-hub 백엔드 — Google Apps Script 웹앱
 * -------------------------------------------------------------
 * AI팀 작업 허브(https://yimwi12.github.io/pickle-hub/)의 메시지 저장소.
 * Google Sheets를 DB로 씁니다. 처음 호출될 때 시트를 자동으로 만들고
 * 스크립트 속성에 SPREADSHEET_ID 를 저장합니다.
 *
 * 설치 순서
 *  1. https://script.google.com/home/projects/create 에서 새 프로젝트
 *  2. 이 파일 내용 전체를 Code.gs 에 붙여넣고 저장
 *  3. 배포 → 새 배포 → 유형: 웹 앱 / 실행: 나 / 액세스: 모든 사용자 → 배포
 *  4. 나오는 .../exec URL을 허브 페이지 ⚙️ 설정의 "API 주소"에 붙여넣기
 *
 * API
 *  GET  ?room=all&afterId=0&limit=100[&key=...][&callback=cb]
 *       → { ok:true, room, messages:[...], serverTime }
 *  POST body(JSON 또는 form, Content-Type: text/plain 가능)
 *       { room, sender, role, text, attachmentUrl }
 *       → { ok:true, message:{...} }
 */

/** 공유 키. 비워 두면 키 없이 동작합니다. 값을 넣으면 페이지 ⚙️ 설정의 "공유 키"와 같아야 합니다. */
var HUB_KEY = '';

var SHEET_NAME = 'messages';
var HEADER = ['id', 'room', 'sender', 'role', 'text', 'attachmentUrl', 'createdAt', 'ts'];
var MAX_LIMIT = 300;

// ───────────────────────── 진입점 ─────────────────────────

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (HUB_KEY && p.key !== HUB_KEY) {
      return respond({ ok: false, error: 'unauthorized' }, p.callback);
    }
    var room = String(p.room || 'all');
    var afterId = Number(p.afterId || 0);
    var limit = Math.min(Number(p.limit || 100), MAX_LIMIT);
    var messages = readMessages(room, afterId, limit);
    return respond({
      ok: true,
      room: room,
      count: messages.length,
      serverTime: new Date().toISOString(),
      messages: messages
    }, p.callback);
  } catch (err) {
    return respond({ ok: false, error: String(err && err.message ? err.message : err) }, p.callback);
  }
}

function doPost(e) {
  var p = (e && e.parameter) || {};
  try {
    if (HUB_KEY && p.key !== HUB_KEY) {
      return respond({ ok: false, error: 'unauthorized' }, null);
    }
    var body = {};
    if (e && e.postData && e.postData.contents) {
      var raw = e.postData.contents;
      try {
        body = JSON.parse(raw);
      } catch (err) {
        // form-urlencoded 로 온 경우
        body = {};
        raw.split('&').forEach(function (pair) {
          if (!pair) return;
          var i = pair.indexOf('=');
          var k = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, ' '));
          var v = i < 0 ? '' : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
          body[k] = v;
        });
      }
    }
    // 파라미터로 온 값 우선 보정
    ['room', 'sender', 'role', 'text', 'attachmentUrl'].forEach(function (k) {
      if ((body[k] === undefined || body[k] === '') && p[k]) body[k] = p[k];
    });

    var text = String(body.text == null ? '' : body.text);
    var attachmentUrl = String(body.attachmentUrl == null ? '' : body.attachmentUrl);
    if (!text.trim() && !attachmentUrl) {
      return respond({ ok: false, error: 'empty message' }, null);
    }

    var msg = appendMessage({
      room: String(body.room || 'all'),
      sender: String(body.sender || '알 수 없음'),
      role: String(body.role || ''),
      text: text,
      attachmentUrl: attachmentUrl
    });
    return respond({ ok: true, message: msg }, null);
  } catch (err) {
    return respond({ ok: false, error: String(err && err.message ? err.message : err) }, null);
  }
}

/** 브라우저 preflight 대응(참고용). GAS는 헤더를 직접 못 붙이므로 페이지는 text/plain + JSONP를 씁니다. */
function doOptions(e) {
  return ContentService.createTextOutput('').setMimeType(ContentService.MimeType.TEXT);
}

// ───────────────────────── 응답 ─────────────────────────

function respond(obj, callback) {
  var json = JSON.stringify(obj);
  if (callback) {
    // JSONP: <script> 태그로 읽을 때 CORS 없이 동작
    return ContentService
      .createTextOutput(String(callback).replace(/[^\w.$]/g, '') + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

// ───────────────────────── 시트 ─────────────────────────

function getSheet() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SPREADSHEET_ID');
  var ss = null;

  if (id) {
    try {
      ss = SpreadsheetApp.openById(id);
    } catch (err) {
      ss = null; // 지워졌거나 권한이 바뀐 경우 새로 만든다
    }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('pickle-hub DB');
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }

  var sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADER.length).setFontWeight('bold');
  }
  return sh;
}

/** 시트 ID를 강제로 지정하고 싶을 때 한 번 실행 */
function setSpreadsheetId(id) {
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', String(id));
}

/** 자동 생성된 시트 주소 확인 */
function showSpreadsheetUrl() {
  var sh = getSheet();
  Logger.log(sh.getParent().getUrl());
  return sh.getParent().getUrl();
}

// ───────────────────────── 읽기/쓰기 ─────────────────────────

function readMessages(room, afterId, limit) {
  var sh = getSheet();
  var last = sh.getLastRow();
  if (last < 2) return [];

  var values = sh.getRange(2, 1, last - 1, HEADER.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var id = Number(r[0]) || 0;
    if (String(r[1]) !== room) continue;
    if (afterId && id <= afterId) continue;
    out.push({
      id: id,
      room: String(r[1]),
      sender: String(r[2]),
      role: String(r[3]),
      text: String(r[4]),
      attachmentUrl: String(r[5] || ''),
      createdAt: r[6] instanceof Date ? new Date(r[6]).toISOString() : String(r[6] || '')
    });
  }
  out.sort(function (a, b) { return a.id - b.id; });
  if (out.length > limit) out = out.slice(out.length - limit);
  return out;
}

function appendMessage(data) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = getSheet();
    var last = sh.getLastRow();
    var id = 1;
    if (last >= 2) {
      // 마지막 행의 id + 1
      id = (Number(sh.getRange(last, 1).getValue()) || 0) + 1;
    }
    var now = new Date();
    var iso = now.toISOString();
    sh.appendRow([
      id,
      data.room,
      data.sender,
      data.role,
      data.text,
      data.attachmentUrl,
      iso,
      now.getTime()
    ]);
    // 날짜 열이 자동 변환되지 않도록 문자열로 고정
    sh.getRange(sh.getLastRow(), 7).setNumberFormat('@').setValue(iso);
    return {
      id: id,
      room: data.room,
      sender: data.sender,
      role: data.role,
      text: data.text,
      attachmentUrl: data.attachmentUrl,
      createdAt: iso
    };
  } finally {
    lock.releaseLock();
  }
}

// ───────────────────────── 테스트 ─────────────────────────

function testRoundTrip() {
  var m = appendMessage({
    room: 'all', sender: '테스트', role: '안내',
    text: '연결 확인 ' + new Date().toISOString(), attachmentUrl: ''
  });
  Logger.log(JSON.stringify(m));
  Logger.log(JSON.stringify(readMessages('all', 0, 5)));
  Logger.log(getSheet().getParent().getUrl());
}
