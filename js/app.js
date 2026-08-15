/**
 * app.js - メインアプリケーション制御
 */

import { DEFAULT_SETTINGS, SettingsManager, RecordingStorage } from './storage.js';
import { CameraManager } from './camera.js';
import { MotionDetector } from './motion_detector.js';
import { BufferedRecorder } from './recorder.js';

class App {
    constructor() {
        this.settings = SettingsManager.load();
        this.isMonitoring = false;
        this.isWarmingUp = false;
        this.warmupTimer = null;
        this.wakeLock = null;
        this.isMaskEditing = false;
        this.currentPreviewItem = null;

        // DOM要素
        this.initDOMElements();

        // モジュール初期化
        this.camera = new CameraManager(this.dom.video);
        this.detector = new MotionDetector(this.dom.video, {
            sensitivity: this.settings.sensitivity,
            minPixelPercent: this.settings.minPixelPercent,
            maskGrid: this.settings.maskGrid,
            onMotionDetected: (percent) => this.handleMotionDetected(percent),
            onScoreUpdate: (score, threshold) => this.handleScoreUpdate(score, threshold)
        });

        this.recorder = new BufferedRecorder(this.dom.video, {
            preSeconds: this.settings.preSeconds,
            postSeconds: this.settings.postSeconds,
            maxDuration: this.settings.maxDuration,
            extendOnMotion: this.settings.extendOnMotion,
            cooldownSeconds: this.settings.cooldownSeconds,
            onStateChange: (state) => this.handleRecorderStateChange(state),
            onRecordingProgress: (elapsed, total) => this.handleRecordingProgress(elapsed, total),
            onRecordingComplete: (blob, duration) => this.handleRecordingComplete(blob, duration),
            onCooldownProgress: (remaining) => this.handleCooldownProgress(remaining)
        });

        this.initAudio();
        this.bindEvents();
        this.checkDevice();
        this.updateQuickToggleButtons();
        this.renderMaskCanvas();
        this.updateGalleryBadge();
        this.initPWA();
    }

    initDOMElements() {
        this.dom = {
            video: document.getElementById('camera-video'),
            maskCanvas: document.getElementById('mask-canvas'),
            viewfinder: document.getElementById('viewfinder'),
            statusTag: document.getElementById('status-tag'),
            statusText: document.getElementById('status-text'),
            recTimer: document.getElementById('rec-timer'),
            maskToolbar: document.getElementById('mask-toolbar'),
            btnClearMask: document.getElementById('btn-clear-mask'),
            btnDoneMask: document.getElementById('btn-done-mask'),
            
            // メーター
            motionCurrentVal: document.getElementById('motion-current-val'),
            motionThresholdVal: document.getElementById('motion-threshold-val'),
            meterFill: document.getElementById('meter-fill'),
            meterThresholdLine: document.getElementById('meter-threshold-line'),

            // コントロール
            btnMainAction: document.getElementById('btn-main-action'),
            mainBtnIcon: document.getElementById('main-btn-icon'),
            mainBtnText: document.getElementById('main-btn-text'),
            btnToggleCam: document.getElementById('btn-toggle-cam'),
            btnToggleSound: document.getElementById('btn-toggle-sound'),
            btnToggleVibe: document.getElementById('btn-toggle-vibe'),
            btnToggleTorch: document.getElementById('btn-toggle-torch'),
            btnStealth: document.getElementById('btn-stealth'),
            stealthOverlay: document.getElementById('stealth-overlay'),

            // ヘッダー & モーダル
            deviceNotice: document.getElementById('device-notice'),
            btnCloseNotice: document.getElementById('btn-close-notice'),
            btnSettings: document.getElementById('btn-settings'),
            btnCloseSettings: document.getElementById('btn-close-settings'),
            modalSettings: document.getElementById('modal-settings'),
            btnGallery: document.getElementById('btn-gallery'),
            btnCloseGallery: document.getElementById('btn-close-gallery'),
            modalGallery: document.getElementById('modal-gallery'),
            galleryBadge: document.getElementById('gallery-count-badge'),
            galleryListContainer: document.getElementById('gallery-list-container'),
            btnClearGallery: document.getElementById('btn-clear-gallery'),

            // プレビュー
            modalPreview: document.getElementById('modal-preview'),
            btnClosePreview: document.getElementById('btn-close-preview'),
            previewVideo: document.getElementById('preview-video'),
            btnDownloadPreview: document.getElementById('btn-download-preview'),
            btnDeletePreview: document.getElementById('btn-delete-preview'),

            // 設定入力項目
            inputPreSeconds: document.getElementById('input-pre-seconds'),
            valPreSeconds: document.getElementById('val-pre-seconds'),
            inputPostSeconds: document.getElementById('input-post-seconds'),
            valPostSeconds: document.getElementById('val-post-seconds'),
            inputExtendMotion: document.getElementById('input-extend-motion'),
            inputSensitivity: document.getElementById('input-sensitivity'),
            valSensitivity: document.getElementById('val-sensitivity'),
            inputPixelPercent: document.getElementById('input-pixel-percent'),
            valPixelPercent: document.getElementById('val-pixel-percent'),
            inputCooldown: document.getElementById('input-cooldown'),
            valCooldown: document.getElementById('val-cooldown'),
            btnEditMask: document.getElementById('btn-edit-mask'),
            inputAutoDownload: document.getElementById('input-auto-download'),
            inputSoundAlert: document.getElementById('input-sound-alert'),
            inputVibrateAlert: document.getElementById('input-vibrate-alert'),
            inputFlashAlert: document.getElementById('input-flash-alert'),
            selectResolution: document.getElementById('select-resolution'),
            btnResetSettings: document.getElementById('btn-reset-settings')
        };
    }

    initAudio() {
        this.audioCtx = null;
    }

    playBeep() {
        if (!this.settings.soundAlert) return;
        try {
            if (!this.audioCtx) {
                this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            }
            if (this.audioCtx.state === 'suspended') {
                this.audioCtx.resume();
            }

            const osc = this.audioCtx.createOscillator();
            const gain = this.audioCtx.createGain();

            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, this.audioCtx.currentTime); // A5
            osc.frequency.exponentialRampToValueAtTime(1760, this.audioCtx.currentTime + 0.15); // A6

            gain.gain.setValueAtTime(0.3, this.audioCtx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, this.audioCtx.currentTime + 0.15);

            osc.connect(gain);
            gain.connect(this.audioCtx.destination);

            osc.start();
            osc.stop(this.audioCtx.currentTime + 0.15);
        } catch (e) {
            console.warn('ビープ音の再生に失敗しました:', e);
        }
    }

    triggerAlerts() {
        this.playBeep();

        // バイブレーション
        if (this.settings.vibrateAlert && navigator.vibrate) {
            try {
                navigator.vibrate([100, 50, 100]);
            } catch (e) {}
        }

        // フラッシュ点灯
        if (this.settings.flashAlert && this.camera.torchSupported) {
            this.camera.setTorch(true);
            setTimeout(() => {
                this.camera.setTorch(false);
            }, 1000);
        }
    }

    checkDevice() {
        const isAndroid = /android/i.test(navigator.userAgent);
        if (!isAndroid) {
            this.dom.deviceNotice.classList.add('show');
        }
    }

    async requestWakeLock() {
        if ('wakeLock' in navigator) {
            try {
                this.wakeLock = await navigator.wakeLock.request('screen');
                this.wakeLock.addEventListener('release', () => {
                    this.wakeLock = null;
                });
            } catch (err) {
                console.warn('Wake Lock取得失敗:', err);
            }
        }
    }

    releaseWakeLock() {
        if (this.wakeLock) {
            this.wakeLock.release().catch(() => {});
            this.wakeLock = null;
        }
    }

    async toggleMonitoring() {
        if (this.isMonitoring) {
            // 停止
            this.isMonitoring = false;
            this.isWarmingUp = false;
            if (this.warmupTimer) {
                clearInterval(this.warmupTimer);
                this.warmupTimer = null;
            }
            this.detector.stop();
            this.recorder.stop();
            this.camera.stop();
            this.releaseWakeLock();

            this.dom.btnMainAction.classList.remove('running');
            this.dom.mainBtnIcon.textContent = '▶';
            this.dom.mainBtnText.textContent = '監視を開始する';
            this.updateStatusTag('IDLE', '待機中 (IDLE)');
            this.dom.meterFill.style.width = '0%';
        } else {
            // 開始
            this.dom.mainBtnText.textContent = 'カメラ起動中...';
            try {
                const stream = await this.camera.start(this.settings.facingMode, this.settings.resolution);
                this.recorder.setAudioStream(stream);
                this.recorder.start();
                this.detector.start();
                this.requestWakeLock();

                this.isMonitoring = true;
                this.isWarmingUp = true;
                this.dom.btnMainAction.classList.add('running');
                this.dom.mainBtnIcon.textContent = '⏹';
                this.dom.mainBtnText.textContent = '監視を停止する';

                // 起動直後の誤検知防止ウォームアップ（3秒間）
                let warmupSec = 3;
                this.updateStatusTag('COOLDOWN', `初期化中 (${warmupSec}s)...`);

                this.warmupTimer = setInterval(() => {
                    warmupSec--;
                    if (warmupSec > 0) {
                        this.updateStatusTag('COOLDOWN', `初期化中 (${warmupSec}s)...`);
                    } else {
                        clearInterval(this.warmupTimer);
                        this.warmupTimer = null;
                        this.isWarmingUp = false;
                        if (this.isMonitoring && this.recorder.state === 'BUFFERING') {
                            this.updateStatusTag('BUFFERING', '監視中 (バッファリング)');
                        }
                    }
                }, 1000);

            } catch (err) {
                alert('カメラの起動に失敗しました。カメラのアクセス権限を許可してください。');
                console.error(err);
                this.dom.mainBtnText.textContent = '監視を開始する';
            }
        }
    }

    handleMotionDetected(percent) {
        if (!this.isMonitoring || this.isWarmingUp) return;
        const triggered = this.recorder.triggerMotion();
        if (triggered && this.recorder.state === 'RECORDING') {
            this.triggerAlerts();
        }
    }

    handleScoreUpdate(score, threshold) {
        if (!this.isMonitoring) return;
        this.dom.motionCurrentVal.textContent = `${score.toFixed(1)}%`;
        this.dom.motionThresholdVal.textContent = `${threshold.toFixed(1)}%`;

        // メーター表示の更新 (最大 10% を100%幅としてスケーリング)
        const scaleMax = 10;
        const percentWidth = Math.min(100, (score / scaleMax) * 100);
        this.dom.meterFill.style.width = `${percentWidth}%`;

        const threshWidth = Math.min(100, (threshold / scaleMax) * 100);
        this.dom.meterThresholdLine.style.left = `${threshWidth}%`;
    }

    handleRecorderStateChange(state) {
        if (state === 'RECORDING') {
            this.dom.viewfinder.classList.add('recording');
            this.dom.recTimer.style.display = 'block';
            this.updateStatusTag('RECORDING', '● 録画中 (RECORDING)');
        } else if (state === 'COOLDOWN') {
            this.dom.viewfinder.classList.remove('recording');
            this.dom.recTimer.style.display = 'none';
            this.updateStatusTag('COOLDOWN', '待機中 (クールダウン)');
        } else if (state === 'BUFFERING') {
            this.dom.viewfinder.classList.remove('recording');
            this.dom.recTimer.style.display = 'none';
            if (!this.isWarmingUp) {
                this.updateStatusTag('BUFFERING', '監視中 (常時バッファ)');
            }
        } else {
            this.dom.viewfinder.classList.remove('recording');
            this.dom.recTimer.style.display = 'none';
            this.updateStatusTag('IDLE', '待機中 (IDLE)');
        }
    }

    handleRecordingProgress(elapsedSec, totalSec) {
        const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
        const secs = String(Math.floor(elapsedSec % 60)).padStart(2, '0');
        this.dom.recTimer.textContent = `REC ${mins}:${secs}`;
    }

    handleCooldownProgress(remainingSec) {
        this.updateStatusTag('COOLDOWN', `クールダウン (${remainingSec}s)`);
    }

    async handleRecordingComplete(blob, durationSec) {
        const thumb = this.camera.captureThumbnail();
        try {
            await RecordingStorage.saveRecording(blob, thumb, durationSec);
            this.updateGalleryBadge();

            // 自動ダウンロード
            if (this.settings.autoDownload) {
                this.downloadBlob(blob, `motion_${Date.now()}.webm`);
            }
        } catch (e) {
            console.error('録画の保存に失敗しました:', e);
        }
    }

    downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    updateStatusTag(type, text) {
        this.dom.statusTag.className = 'status-tag';
        if (type === 'BUFFERING') this.dom.statusTag.classList.add('active');
        if (type === 'RECORDING') this.dom.statusTag.classList.add('recording');
        if (type === 'COOLDOWN') this.dom.statusTag.classList.add('cooldown');
        this.dom.statusText.textContent = text;
    }

    async updateGalleryBadge() {
        try {
            const list = await RecordingStorage.getAllRecordings();
            if (list.length > 0) {
                this.dom.galleryBadge.textContent = list.length;
                this.dom.galleryBadge.style.display = 'flex';
            } else {
                this.dom.galleryBadge.style.display = 'none';
            }
        } catch (e) {
            console.error(e);
        }
    }

    // --- マスク描画 ---
    renderMaskCanvas() {
        const canvas = this.dom.maskCanvas;
        const rect = canvas.getBoundingClientRect();
        canvas.width = rect.width || 320;
        canvas.height = rect.height || 240;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const cols = 16;
        const rows = 9;
        const cellW = canvas.width / cols;
        const cellH = canvas.height / rows;

        if (this.isMaskEditing) {
            // グリッド線
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
            ctx.lineWidth = 1;
            for (let c = 0; c <= cols; c++) {
                ctx.beginPath();
                ctx.moveTo(c * cellW, 0);
                ctx.lineTo(c * cellW, canvas.height);
                ctx.stroke();
            }
            for (let r = 0; r <= rows; r++) {
                ctx.beginPath();
                ctx.moveTo(0, r * cellH);
                ctx.lineTo(canvas.width, r * cellH);
                ctx.stroke();
            }
        }

        // マスクされたセルを塗りつぶし
        if (this.settings.maskGrid && this.settings.maskGrid.length) {
            ctx.fillStyle = this.isMaskEditing ? 'rgba(239, 68, 68, 0.45)' : 'rgba(239, 68, 68, 0.2)';
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const idx = r * cols + c;
                    if (this.settings.maskGrid[idx]) {
                        ctx.fillRect(c * cellW, r * cellH, cellW, cellH);
                    }
                }
            }
        }
    }

    handleMaskClick(e) {
        if (!this.isMaskEditing) return;
        const rect = this.dom.maskCanvas.getBoundingClientRect();
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const clientY = e.touches ? e.touches[0].clientY : e.clientY;

        const x = clientX - rect.left;
        const y = clientY - rect.top;

        const cols = 16;
        const rows = 9;
        const cellW = rect.width / cols;
        const cellH = rect.height / rows;

        const col = Math.floor(x / cellW);
        const row = Math.floor(y / cellH);

        if (col >= 0 && col < cols && row >= 0 && row < rows) {
            const idx = row * cols + col;
            if (!this.settings.maskGrid) this.settings.maskGrid = [];
            this.settings.maskGrid[idx] = !this.settings.maskGrid[idx];
            this.renderMaskCanvas();
            this.saveSettings();
        }
    }

    // --- ギャラリー描画 ---
    async openGallery() {
        this.dom.modalGallery.classList.add('open');
        this.dom.galleryListContainer.innerHTML = '<div class="gallery-empty">読み込み中...</div>';
        
        try {
            const list = await RecordingStorage.getAllRecordings();
            if (list.length === 0) {
                this.dom.galleryListContainer.innerHTML = '<div class="gallery-empty">録画された動画はありません</div>';
                return;
            }

            const grid = document.createElement('div');
            grid.className = 'gallery-grid';

            list.forEach(item => {
                const card = document.createElement('div');
                card.className = 'gallery-card';

                const sizeMB = (item.size / (1024 * 1024)).toFixed(1);

                card.innerHTML = `
                    <div class="gallery-thumb-wrap">
                        <img class="gallery-thumb" src="${item.thumbnail || ''}" alt="録画サムネイル">
                        <div class="gallery-play-icon">▶</div>
                    </div>
                    <div class="gallery-info">
                        <div class="gallery-date">${item.dateString}</div>
                        <div class="gallery-meta">
                            <span>⏱ ${item.duration}秒</span>
                            <span>💾 ${sizeMB} MB</span>
                        </div>
                    </div>
                    <div class="gallery-card-actions">
                        <button class="gallery-card-btn btn-card-play">再生</button>
                        <button class="gallery-card-btn btn-card-dl">保存</button>
                        <button class="gallery-card-btn del btn-card-del">削除</button>
                    </div>
                `;

                // イベント
                card.querySelector('.gallery-thumb-wrap').onclick = () => this.openPreview(item);
                card.querySelector('.btn-card-play').onclick = () => this.openPreview(item);
                card.querySelector('.btn-card-dl').onclick = () => this.downloadBlob(item.blob, `motion_${item.timestamp}.webm`);
                card.querySelector('.btn-card-del').onclick = async () => {
                    if (confirm('この録画を削除しますか？')) {
                        await RecordingStorage.deleteRecording(item.id);
                        this.openGallery();
                        this.updateGalleryBadge();
                    }
                };

                grid.appendChild(card);
            });

            this.dom.galleryListContainer.innerHTML = '';
            this.dom.galleryListContainer.appendChild(grid);
        } catch (e) {
            this.dom.galleryListContainer.innerHTML = '<div class="gallery-empty">読み込みに失敗しました</div>';
        }
    }

    openPreview(item) {
        this.currentPreviewItem = item;
        const url = URL.createObjectURL(item.blob);
        this.dom.previewVideo.src = url;
        this.dom.modalPreview.classList.add('open');
        this.dom.previewVideo.play().catch(() => {});
    }

    closePreview() {
        this.dom.modalPreview.classList.remove('open');
        if (this.dom.previewVideo.src) {
            this.dom.previewVideo.pause();
            URL.revokeObjectURL(this.dom.previewVideo.src);
            this.dom.previewVideo.src = '';
        }
        this.currentPreviewItem = null;
    }

    // --- イベントバインド ---
    bindEvents() {
        // メインアクション
        this.dom.btnMainAction.onclick = () => this.toggleMonitoring();

        // カメラ切替
        this.dom.btnToggleCam.onclick = async () => {
            this.settings.facingMode = this.settings.facingMode === 'environment' ? 'user' : 'environment';
            this.saveSettings();
            if (this.isMonitoring) {
                await this.toggleMonitoring();
                await this.toggleMonitoring();
            }
        };

        // サウンドON/OFF切替
        this.dom.btnToggleSound.onclick = () => {
            this.settings.soundAlert = !this.settings.soundAlert;
            this.saveSettings();
            this.updateQuickToggleButtons();
            if (this.settings.soundAlert) {
                this.playBeep();
            }
        };

        // バイブON/OFF切替
        this.dom.btnToggleVibe.onclick = () => {
            this.settings.vibrateAlert = !this.settings.vibrateAlert;
            this.saveSettings();
            this.updateQuickToggleButtons();
            if (this.settings.vibrateAlert && navigator.vibrate) {
                try { navigator.vibrate(100); } catch (e) {}
            }
        };

        // フラッシュ切替
        this.dom.btnToggleTorch.onclick = async () => {
            if (!this.camera.torchSupported) {
                alert('この端末またはカメラではフラッシュライト(Torch)がサポートされていません。');
                return;
            }
            const next = !this.camera.isTorchOn;
            const res = await this.camera.setTorch(next);
            if (res) {
                this.dom.btnToggleTorch.classList.toggle('active', next);
            }
        };

        // ステルスモード
        this.dom.btnStealth.onclick = () => {
            this.dom.stealthOverlay.classList.add('active');
        };
        this.dom.stealthOverlay.onclick = () => {
            this.dom.stealthOverlay.classList.remove('active');
        };

        // 通知バー閉じる
        this.dom.btnCloseNotice.onclick = () => {
            this.dom.deviceNotice.classList.remove('show');
        };

        // 設定モーダル開閉
        this.dom.btnSettings.onclick = () => {
            this.loadSettingsToUI();
            this.dom.modalSettings.classList.add('open');
        };
        this.dom.btnCloseSettings.onclick = () => {
            this.dom.modalSettings.classList.remove('open');
        };

        // ギャラリーモーダル開閉
        this.dom.btnGallery.onclick = () => this.openGallery();
        this.dom.btnCloseGallery.onclick = () => {
            this.dom.modalGallery.classList.remove('open');
        };
        this.dom.btnClearGallery.onclick = async () => {
            if (confirm('保存されているすべての録画を削除しますか？')) {
                await RecordingStorage.clearAllRecordings();
                this.openGallery();
                this.updateGalleryBadge();
            }
        };

        // プレビューモーダル
        this.dom.btnClosePreview.onclick = () => this.closePreview();
        this.dom.btnDownloadPreview.onclick = () => {
            if (this.currentPreviewItem) {
                this.downloadBlob(this.currentPreviewItem.blob, `motion_${this.currentPreviewItem.timestamp}.webm`);
            }
        };
        this.dom.btnDeletePreview.onclick = async () => {
            if (this.currentPreviewItem && confirm('この録画を削除しますか？')) {
                await RecordingStorage.deleteRecording(this.currentPreviewItem.id);
                this.closePreview();
                this.openGallery();
                this.updateGalleryBadge();
            }
        };

        // 設定変更リアルタイムイベント
        this.bindSettingInputEvents();

        // マスク編集
        this.dom.btnEditMask.onclick = () => {
            this.dom.modalSettings.classList.remove('open');
            this.isMaskEditing = true;
            this.dom.maskCanvas.classList.add('interactive');
            this.dom.maskToolbar.classList.add('active');
            this.renderMaskCanvas();
        };
        this.dom.btnDoneMask.onclick = () => {
            this.isMaskEditing = false;
            this.dom.maskCanvas.classList.remove('interactive');
            this.dom.maskToolbar.classList.remove('active');
            this.renderMaskCanvas();
        };
        this.dom.btnClearMask.onclick = () => {
            this.settings.maskGrid = [];
            this.saveSettings();
            this.renderMaskCanvas();
        };

        this.dom.maskCanvas.addEventListener('click', (e) => this.handleMaskClick(e));
        this.dom.maskCanvas.addEventListener('touchstart', (e) => {
            this.handleMaskClick(e);
            e.preventDefault();
        }, { passive: false });

        window.addEventListener('resize', () => this.renderMaskCanvas());
    }

    bindSettingInputEvents() {
        const update = () => this.readSettingsFromUI();

        this.dom.inputPreSeconds.oninput = (e) => {
            this.dom.valPreSeconds.textContent = `${e.target.value}秒`;
            update();
        };
        this.dom.inputPostSeconds.oninput = (e) => {
            this.dom.valPostSeconds.textContent = `${e.target.value}秒`;
            update();
        };
        this.dom.inputExtendMotion.onchange = update;
        this.dom.inputSensitivity.oninput = (e) => {
            this.dom.valSensitivity.textContent = e.target.value;
            update();
        };
        this.dom.inputPixelPercent.oninput = (e) => {
            this.dom.valPixelPercent.textContent = `${Number(e.target.value).toFixed(1)}%`;
            update();
        };
        this.dom.inputCooldown.oninput = (e) => {
            this.dom.valCooldown.textContent = `${e.target.value}秒`;
            update();
        };
        this.dom.inputAutoDownload.onchange = update;
        this.dom.inputSoundAlert.onchange = update;
        this.dom.inputVibrateAlert.onchange = update;
        this.dom.inputFlashAlert.onchange = update;
        this.dom.selectResolution.onchange = async () => {
            update();
            if (this.isMonitoring) {
                await this.toggleMonitoring();
                await this.toggleMonitoring();
            }
        };

        this.dom.btnResetSettings.onclick = () => {
            if (confirm('設定を初期値に戻しますか？')) {
                this.settings = SettingsManager.reset();
                this.loadSettingsToUI();
                this.syncSettingsToModules();
                this.renderMaskCanvas();
            }
        };
    }

    loadSettingsToUI() {
        this.dom.inputPreSeconds.value = this.settings.preSeconds;
        this.dom.valPreSeconds.textContent = `${this.settings.preSeconds}秒`;

        this.dom.inputPostSeconds.value = this.settings.postSeconds;
        this.dom.valPostSeconds.textContent = `${this.settings.postSeconds}秒`;

        this.dom.inputExtendMotion.checked = this.settings.extendOnMotion;

        this.dom.inputSensitivity.value = this.settings.sensitivity;
        this.dom.valSensitivity.textContent = this.settings.sensitivity;

        this.dom.inputPixelPercent.value = this.settings.minPixelPercent;
        this.dom.valPixelPercent.textContent = `${Number(this.settings.minPixelPercent).toFixed(1)}%`;

        this.dom.inputCooldown.value = this.settings.cooldownSeconds;
        this.dom.valCooldown.textContent = `${this.settings.cooldownSeconds}秒`;

        this.dom.inputAutoDownload.checked = this.settings.autoDownload;
        this.dom.inputSoundAlert.checked = this.settings.soundAlert;
        this.dom.inputVibrateAlert.checked = this.settings.vibrateAlert;
        this.dom.inputFlashAlert.checked = this.settings.flashAlert;
        this.dom.selectResolution.value = this.settings.resolution;
        this.updateQuickToggleButtons();
    }

    readSettingsFromUI() {
        this.settings.preSeconds = parseInt(this.dom.inputPreSeconds.value, 10);
        this.settings.postSeconds = parseInt(this.dom.inputPostSeconds.value, 10);
        this.settings.extendOnMotion = this.dom.inputExtendMotion.checked;
        this.settings.sensitivity = parseInt(this.dom.inputSensitivity.value, 10);
        this.settings.minPixelPercent = parseFloat(this.dom.inputPixelPercent.value);
        this.settings.cooldownSeconds = parseInt(this.dom.inputCooldown.value, 10);
        this.settings.autoDownload = this.dom.inputAutoDownload.checked;
        this.settings.soundAlert = this.dom.inputSoundAlert.checked;
        this.settings.vibrateAlert = this.dom.inputVibrateAlert.checked;
        this.settings.flashAlert = this.dom.inputFlashAlert.checked;
        this.settings.resolution = this.dom.selectResolution.value;

        this.saveSettings();
        this.syncSettingsToModules();
        this.updateQuickToggleButtons();
    }

    updateQuickToggleButtons() {
        // サウンドボタンの見た目更新
        if (this.dom.btnToggleSound) {
            this.dom.btnToggleSound.textContent = this.settings.soundAlert ? '🔊' : '🔇';
            this.dom.btnToggleSound.classList.toggle('active', this.settings.soundAlert);
            this.dom.btnToggleSound.title = this.settings.soundAlert ? '検知音: ON' : '検知音: OFF (消音)';
        }

        // バイブボタンの見た目更新
        if (this.dom.btnToggleVibe) {
            this.dom.btnToggleVibe.textContent = this.settings.vibrateAlert ? '📳' : '📴';
            this.dom.btnToggleVibe.classList.toggle('active', this.settings.vibrateAlert);
            this.dom.btnToggleVibe.title = this.settings.vibrateAlert ? 'バイブレーション: ON' : 'バイブレーション: OFF';
        }
    }

    saveSettings() {
        SettingsManager.save(this.settings);
    }

    syncSettingsToModules() {
        this.detector.updateConfig({
            sensitivity: this.settings.sensitivity,
            minPixelPercent: this.settings.minPixelPercent,
            maskGrid: this.settings.maskGrid
        });

        this.recorder.updateConfig({
            preSeconds: this.settings.preSeconds,
            postSeconds: this.settings.postSeconds,
            maxDuration: this.settings.maxDuration,
            extendOnMotion: this.settings.extendOnMotion,
            cooldownSeconds: this.settings.cooldownSeconds
        });
    }

    initPWA() {
        if ('serviceWorker' in navigator) {
            window.addEventListener('load', () => {
                navigator.serviceWorker.register('./service-worker.js').catch(err => {
                    console.log('SW登録失敗 (ローカルfileプロトコル等の場合無視可):', err);
                });
            });
        }
    }
}

// アプリ起動
window.addEventListener('DOMContentLoaded', () => {
    window.app = new App();
});
