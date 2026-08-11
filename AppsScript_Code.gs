/**
 * 감정 몬스터 주식회사 - Google Apps Script 백엔드
 * -------------------------------------------------
 * 이 스크립트는 이 파일이 바인딩된 Google 스프레드시트를 DB로 사용해
 * emotion_monster_app.html 프론트엔드에 JSON API(doGet/doPost)를 제공합니다.
 *
 * 배포 방법은 설정가이드.md 참고.
 *
 * 시트 구성 (없으면 자동 생성 + 헤더 세팅):
 *   학생목록, 감정단어, 학생에너지, 상황카드, 상황표현기록,
 *   감정일지, 매점상품, 구매기록, 몬스터보관함, 진화문장기록, 감정체크인기록, 설정
 *
 * v2.0 변경점: 학생목록에 진화단계/체크인쿨다운 컬럼 추가, 감정체크인기록에
 * 이모지/사용도구/도움요청 컬럼 추가(저시력 접근성 + 교사 SOS 알림 + 진화의 돌 대응).
 */

// ===== 공통 설정 =====

var SHEET_HEADERS = {
  '학생목록': ['학생이름', 'PIN', '보유에너지', '감정평균점수', '대표몬스터기록ID', '진화단계', '체크인쿨다운'],
  '감정단어': ['번호', '카테고리', '단어', '뜻'],
  '학생에너지': ['기록ID', '학생', '날짜', '활동', '획득에너지', '사용에너지'],
  '상황카드': ['상황ID', '상황설명', '감정후보1', '감정후보2', '감정후보3', '감정후보4'],
  '상황표현기록': ['기록ID', '학생', '날짜', '상황ID', '선택한감정', '작성한표현방법', '획득에너지'],
  '감정일지': ['기록ID', '학생', '날짜', '5점척도점수', '선택한감정어휘', '학교생활일지', '획득에너지'],
  '매점상품': ['상품ID', '상품명', '필요에너지', '재고수량'],
  '구매기록': ['구매ID', '학생', '날짜', '상품명', '차감에너지'],
  '몬스터보관함': ['기록ID', '학생', '날짜', '몬스터ID', '몬스터명', '몬스터이미지', '몬스터타입', '습득한감정', '진화여부'],
  '진화문장기록': ['기록ID', '학생', '날짜', '몬스터기록ID', '감정단어', '작성한문장'],
  '감정체크인기록': ['기록ID', '학생', '날짜', '시간', '색상', '이모지', '사용도구', '도움요청', '획득에너지'],
  '설정': ['key', 'value']
};

var ENERGY_POLICY = {
  MATCHING: 200,
  SITUATION: 300,
  JOURNAL: 200,
  EVOLVE: 100,
  CHECKIN: 5,
  CHECKIN_COOLDOWN_MS: 60 * 60 * 1000 // 1시간
};

// 몬스터 진화 단계 (0~5단계, PRD v2.0 §3.3) — 프론트엔드 EVOLUTION_STAGES와 동일하게 유지
var EVOLUTION_STAGES = [
  { stage: 0, name: '몬스터 알',     emoji: '🥚',   bonusPct: 0,   stoneName: null,             stoneCost: 0 },
  { stage: 1, name: '아기 몬스터',   emoji: '🐣',   bonusPct: 20,  stoneName: '1단계 진화의 돌', stoneCost: 400 },
  { stage: 2, name: '주니어 몬스터', emoji: '🐲',   bonusPct: 40,  stoneName: '2단계 진화의 돌', stoneCost: 800 },
  { stage: 3, name: '시니어 몬스터', emoji: '🐉',   bonusPct: 60,  stoneName: '3단계 진화의 돌', stoneCost: 1400 },
  { stage: 4, name: '베테랑 몬스터', emoji: '🔥🐉', bonusPct: 80,  stoneName: '4단계 진화의 돌', stoneCost: 2200 },
  { stage: 5, name: '최종 몬스터',   emoji: '👑🐉', bonusPct: 100, stoneName: '5단계 진화의 돌', stoneCost: 3200 }
];

// 저시력/색약 접근성: 4색 구역 표정 이모지 (프론트엔드 CHECKIN_ZONES와 동일)
var CHECKIN_ZONE_FACE = { blue: '😢', green: '😊', yellow: '😬', red: '😡' };
var CRISIS_ZONE_KEY = 'red';

// ===== 엔트리 포인트 =====

function doGet(e) {
  try {
    var action = (e.parameter && e.parameter.action) || 'ping';
    var result;
    switch (action) {
      case 'ping':
        result = { ok: true, message: 'pong' };
        break;
      case 'bootstrap':
        result = handleBootstrap();
        break;
      case 'login':
        result = handleLogin(e.parameter.name, e.parameter.pin);
        break;
      case 'state':
        result = handleState(e.parameter.name);
        break;
      case 'vaultMine':
        result = handleVaultMine(e.parameter.name);
        break;
      case 'vaultAll':
        result = handleVaultAll();
        break;
      case 'students':
        result = handleStudentList();
        break;
      case 'checkinToday':
        result = handleCheckinToday(e.parameter.name);
        break;
      default:
        result = { ok: false, error: '알 수 없는 action: ' + action };
    }
    return jsonOut(result);
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    var body = {};
    if (e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }
    var action = body.action;
    var result;
    switch (action) {
      case 'login':
        result = handleLogin(body.name, body.pin);
        break;
      case 'matching':
        result = handleMatching(body.name, body.words);
        break;
      case 'situation':
        result = handleSituation(body.name, body.situationId, body.emotions, body.expression, body.matchedWords);
        break;
      case 'assignMonster':
        result = handleAssignMonster(body.name, body.monster, body.emotions);
        break;
      case 'journal':
        result = handleJournal(body.name, body.score, body.emotions, body.note);
        break;
      case 'purchase':
        result = handlePurchase(body.name, body.productId);
        break;
      case 'buyStone':
        result = handleBuyStone(body.name);
        break;
      case 'evolve':
        result = handleEvolve(body.name, body.recordId, body.monster, body.sentences);
        break;
      case 'setAvatar':
        result = handleSetAvatar(body.name, body.recordId);
        break;
      case 'checkin':
        result = handleCheckin(body.name, body.color, body.tool, body.sos);
        break;
      case 'sos':
        result = handleSos(body.name, body.color);
        break;
      case 'teacherAuth':
        result = handleTeacherAuth(body.pin);
        break;
      case 'teacherAdjust':
        result = handleTeacherAdjust(body.teacherPin, body.name, body.delta, body.reason);
        break;
      default:
        result = { ok: false, error: '알 수 없는 action: ' + action };
    }
    return jsonOut(result);
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ===== 시트 유틸 =====

function getSS() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet(name) {
  var ss = getSS();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    var headers = SHEET_HEADERS[name];
    if (headers) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  } else if (sheet.getLastRow() === 0 && SHEET_HEADERS[name]) {
    var h = SHEET_HEADERS[name];
    sheet.getRange(1, 1, 1, h.length).setValues([h]);
  }
  return sheet;
}

function sheetToObjects(name) {
  var sheet = getSheet(name);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2) return [];
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  return values.map(function (row) {
    var obj = {};
    headers.forEach(function (h, i) { obj[h] = row[i]; });
    return obj;
  });
}

function appendRow(name, rowObj) {
  var sheet = getSheet(name);
  var headers = SHEET_HEADERS[name];
  var row = headers.map(function (h) {
    return rowObj.hasOwnProperty(h) ? rowObj[h] : '';
  });
  sheet.appendRow(row);
}

function findRowIndexByValue(sheet, colIndex1based, value) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  var values = sheet.getRange(2, colIndex1based, lastRow - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]) === String(value)) return i + 2; // 1-based sheet row
  }
  return -1;
}

function todayStr() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Seoul', 'yyyy-MM-dd');
}

function nowTimeStr() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Seoul', 'HH:mm');
}

function newId(prefix) {
  return prefix + '_' + Utilities.getUuid().slice(0, 8);
}

function getSetting(key, defaultVal) {
  var rows = sheetToObjects('설정');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].key) === key) return rows[i].value;
  }
  return defaultVal;
}

function ensureDefaultSettings() {
  var sheet = getSheet('설정');
  if (sheet.getLastRow() < 2) {
    appendRow('설정', { key: 'TEACHER_PIN', value: '0000' });
  }
}

/** 시트에 특정 헤더 컬럼이 없으면 맨 뒤에 추가하고, 그 1-based 컬럼 번호를 반환 (기존 시트 마이그레이션용) */
function ensureColumn(sheetName, colName) {
  var sheet = getSheet(sheetName);
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var idx = headers.indexOf(colName);
  if (idx !== -1) return idx + 1;
  sheet.getRange(1, lastCol + 1).setValue(colName);
  return lastCol + 1;
}

// ===== 학생 관련 =====

function getStudentRow(name) {
  var sheet = getSheet('학생목록');
  var idx = findRowIndexByValue(sheet, 1, name);
  if (idx === -1) return null;
  var headers = SHEET_HEADERS['학생목록'];
  var values = sheet.getRange(idx, 1, 1, headers.length).getValues()[0];
  var obj = {};
  headers.forEach(function (h, i) { obj[h] = values[i]; });
  obj.__row = idx;
  return obj;
}

function createStudent(name, pin) {
  appendRow('학생목록', { 학생이름: name, PIN: pin, 보유에너지: 0, 감정평균점수: 0, 진화단계: 0 });
  return getStudentRow(name);
}

/** 학생의 현재 진화 단계에 따른 일일 활동 에너지 배율 (PRD v2.0 §3.3) */
function getEnergyMultiplier(name) {
  var student = getStudentRow(name);
  var stage = student ? (Number(student['진화단계']) || 0) : 0;
  stage = Math.max(0, Math.min(5, stage));
  return 1 + (EVOLUTION_STAGES[stage].bonusPct / 100);
}

/** 학생 에너지 증감 + 원장 기록 (락으로 동시성 보호) */
function adjustEnergy(name, activity, gained, used) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = getSheet('학생목록');
    var idx = findRowIndexByValue(sheet, 1, name);
    if (idx === -1) throw new Error('학생을 찾을 수 없습니다: ' + name);
    var energyCell = sheet.getRange(idx, 3);
    var current = Number(energyCell.getValue()) || 0;
    var delta = (Number(gained) || 0) - (Number(used) || 0);
    var next = current + delta;
    if (next < 0) next = 0;
    energyCell.setValue(next);

    appendRow('학생에너지', {
      기록ID: newId('erg'),
      학생: name,
      날짜: todayStr(),
      활동: activity,
      획득에너지: Number(gained) || 0,
      사용에너지: Number(used) || 0
    });
    return next;
  } finally {
    lock.releaseLock();
  }
}

function hasActivityToday(name, activity) {
  var records = sheetToObjects('학생에너지');
  var today = todayStr();
  return records.some(function (r) {
    return String(r.학생) === name && String(r.날짜) === today && String(r.활동) === activity;
  });
}

function updateAvgEmotionScore(name) {
  var records = sheetToObjects('감정일지').filter(function (r) { return String(r.학생) === name; });
  if (records.length === 0) return 0;
  var sum = records.reduce(function (acc, r) { return acc + (Number(r['5점척도점수']) || 0); }, 0);
  var avg = Math.round((sum / records.length) * 10) / 10;
  var sheet = getSheet('학생목록');
  var idx = findRowIndexByValue(sheet, 1, name);
  if (idx !== -1) sheet.getRange(idx, 4).setValue(avg);
  return avg;
}

// ===== 핸들러 =====

function handleBootstrap() {
  ensureDefaultSettings();
  return {
    ok: true,
    emotionWords: sheetToObjects('감정단어'),
    situationCards: sheetToObjects('상황카드'),
    shopItems: sheetToObjects('매점상품')
  };
}

function handleLogin(name, pin) {
  name = (name || '').trim();
  pin = String(pin || '').trim();
  if (!name || pin.length !== 4) return { ok: false, error: '이름과 4자리 PIN을 입력해주세요.' };

  var student = getStudentRow(name);
  var isNew = false;
  if (!student) {
    student = createStudent(name, pin);
    isNew = true;
  } else if (String(student.PIN) !== pin) {
    return { ok: false, error: 'PIN이 일치하지 않아요. 다시 확인해주세요.' };
  }
  return {
    ok: true,
    isNew: isNew,
    student: {
      name: student.학생이름,
      energy: student.보유에너지,
      avgScore: student.감정평균점수,
      evolutionStage: Number(student['진화단계']) || 0
    }
  };
}

function handleState(name) {
  var student = getStudentRow(name);
  if (!student) return { ok: false, error: '학생을 찾을 수 없습니다.' };
  var avatar = null;
  var favId = student['대표몬스터기록ID'];
  if (favId) {
    var rec = sheetToObjects('몬스터보관함').find(function (v) {
      return String(v.기록ID) === String(favId) && String(v.학생) === name;
    });
    if (rec) avatar = { recordId: rec.기록ID, image: rec.몬스터이미지, name: rec.몬스터명 };
  }
  return {
    ok: true,
    student: { name: student.학생이름, energy: student.보유에너지, avgScore: student.감정평균점수, evolutionStage: Number(student['진화단계']) || 0 },
    doneToday: {
      matching: hasActivityToday(name, '카드매칭'),
      situation: hasActivityToday(name, '상황표현'),
      journal: hasActivityToday(name, '주식회사일지')
    },
    avatar: avatar
  };
}

/** 학생이 도감에서 고른 몬스터를 사원증 대표 아바타로 저장 */
function handleSetAvatar(name, recordId) {
  var owns = sheetToObjects('몬스터보관함').some(function (v) {
    return String(v.기록ID) === String(recordId) && String(v.학생) === name;
  });
  if (!owns) return { ok: false, error: '내 몬스터가 아니에요.' };
  var sheet = getSheet('학생목록');
  var idx = findRowIndexByValue(sheet, 1, name);
  if (idx === -1) return { ok: false, error: '학생을 찾을 수 없습니다.' };
  var col = ensureColumn('학생목록', '대표몬스터기록ID');
  sheet.getRange(idx, col).setValue(recordId);
  return { ok: true };
}

function handleMatching(name, words) {
  if (hasActivityToday(name, '카드매칭')) {
    return { ok: false, error: '오늘은 이미 카드 매칭을 완료했어요!' };
  }
  var gained = Math.round(ENERGY_POLICY.MATCHING * getEnergyMultiplier(name));
  var energy = adjustEnergy(name, '카드매칭', gained, 0);
  return { ok: true, gained: gained, energy: energy };
}

function handleSituation(name, situationId, emotions, expression, matchedWords) {
  if (hasActivityToday(name, '상황표현')) {
    return { ok: false, error: '오늘은 이미 상황 감정표현을 완료했어요!' };
  }
  var gained = Math.round(ENERGY_POLICY.SITUATION * getEnergyMultiplier(name));
  appendRow('상황표현기록', {
    기록ID: newId('sit'),
    학생: name,
    날짜: todayStr(),
    상황ID: situationId,
    선택한감정: (emotions || []).join(','),
    작성한표현방법: expression || '',
    획득에너지: gained
  });
  var energy = adjustEnergy(name, '상황표현', gained, 0);

  return { ok: true, gained: gained, energy: energy };
}

/** 몬스터 배정 (matching+situation 완료 후 프론트에서 호출) */
function handleAssignMonster(name, monster, acquiredEmotions) {
  var recordId = newId('mon');
  appendRow('몬스터보관함', {
    기록ID: recordId,
    학생: name,
    날짜: todayStr(),
    몬스터ID: monster.id,
    몬스터명: monster.name,
    몬스터이미지: monster.image,
    몬스터타입: monster.types,
    습득한감정: (acquiredEmotions || []).join(','),
    진화여부: 'N'
  });
  return { ok: true, recordId: recordId };
}

function handleJournal(name, score, emotions, note) {
  if (hasActivityToday(name, '주식회사일지')) {
    return { ok: false, error: '오늘은 이미 주식회사 일지를 작성했어요!' };
  }
  var gained = Math.round(ENERGY_POLICY.JOURNAL * getEnergyMultiplier(name));
  appendRow('감정일지', {
    기록ID: newId('jrn'),
    학생: name,
    날짜: todayStr(),
    '5점척도점수': score,
    선택한감정어휘: (emotions || []).join(','),
    학교생활일지: note || '',
    획득에너지: gained
  });
  var energy = adjustEnergy(name, '주식회사일지', gained, 0);
  var avg = updateAvgEmotionScore(name);
  return { ok: true, gained: gained, energy: energy, avgScore: avg };
}

function handlePurchase(name, productId) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var shopSheet = getSheet('매점상품');
    var idx = findRowIndexByValue(shopSheet, 1, productId);
    if (idx === -1) return { ok: false, error: '상품을 찾을 수 없습니다.' };
    var row = shopSheet.getRange(idx, 1, 1, 4).getValues()[0];
    var productName = row[1], price = Number(row[2]), stock = Number(row[3]);
    if (stock <= 0) return { ok: false, error: '재고가 없어요.' };

    var student = getStudentRow(name);
    if (!student) return { ok: false, error: '학생을 찾을 수 없습니다.' };
    if (Number(student.보유에너지) < price) return { ok: false, error: '에너지가 부족해요.' };

    shopSheet.getRange(idx, 4).setValue(stock - 1);
  } finally {
    lock.releaseLock();
  }

  var energy = adjustEnergy(name, '매점구매', 0, price);
  appendRow('구매기록', {
    구매ID: newId('buy'),
    학생: name,
    날짜: todayStr(),
    상품명: productName,
    차감에너지: price
  });
  return { ok: true, energy: energy, productName: productName };
}

/**
 * 진화의 돌 구매 — 구매 즉시 몬스터 진화 + 일일 활동 에너지 배율 증가 (PRD v2.0 §3.3).
 * 0~5단계를 순서대로만 구매 가능하며, 단계별 필요 에너지는 EVOLUTION_STAGES 참고.
 */
function handleBuyStone(name) {
  var next;
  var stage;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = getSheet('학생목록');
    var idx = findRowIndexByValue(sheet, 1, name);
    if (idx === -1) return { ok: false, error: '학생을 찾을 수 없습니다.' };
    var stageCol = ensureColumn('학생목록', '진화단계');
    stage = Number(sheet.getRange(idx, stageCol).getValue()) || 0;
    if (stage >= 5) return { ok: false, error: '이미 최종 몬스터예요! 더 이상 진화할 수 없어요.' };
    next = EVOLUTION_STAGES[stage + 1];
    var current = Number(sheet.getRange(idx, 3).getValue()) || 0;
    if (current < next.stoneCost) return { ok: false, error: '에너지가 부족해요.' };
    sheet.getRange(idx, stageCol).setValue(stage + 1);
  } finally {
    lock.releaseLock();
  }

  var energy = adjustEnergy(name, '진화의돌구매:' + next.stoneName, 0, next.stoneCost);
  appendRow('구매기록', {
    구매ID: newId('buy'),
    학생: name,
    날짜: todayStr(),
    상품명: next.stoneName,
    차감에너지: next.stoneCost
  });
  return { ok: true, energy: energy, stage: stage + 1, evolution: next };
}

/**
 * 진화 처리. 명상이 아닌 '오늘 습득한 감정 단어로 문장짓기'를 모두 완료해야 진화할 수 있음.
 * sentences: [{word, sentence}, ...] — 각 문장은 해당 단어를 포함해야 함.
 * monster: {id, name, image, types:[..]} — 프론트에서 결정한 진화 후 몬스터 정보.
 */
function handleEvolve(name, recordId, monster, sentences) {
  var sheet = getSheet('몬스터보관함');
  var idx = findRowIndexByValue(sheet, 1, recordId);
  if (idx === -1) return { ok: false, error: '몬스터 기록을 찾을 수 없습니다.' };
  var headers = SHEET_HEADERS['몬스터보관함'];
  var values = sheet.getRange(idx, 1, 1, headers.length).getValues()[0];
  var owner = values[headers.indexOf('학생')];
  var evolvedCol = headers.indexOf('진화여부') + 1;
  if (String(owner) !== String(name)) return { ok: false, error: '내 몬스터가 아니에요.' };
  if (String(values[evolvedCol - 1]) === 'Y') return { ok: false, error: '이미 진화한 몬스터예요.' };
  if (!monster || !monster.id) return { ok: false, error: '진화할 몬스터 정보가 없어요.' };
  if (!sentences || !sentences.length) return { ok: false, error: '문장을 모두 작성해주세요.' };
  for (var i = 0; i < sentences.length; i++) {
    var s = sentences[i];
    var text = String(s.sentence || '').trim();
    if (text.length < 2 || text.indexOf(s.word) === -1) {
      return { ok: false, error: '"' + s.word + '" 단어가 들어간 문장을 완성해주세요.' };
    }
  }

  var idIdx = headers.indexOf('몬스터ID') + 1;
  var nameIdx = headers.indexOf('몬스터명') + 1;
  var imgIdx = headers.indexOf('몬스터이미지') + 1;
  var typeIdx = headers.indexOf('몬스터타입') + 1;
  sheet.getRange(idx, idIdx).setValue(monster.id);
  sheet.getRange(idx, nameIdx).setValue(monster.name);
  sheet.getRange(idx, imgIdx).setValue(monster.image);
  sheet.getRange(idx, typeIdx).setValue((monster.types || []).join(','));
  sheet.getRange(idx, evolvedCol).setValue('Y');

  sentences.forEach(function (s) {
    appendRow('진화문장기록', {
      기록ID: newId('sen'), 학생: name, 날짜: todayStr(),
      몬스터기록ID: recordId, 감정단어: s.word, 작성한문장: s.sentence
    });
  });

  var energy = adjustEnergy(name, '몬스터진화', ENERGY_POLICY.EVOLVE, 0);
  return { ok: true, gained: ENERGY_POLICY.EVOLVE, energy: energy };
}

function handleVaultMine(name) {
  var all = sheetToObjects('몬스터보관함');
  return { ok: true, vault: all.filter(function (r) { return String(r.학생) === name; }) };
}

function handleVaultAll() {
  return { ok: true, vault: sheetToObjects('몬스터보관함') };
}

function handleStudentList() {
  var students = sheetToObjects('학생목록').map(function (s) {
    return { name: s.학생이름, energy: s.보유에너지, avgScore: s.감정평균점수, evolutionStage: Number(s['진화단계']) || 0 };
  });
  return { ok: true, students: students };
}

/**
 * 감정 체크인 — 하루 중 언제든, 몇 번이든 기록 가능 (활동 완료 여부 체크 없음).
 * 도구(tool) 이용은 상시·무제한이지만, 에너지는 1시간당 1회만 지급(쿨다운).
 * sos=true면 이 기록에 도움요청(Y) 표시가 남음 (실시간 알림 자체는 handleSos에서 즉시 처리).
 */
function handleCheckin(name, color, tool, sos) {
  var sheet = getSheet('학생목록');
  var idx = findRowIndexByValue(sheet, 1, name);
  if (idx === -1) return { ok: false, error: '학생을 찾을 수 없습니다.' };

  var cooldownCol = ensureColumn('학생목록', '체크인쿨다운');
  var last = Number(sheet.getRange(idx, cooldownCol).getValue()) || 0;
  var now = Date.now();
  var offCooldown = (now - last) >= ENERGY_POLICY.CHECKIN_COOLDOWN_MS;
  var gained = offCooldown ? Math.round(ENERGY_POLICY.CHECKIN * getEnergyMultiplier(name)) : 0;
  if (offCooldown) sheet.getRange(idx, cooldownCol).setValue(now);

  appendRow('감정체크인기록', {
    기록ID: newId('chk'), 학생: name, 날짜: todayStr(), 시간: nowTimeStr(),
    색상: color, 이모지: CHECKIN_ZONE_FACE[color] || '', 사용도구: tool || '-',
    도움요청: sos ? 'Y' : 'N', 획득에너지: gained
  });
  var energy = adjustEnergy(name, '감정체크인', gained, 0);
  return { ok: true, gained: gained, energy: energy };
}

/** 🚨 SOS "선생님한테 알려줄까?" — 즉시 기록 + 교사 관리자 모드 실시간 경고용 (에너지 지급 없음) */
function handleSos(name, color) {
  if (!getStudentRow(name)) return { ok: false, error: '학생을 찾을 수 없습니다.' };
  appendRow('감정체크인기록', {
    기록ID: newId('sos'), 학생: name, 날짜: todayStr(), 시간: nowTimeStr(),
    색상: color, 이모지: CHECKIN_ZONE_FACE[color] || '😡', 사용도구: '🚨 SOS 요청',
    도움요청: 'Y', 획득에너지: 0
  });
  return { ok: true };
}

/** 교사 관리자 모드 — 특정 학생의 오늘 체크인 타임라인(시간순) */
function handleCheckinToday(name) {
  var today = todayStr();
  var list = sheetToObjects('감정체크인기록')
    .filter(function (r) { return String(r.학생) === name && String(r.날짜) === today; })
    .sort(function (a, b) { return String(a.시간) < String(b.시간) ? -1 : 1; });
  return { ok: true, checkins: list };
}

function handleTeacherAuth(pin) {
  ensureDefaultSettings();
  var teacherPin = getSetting('TEACHER_PIN', '0000');
  if (String(pin) === String(teacherPin)) return { ok: true };
  return { ok: false, error: '교사 PIN이 일치하지 않아요.' };
}

function handleTeacherAdjust(teacherPin, name, delta, reason) {
  var auth = handleTeacherAuth(teacherPin);
  if (!auth.ok) return auth;

  var d = Number(delta) || 0;
  var activity = '교사수동조정' + (reason ? (':' + reason) : '');
  var energy;
  if (d >= 0) {
    energy = adjustEnergy(name, activity, d, 0);
  } else {
    energy = adjustEnergy(name, activity, 0, -d);
  }
  return { ok: true, energy: energy };
}

/**
 * 스프레드시트를 처음 만들 때 한 번 실행하면 시트 뼈대와 감정단어 100개,
 * 상황카드 샘플, 매점상품 샘플, 기본 교사 PIN을 채워줍니다.
 * (Apps Script 편집기에서 이 함수를 선택해 '실행' 하세요)
 */
function setupInitialData() {
  Object.keys(SHEET_HEADERS).forEach(function (name) { getSheet(name); });
  ensureDefaultSettings();

  if (getSheet('감정단어').getLastRow() < 2) {
    var words = [
      ['화/분노/짜증', ['화남,마음에 안 드는 일이 있어서 기분이 나빠지고 속이 부글부글 끓는 느낌이에요.']]
    ];
    // 감정단어 100개는 emotion_words_100.csv를 구글시트로 가져오기(파일>가져오기)로
    // '감정단어' 탭에 붙여넣는 방법을 권장합니다. (설정가이드.md 참고)
  }
  if (getSheet('매점상품').getLastRow() < 2) {
    appendRow('매점상품', { 상품ID: 1, 상품명: '스티커 팩', 필요에너지: 300, 재고수량: 20 });
    appendRow('매점상품', { 상품ID: 2, 상품명: '칭찬 도장', 필요에너지: 200, 재고수량: 30 });
    appendRow('매점상품', { 상품ID: 3, 상품명: '미니 간식 쿠폰', 필요에너지: 500, 재고수량: 10 });
    appendRow('매점상품', { 상품ID: 4, 상품명: '쉬는시간 5분 추가권', 필요에너지: 800, 재고수량: 5 });
    appendRow('매점상품', { 상품ID: 5, 상품명: '좋아하는 자리 앉기권', 필요에너지: 1000, 재고수량: 3 });
  }
}
