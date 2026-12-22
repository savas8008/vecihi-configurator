/**
 * imu_rate_page.js — Tercihler → "IMU & Döngü Hızı" sekmesi
 *
 * Kart açılışta algıladığı IMU'yu ve bağlantı yolunu init_status'ta bildirir
 * (imu: "MPU6050 (I2C)", "MPU6500 (SPI)", "LSM6DSM (dahili)", "YOK";
 * imu_spi: true/false). Bu sekme ona göre LOOP_RATE / MPU_DLPF_MODE / PID_RATE
 * seçeneklerini gösterir ve geçersiz birleşimleri kaydettirmez:
 *
 *   - I2C : jiroskop en fazla 2000 Hz (4000 hattın kapasitesini aşar).
 *   - SPI : jiroskop en fazla 4000 Hz.
 *   - 1000 Hz üstü yalnızca DLPF 0 ile (DLPF 1-5'da çipin iç hızı 1 kHz).
 *   - PID hızı jiroskop hızını aşamaz.
 *   - LSM6DSM: 500/1000 Hz, otomatik 1000; çipin jiroskop bandı en dar 173 Hz.
 *     Eski firmware'de hız kapısı yok (loop_rate 0) → ayar gösterilmez.
 *
 * IMU / hat bilinmiyorsa (bağlı değil, IMU bulunamadı) kullanıcı Donanım
 * sayfasına yönlendirilir. Değerler param_list'ten okunur, PARAM_SET ile tek
 * tek (yanıt beklenerek) yazılır; kart yeniden başlatılınca uygulanır.
 * Kart yine de açılışta ölçtüğü okuma süresine göre hızı düşürebilir — uygulanan
 * ve azami hız init_status'tan gösterilir.
 */

const IMU_RATE_PARAMS = ['LOOP_RATE', 'MPU_DLPF_MODE', 'PID_RATE'];
const IMU_RATE_STEPS  = [500, 1000, 2000, 4000];
const IMU_RATE_REC_LOOP = 1000;   // tavsiye edilen jiroskop hızı (iki hatta da)
const IMU_RATE_REC_DLPF = 3;      // 1000 Hz ve altında tavsiye edilen DLPF (~42 Hz)

let imuRateInit = null;          // son init_status verisi
let imuRateValues = {};          // kartın kayıtlı değerleri {LOOP_RATE, MPU_DLPF_MODE, PID_RATE}
let imuRateSaveQueue = [];       // sırayla yazılacak [ad, değer]
let imuRateSaveTimer = null;
let imuRateSaving = false;
let imuRateReqTimer = null;      // kayıtlı değer isteği: gecikme / yeniden deneme zamanlayıcısı
let imuRateReqTries = 0;

// Firmware bekleyen komutu TEK bayrakta tutar: aynı anda gelen iki komuttan
// yalnızca sonuncusu işlenir (GOREVLER.md B59). init_status gelince configurator
// sayfa verilerini ~1,6 sn boyunca art arda istiyor; param_list bunlarla
// çakışırsa sessizce kaybolur ve sekme "okunuyor"da kalırdı. Bu yüzden istek
// o seri bittikten sonra gönderilir ve yanıt gelmezse yeniden denenir.
const IMU_RATE_REQ_AFTER_INIT_MS = 2000;
const IMU_RATE_REQ_RETRY_MS      = 3000;
const IMU_RATE_REQ_MAX_TRIES     = 3;

function _irT(key, fb, vars) {
    return (typeof _vT === 'function') ? _vT('imurate.' + key, fb, vars) : fb;
}
function _irEl(id) { return document.getElementById(id); }

/** Algılanan IMU ve hat; bilinmiyorsa null. */
function imuRateDetected() {
    const s = imuRateInit;
    if (typeof isConnected !== 'undefined' && !isConnected) return null;
    if (!s || !s.gyro || !s.imu || s.imu === 'YOK') return null;
    const name = String(s.imu);
    const chip = name.split(' (')[0];
    const isLsm = /^LSM6DSM/i.test(name);
    const lsm  = isLsm && !s.loop_rate;   // eski firmware: sabit hız desteği yok
    const spi  = !!s.imu_spi;
    return {
        name, chip, lsm, isLsm, spi,
        bus: spi ? 'SPI' : 'I2C',
        maxLoop: spi ? 4000 : (isLsm ? 1000 : 2000),
        autoLoop: (spi || isLsm) ? 1000 : 500,
        is6500: /MPU(6500|9250|9255|6515)/.test(chip)
    };
}

/** DLPF modunun jiroskop bandı (veri sayfası), çipe göre. */
function imuRateDlpfLabel(mode, d) {
    if (d && d.isLsm) return `${mode} — ~${mode === 0 ? 237 : 173} Hz`;
    const g6050 = [256, 188, 98, 42, 20, 10, 5];
    const g6500 = [250, 184, 92, 41, 20, 10, 5];
    const hz = (d && d.is6500 ? g6500 : g6050)[mode];
    const fast = mode === 0 ? _irT('dlpf_fast', ' · iç hız 8 kHz')
                            : _irT('dlpf_slow', ' · iç hız 1 kHz');
    return `${mode} — ~${hz} Hz${fast}`;
}

function imuRateEffLoop(loop, d) { return loop > 0 ? loop : (d ? d.autoLoop : 500); }
function imuRateEffPid(pid, loopEff) { return pid > 0 ? pid : Math.min(2000, loopEff); }

/** Seçimlerin geçerliliği: {errors:[], warnings:[]} */
function imuRateValidate(loop, dlpf, pid, d) {
    const errors = [], warnings = [];
    const L = imuRateEffLoop(loop, d);
    if (L > d.maxLoop) {
        errors.push(_irT('err_bus', '{bus} hattında jiroskop hızı en fazla {max} Hz olabilir.',
                         { bus: d.bus, max: d.maxLoop }));
    }
    if (L > 1000 && dlpf !== 0) {
        errors.push(_irT('err_dlpf', '{hz} Hz için DLPF 0 gerekli (DLPF 1-5\'da çip en fazla 1000 Hz üretir).',
                         { hz: L }));
    }
    if (pid > 0 && pid > L) {
        errors.push(_irT('err_pid', 'PID hızı ({pid} Hz) jiroskop hızını ({loop} Hz) aşamaz.',
                         { pid: pid, loop: L }));
    }
    if (dlpf === 0 && !d.isLsm) {
        warnings.push(d.is6500 || d.spi
            ? _irT('warn_dlpf0_6500', 'DLPF 0: jiroskobun donanım filtresi ~250 Hz\'e açılır; titreşimi yazılım filtresi (Gyro LPF) süzer.')
            : _irT('warn_dlpf0_6050', 'DLPF 0: MPU6050\'de jiroskop VE ivmenin donanım filtresi ~256-260 Hz\'e açılır; titreşimi yazılım filtreleri süzer.'));
    }
    if (d.isLsm) {
        warnings.push(_irT('warn_lsm', 'LSM6DSM: donanım filtresinin iki kademesi var (0: ~237 Hz, 1-5: ~173 Hz). Daha dar filtreleme yazılımdan yapılır (Gyro LPF).'));
    }
    if (!d.spi && L === 2000) {
        warnings.push(_irT('warn_i2c2000', 'I2C 2000 Hz: hattın ~%62\'si IMU okumasına gider; configurator akışı açıkken taşma sayacı yükselebilir.'));
    }
    return { errors, warnings };
}

// Açıklama kutusu: Tercihler'deki diğer açıklamalarla aynı biçim
// (ör. Flaperon Droop: alert-dark + kalın başlık + numaralı liste).
const IMU_RATE_BOX_CLASS = 'alert alert-dark py-2 px-3 small mb-0 mt-2';

function imuRateShowBox(el, title, items) {
    if (!el) return;
    if (!items || !items.length) { el.className = 'd-none'; el.innerHTML = ''; return; }
    el.className = IMU_RATE_BOX_CLASS;
    el.innerHTML = `<strong>${title}</strong><ol class="mb-0 ps-3 mt-1">` +
                   items.map(i => `<li>${i}</li>`).join('') + '</ol>';
}

function imuRateFillSelect(sel, opts, value) {
    if (!sel) return;
    sel.innerHTML = '';
    opts.forEach(o => {
        const op = document.createElement('option');
        op.value = o.v;
        op.textContent = o.t;
        if (o.disabled) op.disabled = true;
        sel.appendChild(op);
    });
    sel.value = String(value);
}

/** Sekmeyi kart durumuna ve seçimlere göre çizer. */
function imuRateRender() {
    const d = imuRateDetected();
    const box = _irEl('imuRateBody'), need = _irEl('imuRateNeedHw'), lsm = _irEl('imuRateLsm');
    if (!box) return;
    const det = _irEl('imuRateDetected');
    imuRateRenderBoard(d);

    if (!d) {
        need.classList.remove('d-none'); box.classList.add('d-none'); lsm.classList.add('d-none');
        if (det) det.textContent = '—';
        return;
    }
    need.classList.add('d-none');
    if (det) det.textContent = `${d.chip} · ${d.bus}`;
    if (d.lsm) { lsm.classList.remove('d-none'); box.classList.add('d-none'); return; }
    lsm.classList.add('d-none'); box.classList.remove('d-none');

    const loopSel = _irEl('imuRateLoop'), dlpfSel = _irEl('imuRateDlpf'), pidSel = _irEl('imuRatePid');
    const have = IMU_RATE_PARAMS.every(n => typeof imuRateValues[n] === 'number');
    const loading = _irEl('imuRateLoading');
    if (loading) loading.classList.toggle('d-none', have);
    if (!have) { [loopSel, dlpfSel, pidSel].forEach(s => s && (s.disabled = true)); return; }
    [loopSel, dlpfSel, pidSel].forEach(s => s && (s.disabled = false));

    // Mevcut seçim: kullanıcı değiştirdiyse DOM'daki, yoksa karttaki
    const cur = (sel, name) => (sel && sel.dataset.touched === '1') ? parseInt(sel.value, 10) : imuRateValues[name];
    const loop = cur(loopSel, 'LOOP_RATE'), dlpf = cur(dlpfSel, 'MPU_DLPF_MODE'), pid = cur(pidSel, 'PID_RATE');

    // Jiroskop hızı seçenekleri: hattın kaldıramadığı hız seçilemez
    // TAVSİYE EDİLEN (ölçüm, 2026-12-02): jiroskop 1000 Hz — I2C'de akış kapalı
    // ~0,03 kayıp/sn, SPI'da 0; donanım filtresi (DLPF 3) korunur. 1000 üstü DLPF 0
    // ister ve filtrelemeyi yazılıma bırakır. PID: otomatik (min(2000, jiroskop)).
    const rec = ' — ' + _irT('recommended', 'Tavsiye edilen');
    const loopOpts = [{ v: 0, t: _irT('auto_loop', 'Otomatik ({hz} Hz)', { hz: d.autoLoop }) }];
    IMU_RATE_STEPS.forEach(hz => {
        const busOk = hz <= d.maxLoop;
        let t = `${hz} Hz`;
        if (!busOk) t += ' — ' + _irT('opt_bus_no', '{bus}\'de yok', { bus: d.bus });
        else if (hz > 1000) t += ' — ' + _irT('opt_needs_dlpf0', 'DLPF 0 gerekir');
        else if (hz === IMU_RATE_REC_LOOP) t += rec;
        loopOpts.push({ v: hz, t, disabled: !busOk });
    });
    // Karttaki kayıtlı değer artık geçersizse (ör. I2C'de 4000) yine görünsün ki uyarı anlaşılsın
    if (loop > d.maxLoop && !loopOpts.some(o => o.v === loop && !o.disabled)) {
        loopOpts.forEach(o => { if (o.v === loop) o.disabled = false; });
    }
    imuRateFillSelect(loopSel, loopOpts, loop);

    const L = imuRateEffLoop(loop, d);
    // Tavsiye edilen DLPF seçili jiroskop hızına bağlı: 1000 üstü 0 (zorunlu), değilse 3
    const recDlpf = L > 1000 ? 0 : IMU_RATE_REC_DLPF;
    const dlpfOpts = [];
    for (let m = 0; m <= 5; m++) dlpfOpts.push({ v: m, t: imuRateDlpfLabel(m, d) + (m === recDlpf ? rec : '') });
    imuRateFillSelect(dlpfSel, dlpfOpts, dlpf);

    const pidOpts = [{ v: 0, t: _irT('auto_pid', 'Otomatik ({hz} Hz)', { hz: imuRateEffPid(0, L) }) + rec }];
    IMU_RATE_STEPS.forEach(hz => {
        const ok = hz <= L;
        pidOpts.push({ v: hz, t: ok ? `${hz} Hz` : `${hz} Hz — ` + _irT('opt_pid_no', 'jiroskop hızını aşar'),
                       disabled: !ok && hz !== pid });
    });
    imuRateFillSelect(pidSel, pidOpts, pid);

    // Doğrulama
    const v = imuRateValidate(loop, dlpf, pid, d);
    imuRateShowBox(_irEl('imuRateErrors'), _irT('err_title', 'Geçersiz Seçim:'), v.errors);
    imuRateShowBox(_irEl('imuRateWarnings'), _irT('warn_title', 'Dikkat:'), v.warnings);

    const fixBtn = _irEl('imuRateFixDlpf');
    if (fixBtn) fixBtn.classList.toggle('d-none', !(L > 1000 && dlpf !== 0 && L <= d.maxLoop));

    const changed = loop !== imuRateValues.LOOP_RATE || dlpf !== imuRateValues.MPU_DLPF_MODE || pid !== imuRateValues.PID_RATE;
    const saveBtn = _irEl('imuRateSave');
    if (saveBtn && !imuRateSaving) saveBtn.disabled = v.errors.length > 0 || !changed;

}

/** Sol sütun: kartın açılışta bildirdiği (uygulanan) hızlar. */
function imuRateRenderBoard(d) {
    const rows = _irEl('imuRateBoardRows');
    if (!rows) return;
    const s = imuRateInit || {};
    const show = !!(d && !d.lsm && s.loop_rate);
    rows.classList.toggle('d-none', !show);
    if (!show) return;
    // init_status PID hızını ilk döngüden ÖNCE gönderir (henüz 0). 0 ise kartın
    // kayıtlı PID_RATE'i ve uygulanan jiroskop hızından hesaplanır (main.cpp
    // pid_rate_configure ile aynı kural: otomatik = min(2000, jiroskop)).
    let pidHz = s.pid_rate;
    if (!pidHz) {
        const saved = imuRateValues.PID_RATE || 0;
        pidHz = saved > 0 ? Math.min(saved, s.loop_rate) : imuRateEffPid(0, s.loop_rate);
    }
    const hz = v => (v ? `${v} Hz` : '—');
    _irEl('imuRateBoardLoop').textContent = hz(s.loop_rate);
    _irEl('imuRateBoardMax').textContent  = hz(s.loop_rate_max);
    _irEl('imuRateBoardChip').textContent = hz(s.imu_chip_hz);
    _irEl('imuRateBoardPid').textContent  = hz(pidHz);
}

/** Kullanıcı bir seçimi değiştirdi. */
function imuRateOnChange(sel) {
    sel.dataset.touched = '1';
    imuRateRender();
}

/** Kullanıcı seçimlerini unut: ekran kartın kayıtlı değerlerini gösterir. */
function imuRateClearTouched() {
    ['imuRateLoop', 'imuRateDlpf', 'imuRatePid'].forEach(id => { const s = _irEl(id); if (s) delete s.dataset.touched; });
}

/** "DLPF'i 0 yap" kısayolu. */
function imuRateFixDlpf() {
    const s = _irEl('imuRateDlpf');
    if (!s) return;
    s.value = '0';
    s.dataset.touched = '1';
    imuRateRender();
}

/** Değişen parametreleri sırayla PARAM_SET ile yazar (her biri yanıt beklenir). */
function imuRateSave() {
    const d = imuRateDetected();
    if (!d || d.lsm) return;
    const loop = parseInt(_irEl('imuRateLoop').value, 10);
    const dlpf = parseInt(_irEl('imuRateDlpf').value, 10);
    const pid  = parseInt(_irEl('imuRatePid').value, 10);
    if (imuRateValidate(loop, dlpf, pid, d).errors.length) return;   // geçersiz birleşim kaydedilmez

    imuRateSaveQueue = [];
    // DLPF önce: kart yeniden başlarken hız kuralı DLPF'e bakar (sıra NVS için önemsiz, okunurluk için)
    if (dlpf !== imuRateValues.MPU_DLPF_MODE) imuRateSaveQueue.push(['MPU_DLPF_MODE', dlpf]);
    if (loop !== imuRateValues.LOOP_RATE)     imuRateSaveQueue.push(['LOOP_RATE', loop]);
    if (pid  !== imuRateValues.PID_RATE)      imuRateSaveQueue.push(['PID_RATE', pid]);
    if (!imuRateSaveQueue.length) return;

    imuRateSaving = true;
    const btn = _irEl('imuRateSave');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>' + _irT('saving', 'Kaydediliyor…'); }
    imuRateSendNext();
}

function imuRateSendNext() {
    clearTimeout(imuRateSaveTimer);
    const next = imuRateSaveQueue[0];
    if (!next) { imuRateSaveDone(true); return; }
    const ok = (typeof sendCommand === 'function') &&
               sendCommand(JSON.stringify({ command: 'PARAM_SET', name: next[0], value: next[1] }));
    if (ok === false) { imuRateSaveDone(false); return; }
    imuRateSaveTimer = setTimeout(() => imuRateSaveDone(false), 3000);   // yanıt gelmezse dur
}

function imuRateSaveDone(success) {
    clearTimeout(imuRateSaveTimer);
    imuRateSaving = false;
    imuRateSaveQueue = [];
    const btn = _irEl('imuRateSave');
    if (btn) btn.innerHTML = '<i class="bi bi-save2 me-2"></i>' + _irT('save', 'Hız Ayarlarını Kaydet');
    imuRateShowBox(_irEl('imuRateSaved'),
        success ? _irT('saved_title', 'Kaydedildi:') : _irT('save_failed_title', 'Kaydedilemedi:'),
        success
            ? [_irT('saved', 'Yeni hızlar kart yeniden başlatılınca uygulanır (bağlantıyı kesip kartın gücünü kapatıp açın ya da reset düğmesine basın).')]
            : [_irT('save_failed', 'Kart yanıt vermedi. Bağlantıyı kontrol edip tekrar deneyin.')]);
    imuRateClearTouched();
    imuRateRender();
}

function imuRateHaveValues() {
    return IMU_RATE_PARAMS.every(n => typeof imuRateValues[n] === 'number');
}

function imuRateStopRequest() {
    clearTimeout(imuRateReqTimer);
    imuRateReqTimer = null;
}

/** Kayıtlı değerleri ister; gelmezse IMU_RATE_REQ_MAX_TRIES kez yeniden dener. */
function imuRateRequestValues(delayMs) {
    imuRateStopRequest();
    imuRateReqTries = 0;
    const attempt = () => {
        imuRateReqTimer = null;
        if (imuRateHaveValues() || !imuRateDetected()) return;
        if (typeof isConnected !== 'undefined' && !isConnected) return;
        if (imuRateReqTries >= IMU_RATE_REQ_MAX_TRIES || typeof requestParamList !== 'function') return;
        imuRateReqTries++;
        requestParamList();
        imuRateReqTimer = setTimeout(attempt, IMU_RATE_REQ_RETRY_MS);
    };
    if (delayMs > 0) imuRateReqTimer = setTimeout(attempt, delayMs);
    else attempt();
}

/* ---- Dış kancalar ---- */

/** serial_communication.js: init_status geldiğinde */
function imuRateOnInitStatus(sensors) {
    imuRateInit = sensors || null;
    imuRateValues = {};              // yeni bağlantı: kayıtlı değerler yeniden okunur
    imuRateClearTouched();
    imuRateStopRequest();
    const pane = _irEl('adv-tab-imu'), page = _irEl('advanced');
    if (pane && pane.classList.contains('active') && page && page.classList.contains('active')) {
        imuRateShowBox(_irEl('imuRateSaved'), '', []);
        imuRateRequestValues(IMU_RATE_REQ_AFTER_INIT_MS);   // sayfa verisi isteklerinden sonra
    }
    imuRateRender();
}

/** parameters.js: tam param_list alındığında */
function imuRateOnParamList(list) {
    (list || []).forEach(p => { if (IMU_RATE_PARAMS.includes(p.n)) imuRateValues[p.n] = Math.round(p.v); });
    if (imuRateHaveValues()) imuRateStopRequest();
    if (!imuRateSaving) imuRateClearTouched();   // taze liste: kayıtlı değerler gösterilir
    imuRateRender();
}

/** parameters.js: PARAM_SET yanıtı (kart yazdığı değeri bildirir) */
function imuRateOnParamSet(name, value) {
    if (!IMU_RATE_PARAMS.includes(name)) return;
    imuRateValues[name] = Math.round(value);
    if (imuRateSaving && imuRateSaveQueue.length && imuRateSaveQueue[0][0] === name) {
        imuRateSaveQueue.shift();
        imuRateSendNext();
    } else {
        imuRateRender();
    }
}

/** Sekme açıldığında: değerler yoksa iste. */
function imuRateOnTabOpen() {
    imuRateShowBox(_irEl('imuRateSaved'), '', []);
    if (!imuRateHaveValues()) imuRateRequestValues(0);
    imuRateRender();
}

// Dil değişince seçenek metinleri yeniden çizilsin
document.addEventListener('i18n:changed', () => imuRateRender());

window.imuRateOnInitStatus = imuRateOnInitStatus;
window.imuRateOnParamList  = imuRateOnParamList;
window.imuRateOnParamSet   = imuRateOnParamSet;
window.imuRateOnTabOpen    = imuRateOnTabOpen;
window.imuRateOnChange     = imuRateOnChange;
window.imuRateFixDlpf      = imuRateFixDlpf;
window.imuRateSave         = imuRateSave;
window.imuRateRender       = imuRateRender;
