/**
 * recorder.js - 高画質・完全連続(中抜けゼロ)な前後n秒録画エンジン
 * (FIFOフレームキューパイプライン方式)
 */

export class BufferedRecorder {
    constructor(videoElement, options = {}) {
        this.video = videoElement;
        this.audioStream = null;

        // 設定値
        this.preSeconds = options.preSeconds || 3;
        this.postSeconds = options.postSeconds || 5;
        this.maxDuration = options.maxDuration || 30;
        this.extendOnMotion = options.extendOnMotion !== false;
        this.cooldownSeconds = options.cooldownSeconds || 4;

        // コールバック
        this.onStateChange = options.onStateChange || (() => {});
        this.onRecordingProgress = options.onRecordingProgress || (() => {});
        this.onRecordingComplete = options.onRecordingComplete || (() => {});
        this.onCooldownProgress = options.onCooldownProgress || (() => {});

        // 状態: 'IDLE' | 'BUFFERING' | 'RECORDING' | 'FLUSHING' | 'COOLDOWN'
        this.state = 'IDLE';

        // フレームレート & タイミング
        this.fps = 15;
        this.frameIntervalMs = 1000 / this.fps;

        // FIFOキュー (ImageBitmap)
        this.frameQueue = [];
        this.loopTimerId = null;

        // 描画・エンコードパイプライン
        this.recordCanvas = document.createElement('canvas');
        this.recordCtx = this.recordCanvas.getContext('2d');
        this.mediaRecorder = null;
        this.recordedChunks = [];

        this.recordingStartTime = 0;
        this.targetPostSeconds = this.postSeconds;
        this.isCapturingPost = false;
        this.progressTimer = null;
        this.cooldownTimer = null;
    }

    setAudioStream(stream) {
        this.audioStream = stream;
    }

    updateConfig(settings) {
        if (settings.preSeconds !== undefined) this.preSeconds = settings.preSeconds;
        if (settings.postSeconds !== undefined) this.postSeconds = settings.postSeconds;
        if (settings.maxDuration !== undefined) this.maxDuration = settings.maxDuration;
        if (settings.extendOnMotion !== undefined) this.extendOnMotion = settings.extendOnMotion;
        if (settings.cooldownSeconds !== undefined) this.cooldownSeconds = settings.cooldownSeconds;
    }

    get maxPreFrames() {
        return Math.max(1, Math.round(this.preSeconds * this.fps));
    }

    /**
     * 監視（バッファリング）開始
     */
    start() {
        if (this.state === 'BUFFERING' || this.state === 'RECORDING') return;

        this.clearTimers();
        this.clearQueue();
        this.setState('BUFFERING');

        this.startPipelineLoop();
    }

    /**
     * 監視停止
     */
    stop() {
        this.clearTimers();
        this.stopPipelineLoop();

        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            try {
                this.mediaRecorder.stop();
            } catch (e) {}
        }
        this.mediaRecorder = null;
        this.clearQueue();
        this.setState('IDLE');
    }

    /**
     * メインの定期実行ループ (15fps)
     */
    startPipelineLoop() {
        this.stopPipelineLoop();

        const tick = async () => {
            if (this.state === 'IDLE' || this.state === 'COOLDOWN') return;

            // 1. 新規フレームのキャプチャ（バッファリング中、または検知後の録画受付中）
            if (this.state === 'BUFFERING' || (this.state === 'RECORDING' && this.isCapturingPost)) {
                if (this.video && this.video.readyState >= 2 && this.video.videoWidth > 0) {
                    try {
                        const bitmap = await createImageBitmap(this.video);
                        this.frameQueue.push(bitmap);
                    } catch (e) {}
                }
            }

            // 2. 状態に応じた処理
            if (this.state === 'BUFFERING') {
                // preSeconds 分を超えた古いフレームを破棄して定長キューを維持
                while (this.frameQueue.length > this.maxPreFrames) {
                    const oldBitmap = this.frameQueue.shift();
                    if (oldBitmap && typeof oldBitmap.close === 'function') {
                        oldBitmap.close();
                    }
                }
            } else if (this.state === 'RECORDING' || this.state === 'FLUSHING') {
                // キューから1フレーム取り出してキャンバスに描画（時間軸通りに欠落なく連続描画）
                if (this.frameQueue.length > 0) {
                    const frame = this.frameQueue.shift();
                    if (frame) {
                        this.recordCtx.drawImage(frame, 0, 0, this.recordCanvas.width, this.recordCanvas.height);
                        if (typeof frame.close === 'function') {
                            frame.close();
                        }
                    }
                } else if (this.state === 'FLUSHING') {
                    // キューが空になったら録画完了
                    this.completeRecording();
                    return;
                }
            }

            this.loopTimerId = setTimeout(tick, this.frameIntervalMs);
        };

        this.loopTimerId = setTimeout(tick, this.frameIntervalMs);
    }

    stopPipelineLoop() {
        if (this.loopTimerId) {
            clearTimeout(this.loopTimerId);
            this.loopTimerId = null;
        }
    }

    /**
     * 動体検知トリガー
     */
    triggerMotion() {
        if (this.state === 'COOLDOWN' || this.state === 'IDLE' || this.state === 'FLUSHING') {
            return false;
        }

        if (this.state === 'RECORDING') {
            // 録画中の延長処理
            if (this.extendOnMotion) {
                const currentDuration = (Date.now() - this.recordingStartTime) / 1000;
                if (currentDuration + this.postSeconds <= this.maxDuration) {
                    this.targetPostSeconds = this.postSeconds;
                    this.resetPostTimer();
                }
            }
            return true;
        }

        if (this.state === 'BUFFERING') {
            this.startRecording();
            return true;
        }

        return false;
    }

    /**
     * 録画セッション開始
     */
    startRecording() {
        this.setState('RECORDING');
        this.recordingStartTime = Date.now();
        this.targetPostSeconds = this.postSeconds;
        this.isCapturingPost = true;
        this.recordedChunks = [];

        // キャンバスサイズ設定
        const width = this.video.videoWidth || 1280;
        const height = this.video.videoHeight || 720;
        this.recordCanvas.width = width;
        this.recordCanvas.height = height;

        // captureStream 生成
        const canvasStream = this.recordCanvas.captureStream(this.fps);
        if (this.audioStream) {
            const audioTrack = this.audioStream.getAudioTracks()[0];
            if (audioTrack) {
                canvasStream.addTrack(audioTrack);
            }
        }

        // MediaRecorder 初期化
        const mimeTypes = [
            'video/webm;codecs=vp9,opus',
            'video/webm;codecs=vp8,opus',
            'video/webm'
        ];
        let chosenMime = '';
        for (const m of mimeTypes) {
            if (MediaRecorder.isTypeSupported(m)) {
                chosenMime = m;
                break;
            }
        }

        const options = chosenMime ? { mimeType: chosenMime, videoBitsPerSecond: 2500000 } : {};

        try {
            this.mediaRecorder = new MediaRecorder(canvasStream, options);
        } catch (e) {
            console.error('MediaRecorder初期化エラー:', e);
            this.startCooldown();
            return;
        }

        this.mediaRecorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
                this.recordedChunks.push(e.data);
            }
        };

        this.mediaRecorder.start();

        // プログレスタイマー
        this.progressTimer = setInterval(() => {
            const elapsed = Math.min(this.maxDuration, (Date.now() - this.recordingStartTime) / 1000);
            this.onRecordingProgress(elapsed, this.preSeconds + this.targetPostSeconds);
        }, 200);

        this.resetPostTimer();
    }

    resetPostTimer() {
        if (this.postTimer) clearTimeout(this.postTimer);

        this.postTimer = setTimeout(() => {
            // postSeconds 経過：新規カメラ映像の取り込みを終了し、残りのキューを吐き出すフェーズへ
            this.isCapturingPost = false;
            this.setState('FLUSHING');
        }, this.targetPostSeconds * 1000);
    }

    completeRecording() {
        this.clearTimers();

        if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
            this.mediaRecorder.onstop = () => {
                const mimeType = this.mediaRecorder?.mimeType || 'video/webm';
                const totalBlob = new Blob(this.recordedChunks, { type: mimeType });
                const totalDurationSec = Math.max(1, Math.round(((Date.now() - this.recordingStartTime) / 1000) + this.preSeconds));

                this.onRecordingComplete(totalBlob, totalDurationSec);
                this.startCooldown();
            };
            this.mediaRecorder.stop();
        } else {
            this.startCooldown();
        }
    }

    startCooldown() {
        this.setState('COOLDOWN');
        let remaining = this.cooldownSeconds;
        this.onCooldownProgress(remaining);

        this.cooldownTimer = setInterval(() => {
            remaining--;
            this.onCooldownProgress(remaining);
            if (remaining <= 0) {
                clearInterval(this.cooldownTimer);
                this.cooldownTimer = null;
                // クールダウン完了後に自動でバッファリング監視を再開
                this.start();
            }
        }, 1000);
    }

    setState(newState) {
        this.state = newState;
        this.onStateChange(newState);
    }

    clearQueue() {
        while (this.frameQueue.length > 0) {
            const item = this.frameQueue.shift();
            if (item && typeof item.close === 'function') {
                item.close();
            }
        }
    }

    clearTimers() {
        if (this.postTimer) clearTimeout(this.postTimer);
        if (this.progressTimer) clearInterval(this.progressTimer);
        if (this.cooldownTimer) clearInterval(this.cooldownTimer);
        this.postTimer = null;
        this.progressTimer = null;
        this.cooldownTimer = null;
    }
}
