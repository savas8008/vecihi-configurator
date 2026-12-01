// Copyright (c) 2024-2026 savas8008 - All Rights Reserved
// Bu dosyanın izinsiz kopyalanması, değiştirilmesi veya dağıtılması yasaktır.

/**
 * ============================================
 * VECİHİ CONFIGURATOR - SENSORS PAGE MODULE
 * ============================================
 * Sensörler sayfasına ait tüm JavaScript kodları
 * 
 * Bağımlılıklar:
 * - Three.js (r128) - ÖNCELİKLE YÜKLENMELİ
 * - Three.js OrbitControls
 * - Leaflet.js
 * - Bootstrap Icons
 * 
 * NOT: Bu dosya Three.js'den SONRA yüklenmelidir!
 * 
 * HTML'de sıralama:
 * <script src="three.min.js"></script>
 * <script src="OrbitControls.js"></script>
 * <script src="leaflet.js"></script>
 * <script src="js/sensors.js"></script>  <!-- Buraya -->
 * <script> ... ana kod ... </script>
 * 
 * Ana HTML'den şu değişkenlerin KALDIRILMAMASI gerekir:
 * let scene, camera, renderer, airplaneModel, controls, gridHelper;
 * const targetQuaternion = new THREE.Quaternion();
 * let map, planeMarker, flightPath, pathCoordinates;
 * 
 * Ana HTML'den şu FONKSİYONLAR silinmelidir:
 * - init3DModel()
 * - animate3D()
 * - initMap()
 * - handleQuaternionStream()
 * - handleSensorStream()
 * - activateSensorsPage()
 * - startSensorStream() / stopSensorStream()
 * - startQuaternionStream() / stopQuaternionStream()
 * - updateSensorsStreamForPage()
 */

(function() {
    'use strict';

    // Son görülen kontrol döngüsü taşma sayısı (sys.ovr artışını vurgulamak için)
    var sysLastOvr = null;

    // autoFollowPlane değişkeni yoksa tanımla
    if (typeof window.autoFollowPlane === 'undefined') {
        window.autoFollowPlane = true;
    }

    // ============================================
    // 3D MODEL FONKSİYONLARI
    // ============================================

    /**
     * @brief 3D Sahneyi (Three.js) başlatır
     */
    function init3DModel() {
        // THREE kütüphanesinin yüklendiğinden emin ol
        if (typeof THREE === 'undefined') {
            console.error('THREE.js yüklenmemiş! Lütfen sensors.js\'den önce three.min.js\'i yükleyin.');
            return;
        }

        try {
            const container = document.getElementById('3d-canvas-container');
            if (!container) {
                console.error("3D model container (#3d-canvas-container) bulunamadı.");
                return;
            }
            container.innerHTML = '';

            // Sahne oluştur - global 'scene' değişkenini kullan
            scene = new THREE.Scene();

            // Kamera - global 'camera' değişkenini kullan
            const fov = 75;
            const aspect = container.clientWidth / container.clientHeight;
            const near = 0.1;
            const far = 1000;
            camera = new THREE.PerspectiveCamera(fov, aspect, near, far);
            camera.position.set(6, 9, -12);  // arkadan/üstten bak

            // Renderer - global 'renderer' değişkenini kullan
            renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
            renderer.setSize(container.clientWidth, container.clientHeight);
            renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
            renderer.physicallyCorrectLights = true;
            renderer.toneMapping = THREE.ACESFilmicToneMapping;
            renderer.toneMappingExposure = 1.2;
            renderer.outputEncoding = THREE.sRGBEncoding;
            renderer.shadowMap.enabled = true;
            renderer.shadowMap.type = THREE.PCFSoftShadowMap;
            renderer.setAnimationLoop(animate3D);
            container.appendChild(renderer.domElement);

            scene.background = null;

            // Işıklar — PBR kaliteli aydınlatma
            const hemiLight = new THREE.HemisphereLight(0x87CEEB, 0x5c7a3e, 0.7);
            scene.add(hemiLight);

            const sunLight = new THREE.DirectionalLight(0xfff5e0, 2.0);
            sunLight.position.set(8, 12, 6);
            sunLight.castShadow = true;
            sunLight.shadow.mapSize.width  = 1024;
            sunLight.shadow.mapSize.height = 1024;
            sunLight.shadow.camera.near = 0.5;
            sunLight.shadow.camera.far  = 50;
            sunLight.shadow.camera.left   = -10;
            sunLight.shadow.camera.right  =  10;
            sunLight.shadow.camera.top    =  10;
            sunLight.shadow.camera.bottom = -10;
            scene.add(sunLight);

            const fillLight = new THREE.DirectionalLight(0xadd8e6, 0.4);
            fillLight.position.set(-5, 3, -5);
            scene.add(fillLight);


            // Orbit Controls - global 'controls' değişkenini kullan
            if (typeof THREE.OrbitControls !== 'undefined') {
                controls = new THREE.OrbitControls(camera, renderer.domElement);
                controls.enableDamping = true;
                controls.dampingFactor = 0.05;
                controls.minDistance = 3;
                controls.maxDistance = 20;
            } else {
                console.warn('OrbitControls yüklenmemiş, kamera kontrolü devre dışı.');
            }

            // Pivot: quaternion bu gruba uygulanır, model içinde (0,0,0)'da ortalı durur
            const pivot = new THREE.Group();
            pivot.position.y = 1.0;
            scene.add(pivot);

            const model = createAircraftModel();
            pivot.add(model);

            // Ölçekle
            const box = new THREE.Box3().setFromObject(model);
            const size = new THREE.Vector3();
            box.getSize(size);
            const maxDim = Math.max(size.x, size.y, size.z);
            model.scale.setScalar(16.0 / maxDim);

            // Merkezi pivot'a getir
            model.updateMatrixWorld(true);
            const box2 = new THREE.Box3().setFromObject(model);
            const center = box2.getCenter(new THREE.Vector3());
            model.position.sub(center);

            airplaneModel = pivot;

            if (controls) {
                controls.target.set(0, 1.5, 0);
                controls.update();
            }

            // Resize Observer
            const onResize = () => {
                if (!container.clientWidth || !container.clientHeight) return;
                camera.aspect = container.clientWidth / container.clientHeight;
                camera.updateProjectionMatrix();
                renderer.setSize(container.clientWidth, container.clientHeight);
            };
            new ResizeObserver(onResize).observe(container);
            onResize();

        } catch (e) {
            console.error("3D Model başlatılamadı:", e);
            if (typeof log === 'function') {
                log('❌ 3D Model başlatılamadı: ' + e.message, 'error');
            }
            const container = document.getElementById('3d-canvas-container');
            if (container) {
                container.innerHTML = '<div class="alert alert-danger">3D Model yüklenemedi. WebGL desteklenmiyor olabilir.</div>';
            }
        }
    }

    /**
     * @brief 3D animasyon döngüsü
     */
    function animate3D() {
        if (typeof renderer === 'undefined' || !renderer) return;
        if (typeof scene === 'undefined' || !scene) return;
        if (typeof camera === 'undefined' || !camera) return;

        if (typeof controls !== 'undefined' && controls) {
            controls.update();
        }

        if (typeof airplaneModel !== 'undefined' && airplaneModel &&
            typeof targetQuaternion !== 'undefined' && targetQuaternion) {
            airplaneModel.quaternion.slerp(targetQuaternion, 0.1);
        }

        // Pervane dönüşü
        if (typeof airplaneModel !== 'undefined' && airplaneModel &&
            airplaneModel.userData && airplaneModel.userData.propeller) {
            airplaneModel.userData.propeller.rotation.z += 0.18;
        }

        renderer.render(scene, camera);
    }


    // ============================================
    // HARİTA FONKSİYONLARI
    // ============================================

    /**
     * @brief Leaflet haritasını başlatır
     */
    function initMap() {
        // Global 'map' değişkeni zaten varsa çık
        if (typeof map !== 'undefined' && map) return;
        
        if (typeof L === 'undefined') {
            console.error('Leaflet.js yüklenmemiş!');
            return;
        }

        const container = document.getElementById('map-container');
        if (!container) {
            console.error('map-container bulunamadı!');
            return;
        }

        // Haritayı oluştur - global 'map' değişkenini kullan
        map = L.map('map-container').setView([39.92, 32.85], 13);

        // OpenStreetMap tile layer
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap contributors',
            maxZoom: 19
        }).addTo(map);

        // Uçak ikonu
        const planeIcon = L.divIcon({
            className: 'plane-marker-icon',
            html: '<div class="plane-icon-inner" id="map-plane-icon"><i class="bi bi-airplane-fill"></i></div>',
            iconSize: [30, 30],
            iconAnchor: [15, 15]
        });

        // Marker ve path - global değişkenleri kullan
        planeMarker = L.marker([39.92, 32.85], { icon: planeIcon }).addTo(map);
        flightPath = L.polyline([], { color: 'yellow', weight: 3 }).addTo(map);

        // Kullanıcı haritayı çekince otomatik takibi durdur
        map.on('dragstart', function() {
            window.autoFollowPlane = false;
        });

        // Uçak ikonuna tıklayınca tekrar takip et
        planeMarker.on('click', function() {
            window.autoFollowPlane = true;
            if (planeMarker) map.setView(planeMarker.getLatLng(), 15, { animate: true });
        });

        setTimeout(function() { map.invalidateSize(); }, 500);
    }

    /**
     * @brief Haritadaki uçak konumunu günceller
     */
    function updateMapPosition(lat, lon, heading) {
        if (typeof map === 'undefined' || !map) initMap();
        if (typeof planeMarker === 'undefined' || !planeMarker || lat === 0 || lon === 0) return;

        var newLatLng = [lat, lon];

        planeMarker.setLatLng(newLatLng);

        if (window.autoFollowPlane) {
            map.panTo(newLatLng);
        }

        if (heading !== undefined) {
            var iconElement = document.getElementById('map-plane-icon');
            if (iconElement) {
                iconElement.style.transform = 'rotate(' + heading + 'deg)';
            }
        }

        if (typeof pathCoordinates !== 'undefined') {
            var lastPoint = pathCoordinates.length > 0 ? pathCoordinates[pathCoordinates.length - 1] : null;
            if (!lastPoint || lastPoint[0] !== lat || lastPoint[1] !== lon) {
                pathCoordinates.push(newLatLng);
                if (typeof flightPath !== 'undefined' && flightPath) {
                    flightPath.setLatLngs(pathCoordinates);
                }
            }
        }
    }

    /**
     * @brief Uçuş izini temizler
     */
    function clearFlightPath() {
        if (typeof pathCoordinates !== 'undefined') {
            pathCoordinates.length = 0;
        }
        if (typeof flightPath !== 'undefined' && flightPath) {
            flightPath.setLatLngs([]);
        }
    }

    // ============================================
    // SENSÖR STREAM HANDLER
    // ============================================

    /**
     * @brief Quaternion (3D), Euler ve Uçuş Modu verisini işler
     */
    function handleQuaternionStream(data) {
        try {
            // 1. 3D Modeli GÜNCELLE
            if (data && data.q && Array.isArray(data.q) && data.q.length === 4) {
                var w = data.q[0], x = data.q[1], y = data.q[2], z = data.q[3];
                if (typeof targetQuaternion !== 'undefined' && targetQuaternion) {
                    targetQuaternion.set(-y, -z, x, w);
                }
            }

            // 2. Euler Açılarını GÜNCELLE
            if (data && data.euler && Array.isArray(data.euler) && data.euler.length === 3) {
                var espRoll = data.euler[0], espPitch = data.euler[1], espYaw = data.euler[2];
                var rollEl = document.getElementById('euler-roll');
                var pitchEl = document.getElementById('euler-pitch');
                var yawEl = document.getElementById('euler-yaw');

                if (rollEl) rollEl.textContent = espRoll.toFixed(1) + '°';
                if (pitchEl) pitchEl.textContent = espPitch.toFixed(1) + '°';
                if (yawEl) yawEl.textContent = espYaw.toFixed(1) + '°';
            }

            // 3. Uçuş Modu İsmi ve Renklendirme
            var currentMode = data.mode || data.flight_mode;
            if (currentMode) {
                var modeEl = document.getElementById('flight-mode-display');
                if (modeEl) {
                    modeEl.textContent = currentMode.toUpperCase();

                    var colorMap = {
                        'MANUAL': '#adb5bd',
                        'ANGLE': '#198754',
                        'HORIZON': '#20c997',
                        'RTH': '#dc3545',
                        'FAILSAFE': '#dc3545',
                        'LAUNCH': '#ffc107',
                        'CRUISE': '#0d6efd',
                        'ALT HOLD': '#6610f2'
                    };
                    var colorClass = colorMap[currentMode.toUpperCase()] || '#0dcaf0';

                    modeEl.style.color = colorClass;
                    modeEl.style.textShadow = '0 0 10px ' + colorClass + '80';

                    var modeBox = modeEl.closest('.mode-section');
                    if (modeBox) modeBox.style.borderColor = colorClass + '40';
                }
            }

            // 4. Arm Durumu
            if (data.armed !== undefined) {
                var armText = document.getElementById('arm-status-text');
                if (armText) {
                    if (data.armed === true) {
                        armText.textContent = "ARMED";
                        armText.className = "arm-status status-armed";
                    } else {
                        armText.textContent = "DISARMED";
                        armText.className = "arm-status status-disarmed";
                    }
                }
            }
        } catch (error) {
            console.error('Quaternion stream güncelleme hatası:', error);
        }
    }

    /**
     * @brief Sensör stream verisini işler (GPS, Baro, Sistem)
     */
    function handleSensorStream(data) {
        if (!data) return;

        // --- GPS Verileri ---
        var gpsLat = document.getElementById('gps-lat');
        var gpsLon = document.getElementById('gps-lon');
        var gpsSats = document.getElementById('gps-sats');
        var gpsSpeed = document.getElementById('gps-speed');
        var gpsFixBadge = document.getElementById('gps-fix-badge');

        if (gpsLat) gpsLat.value = data.lat !== undefined ? data.lat.toFixed(6) : '--';
        if (gpsLon) gpsLon.value = data.lon !== undefined ? data.lon.toFixed(6) : '--';
        if (gpsSats) gpsSats.textContent = data.sats || 0;

        if (gpsSpeed) {
            var speedKmh = (data.speed || 0) * 3.6;
            gpsSpeed.textContent = speedKmh.toFixed(1);
        }

        if (gpsFixBadge) {
            if (data.fix) {
                gpsFixBadge.textContent = "3D FIX";
                gpsFixBadge.className = "badge bg-success";
            } else {
                gpsFixBadge.textContent = "NO FIX";
                gpsFixBadge.className = "badge bg-danger";
            }
        }

        // --- Baro Verileri ---
        var sensAlt = document.getElementById('sens-alt');
        var sensVario = document.getElementById('sens-vario');

        if (sensAlt) sensAlt.textContent = data.alt !== undefined ? data.alt.toFixed(1) : '0.0';
        if (sensVario) sensVario.textContent = data.vario !== undefined ? data.vario.toFixed(1) : '0.0';

        // --- Batarya Voltajı ---
        if (data.bat !== undefined) {
            var sensBat = document.getElementById('sens-bat');
            if (sensBat) {
                sensBat.textContent = data.bat.toFixed(2);
                // Renk: 10.5V altı kırmızı, 11.1V altı sarı, üstü yeşil
                if (data.bat < 10.5) {
                    sensBat.className = 'fs-4 fw-bold text-danger';
                } else if (data.bat < 11.1) {
                    sensBat.className = 'fs-4 fw-bold text-warning';
                } else {
                    sensBat.className = 'fs-4 fw-bold text-success';
                }
            }
        }

        // --- Donanım Durum Barı ---
        if (data.hw) {
            var hwMap = {
                'hw-gyro':     { ok: data.hw.gyro,     critical: true },
                'hw-accel':    { ok: data.hw.accel,    critical: true },
                'hw-baro':     { ok: data.hw.baro,     critical: false },
                'hw-gps':      { ok: data.hw.gps,      critical: false },
                'hw-pitot':    { ok: data.hw.pitot,    critical: false },
                'hw-receiver': { ok: data.hw.receiver, critical: false }
            };
            Object.keys(hwMap).forEach(function(id) {
                var el = document.getElementById(id);
                if (!el) return;
                var state = hwMap[id];
                el.classList.remove('hw-ok', 'hw-err', 'hw-warn');
                if (state.ok) {
                    el.classList.add('hw-ok');
                } else {
                    el.classList.add(state.critical ? 'hw-err' : 'hw-warn');
                }
            });
            // IMU veri yolu sagligi: reddedilen darbe/kirpma sayaclari.
            // Normal bir kurulumda hepsi 0 kalir; sifirdan farkli olmasi I2C
            // hattinin gurultulu oldugunu gosterir (uzun kablo, ESC parazit,
            // eksik pull-up). Bu yuzden gosterge yalnizca sorun varken cikar.
            var glitchEl = document.getElementById('hw-imu-glitch');
            if (glitchEl) {
                var spikes = data.hw.gyro_spikes || 0;
                var clips  = data.hw.accel_clips || 0;
                var stuck  = data.hw.imu_stuck === true;
                if (spikes > 0 || clips > 0 || stuck) {
                    glitchEl.classList.remove('d-none', 'hw-ok', 'hw-err', 'hw-warn');
                    glitchEl.classList.add(stuck ? 'hw-err' : 'hw-warn');
                    glitchEl.setAttribute('data-label', stuck ? 'IMU DONDU' : 'IMU ' + (spikes + clips));
                    glitchEl.title = stuck
                        ? 'IMU DONMUS: ham gyro degeri degismiyor — I2C baglantisini kontrol edin'
                        : 'Reddedilen IMU darbesi: ' + spikes + ' gyro, ' + clips +
                          ' ivme. Sifirdan farkli olmasi I2C hattinin gurultulu oldugunu gosterir.';
                } else {
                    glitchEl.classList.add('d-none');
                }
            }

            var bar = document.getElementById('hwStatusBar');
            if (bar) bar.classList.remove('d-none');
        }

        // --- Hava Hızı ---
        var sensAirspeed = document.getElementById('sens-airspeed');
        var sensAirspeedSrc = document.getElementById('sens-airspeed-src');
        if (sensAirspeed) {
            if (data.airspeed !== undefined && data.airspeed_src !== 'none') {
                sensAirspeed.textContent = (data.airspeed * 3.6).toFixed(1);
            } else {
                sensAirspeed.textContent = '--';
            }
        }
        if (sensAirspeedSrc) {
            var src = data.airspeed_src || 'none';
            if (src === 'pitot') {
                sensAirspeedSrc.textContent = 'PITOT';
                sensAirspeedSrc.className = 'badge bg-success ms-1';
            } else if (src === 'virtual') {
                sensAirspeedSrc.textContent = 'VİRTÜEL';
                sensAirspeedSrc.className = 'badge bg-info ms-1';
            } else {
                sensAirspeedSrc.textContent = '-';
                sensAirspeedSrc.className = 'badge bg-secondary ms-1';
            }
        }

        // --- Harita Güncelleme ---
        if (data.lat && data.lon && data.lat !== 0 && data.lon !== 0) {
            updateMapPosition(data.lat, data.lon, data.heading);
        }

        // --- Sistem (MCU) Verileri ---
        if (data.sys) {
            var sysHz = document.getElementById('sys-hz');
            var sysHz0 = document.getElementById('sys-hz0');
            var sysTemp = document.getElementById('sys-temp');
            var sysRam = document.getElementById('sys-ram');

            if (sysHz) sysHz.textContent = data.sys.hz;

            if (sysHz0) {
                var hz0 = data.sys.hz0 || 0;
                sysHz0.textContent = hz0;
                sysHz0.className = hz0 > 0 ? "fs-4 fw-bold text-info" : "fs-4 fw-bold text-secondary";
            }

            if (sysTemp) {
                var temp = data.sys.temp.toFixed(1);
                sysTemp.textContent = temp;
                sysTemp.className = data.sys.temp > 65 ? "fs-4 fw-bold text-danger" : "fs-4 fw-bold text-warning";
            }

            if (sysRam) {
                var ramKB = (data.sys.ram / 1024).toFixed(1);
                sysRam.textContent = ramKB;
            }

            // Kontrol döngüsü: eski firmware bu alanları göndermez → satır gizli kalır.
            // ctl_tgt 0 ise kapı kapalı (LSM6DSM / IMU yok): döngü hızı = kontrol hızı.
            var ctlRow = document.getElementById('sys-ctl-row');
            if (ctlRow && data.sys.ctl_tgt !== undefined && data.sys.ctl_tgt > 0) {
                ctlRow.style.display = '';
                var ctl = data.sys.ctl || 0, tgt = data.sys.ctl_tgt, ovr = data.sys.ovr || 0;
                var ctlEl = document.getElementById('sys-ctl');
                var tgtEl = document.getElementById('sys-ctl-tgt');
                var ovrEl = document.getElementById('sys-ovr');
                if (ctlEl) {
                    ctlEl.textContent = ctl;
                    // %3'ten fazla eksik → hedef tutturulamıyor
                    ctlEl.className = (ctl < tgt * 0.97) ? 'text-warning' : 'text-white';
                }
                if (tgtEl) tgtEl.textContent = tgt;
                // PID hızı (Mahony + PID + mikser); eski firmware göndermez → satır gizli
                var pidRow = document.getElementById('sys-pid-row');
                if (pidRow) {
                    if (data.sys.pid_tgt !== undefined && data.sys.pid_tgt > 0) {
                        pidRow.style.display = '';
                        var pid = data.sys.pid || 0, ptgt = data.sys.pid_tgt;
                        var pidEl = document.getElementById('sys-pid');
                        var ptgtEl = document.getElementById('sys-pid-tgt');
                        if (pidEl) {
                            pidEl.textContent = pid;
                            pidEl.className = (pid < ptgt * 0.97) ? 'text-warning' : 'text-white';
                        }
                        if (ptgtEl) ptgtEl.textContent = ptgt;
                    } else {
                        pidRow.style.display = 'none';
                    }
                }
                if (ovrEl) {
                    // Açılıştan beri birikimli; artması bu kart/yük için LOOP_RATE'in fazla olduğunu gösterir
                    if (typeof sysLastOvr === 'number' && ovr > sysLastOvr) ovrEl.className = 'text-warning';
                    else if (ovr === 0) ovrEl.className = 'text-success';
                    ovrEl.textContent = ovr;
                    sysLastOvr = ovr;
                }
                // Taşma kaynağı (firmware: döngü profili açıkken "osd 12,seri 3")
                var srcRow = document.getElementById('sys-ovr-src-row');
                var srcEl  = document.getElementById('sys-ovr-src');
                if (srcRow && srcEl && data.sys.prof !== undefined) {
                    srcRow.style.display = '';
                    if (!data.sys.prof) {
                        srcEl.className = 'text-muted';
                        srcEl.textContent = (typeof _vT === 'function')
                            ? _vT('sensors.ovr_src_off', 'döngü profili kapalı (Uçuş Kaydı → Döngü profilini aç)')
                            : 'döngü profili kapalı (Uçuş Kaydı → Döngü profilini aç)';
                    } else if (!data.sys.ovr_src) {
                        srcEl.className = 'text-success';
                        srcEl.textContent = (typeof _vT === 'function') ? _vT('sensors.ovr_src_none', 'yok') : 'yok';
                    } else {
                        srcEl.className = 'text-warning';
                        var txt = data.sys.ovr_src.split(',').join(' · ');
                        if (data.sys.ovr_us) txt += ' · max ' + data.sys.ovr_us + ' µs';
                        srcEl.textContent = txt;
                    }
                }
            } else if (ctlRow) {
                ctlRow.style.display = 'none';
            }
        }
    }

    // ============================================
    // SAYFA AKTİVASYON VE STREAM YÖNETİMİ
    // ============================================

    /**
     * @brief Sensörler sayfasını aktif eder
     */
    function activateSensorsPage() {
        document.querySelectorAll('.nav-link[data-page]').forEach(function(nav) { nav.classList.remove('active'); });
        document.querySelectorAll('.page').forEach(function(page) { page.classList.remove('active'); });

        var nav = document.querySelector('[data-page="sensors"]');
        if (nav) nav.classList.add('active');

        var pageEl = document.getElementById('sensors');
        if (pageEl) pageEl.classList.add('active');

        if (typeof window.currentPage !== 'undefined') {
            window.currentPage = 'sensors';
        } else {
            currentPage = 'sensors';
        }

        if (typeof updateConnectionStatus === 'function') {
            updateConnectionStatus();
        }

        setTimeout(function() {
            if (typeof map === 'undefined' || !map) initMap();
            if (typeof map !== 'undefined' && map) map.invalidateSize();
        }, 100);
    }

    function startSensorStream() {
        if (typeof isConnected !== 'undefined' && isConnected && typeof sendCommand === 'function') {
            sendCommand('start_sensor_stream');
        }
    }

    function stopSensorStream() {
        if (typeof isConnected !== 'undefined' && isConnected && typeof sendCommand === 'function') {
            sendCommand('stop_sensor_stream');
        }
    }

    function startQuaternionStream() {
        if (typeof isConnected !== 'undefined' && isConnected && typeof sendCommand === 'function') {
            sendCommand('start_sensor_stream');
        }
    }

    function stopQuaternionStream() {
        if (typeof isConnected !== 'undefined' && isConnected && typeof sendCommand === 'function') {
            sendCommand('stop_quaternion_stream');
        }
    }

    function updateSensorsStreamForPage() {
        if (typeof isConnected === 'undefined' || !isConnected) return;

        if (typeof currentPage !== 'undefined' && currentPage === 'sensors') {
            startSensorStream();
        } else {
            stopSensorStream();
        }
    }

    // ============================================
    // GLOBAL SCOPE'A AKTAR
    // ============================================

    window.init3DModel = init3DModel;
    window.animate3D = animate3D;
    window.initMap = initMap;
    window.updateMapPosition = updateMapPosition;
    window.clearFlightPath = clearFlightPath;
    window.handleQuaternionStream = handleQuaternionStream;
    window.handleSensorStream = handleSensorStream;
    window.activateSensorsPage = activateSensorsPage;
    window.startSensorStream = startSensorStream;
    window.stopSensorStream = stopSensorStream;
    window.startQuaternionStream = startQuaternionStream;
    window.stopQuaternionStream = stopQuaternionStream;
    window.updateSensorsStreamForPage = updateSensorsStreamForPage;

    window.SensorsModule = {
        init3DModel: init3DModel,
        animate3D: animate3D,
        initMap: initMap,
        updateMapPosition: updateMapPosition,
        clearFlightPath: clearFlightPath,
        handleQuaternionStream: handleQuaternionStream,
        handleSensorStream: handleSensorStream,
        activateSensorsPage: activateSensorsPage,
        startSensorStream: startSensorStream,
        stopSensorStream: stopSensorStream,
        startQuaternionStream: startQuaternionStream,
        stopQuaternionStream: stopQuaternionStream,
        updateSensorsStreamForPage: updateSensorsStreamForPage
    };

    console.log('✅ Sensors Module yüklendi');

})();