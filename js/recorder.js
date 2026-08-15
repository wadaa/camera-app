/**
 * recorder.js - 高画質・ノイズフリーな前後n秒録画エンジン
 * (ImageBitmapリングバッファ + Canvas.captureStreamによる完全キーフレーム生成)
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

        // 状態: 'IDLE' | 'BUFFERING' | 'RECORDING' | 'COOLDOWN'
        this.state = 'IDLE';

        // リングバッファ (ImageBitmap)
        this.frameBuffer = []; // { bitmap: ImageBitmap, timestamp: number }
        this.fps = 15; // 15 FPS で滑らかかつ省メモリ
        this.frameIntervalMs = 1000 / this.fps;
        this.captureIntervalId = null;

        // 録画用パイプライン
        this.recordCanvas = document.createElement('canvas');
        this.recordCtx = this.recordCanvas.getContext('2d');
        this.mediaRecorder = null;
        this.recordedChunks = [];
        this.renderLoopId = null;

        this.recordingStartTime = 0;
        this.recordingTimer = null;
        this.progressTimer = null;
        this.cooldownTimer = null;
        this.targetPostSeconds = this.postSeconds;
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

    /**
     * 監視（バッファリング）開始
     */
    start() {
        if (this.state === 'BUFFERING' || this.state === 'RECORDING') return;

        this.clearTimers();
        this.clearBuffer();
        this.setState('BUFFERING');

        // フレームキャプチャーループ開始 (15fps)
        this.startBufferingLoop();
    }

    /**
     * 監視停止
     */
    stop() {
        this.clearTimers();
        this.stopBufferingLoop();
        this.stopRecordingLoop();

        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            try {
                this.mediaRecorder.stop();
            } catch (e) {}
        }
        this.mediaRecorder = null;
        this.clearBuffer();
        this.setState('IDLE');
    }

    startBufferingLoop() {
        this.stopBufferingLoop();
        this.captureIntervalId = setInterval(async () => {
            if (this.state !== 'BUFFERING') return;
            if (!this.video || this.video.readyState < 2 || this.video.videoWidth === 0) return;

            try {
                // カメラフレームからImageBitmapを高速生成
                const bitmap = await createImageBitmap(this.video);
                const now = performance.now();

                this.frameBuffer.push({ bitmap, timestamp: now });

                // preSeconds 以上古いフレームは破棄＆メモリ解放
                const expireTime = now - (this.preSeconds * 1000);
                while (this.frameBuffer.length > 0 && this.frameBuffer[0].timestamp < expireTime) {
                    const oldItem = this.frameBuffer.shift();
                    if (oldItem.bitmap && typeof oldItem.bitmap.close === 'function') {
                        oldItem.bitmap.close();
                    }
                }
            } catch (err) {
                // ビットマップ生成失敗時はスキップ
            }
        }, this.frameIntervalMs);
    }

    stopBufferingLoop() {
        if (this.captureIntervalId) {
            clearInterval(this.captureIntervalId);
            this.captureIntervalId = null;
        }
    }

    /**
     * 動体検知トリガー
     */
    triggerMotion() {
        if (this.state === 'COOLDOWN' || this.state === 'IDLE') {
            return false;
        }

        if (this.state === 'RECORDING') {
            // 録画中の延長処理
            if (this.extendOnMotion) {
                const currentDuration = (Date.now() - this.recordingStartTime) / 1000;
                if (currentDuration + this.postSeconds <= this.maxDuration) {
                    this.targetPostSeconds = this.postSeconds;
                    this.resetRecordingTimer();
                }
            }
            return true;
        }

        if (this.state === 'BUFFERING') {
            this.startRecordingPipeline();
            return true;
        }

        return false;
    }

    /**
     * 過去バッファ ＋ リアルタイム録画パイプラインの起動
     */
    async startRecordingPipeline() {
        this.stopBufferingLoop();
        this.setState('RECORDING');

        this.recordingStartTime = Date.now();
        this.targetPostSeconds = this.postSeconds;
        this.recordedChunks = [];

        // キャンバスサイズをカメラ解像度に合わせる
        const width = this.video.videoWidth || 1280;
        const height = this.video.videoHeight || 720;
        this.recordCanvas.width = width;
        this.recordCanvas.height = height;

        // キャンバスからクリーンなMediaStreamを生成 (15fps)
        const canvasStream = this.recordCanvas.captureStream(this.fps);

        // マイク音声トラックがあれば追加
        if (this.audioStream) {
            const audioTrack = this.audioStream.getAudioTracks()[0];
            if (audioTrack) {
                canvasStream.addTrack(audioTrack);
            }
        }

        // MediaRecorder 初期化 (単一セッションで最初からキーフレームを生成)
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
            console.error('MediaRecorder起動エラー:', e);
            this.startCooldown();
            return;
        }

        this.mediaRecorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
                this.recordedChunks.push(e.data);
            }
        };

        this.mediaRecorder.start();

        // 過去フレームバッファを取り出す
        const pastFrames = [...this.frameBuffer];
        this.frameBuffer = []; // 参照を移動

        // レンダリングループ（過去フレームをまず描画し、その後ライブカメラ映像を描画）
        await this.runRenderLoop(pastFrames);

        // プログレス通知
        this.progressTimer = setInterval(() => {
            const elapsed = Math.min(this.maxDuration, (Date.now() - this.recordingStartTime) / 1000);
            this.onRecordingProgress(elapsed, this.preSeconds + this.targetPostSeconds);
        }, 200);

        this.resetRecordingTimer();
    }

    async runRenderLoop(pastFrames) {
        // 1. 過去フレームを順次キャンバスに描画
        for (const frame of pastFrames) {
            if (this.state !== 'RECORDING') {
                if (frame.bitmap) frame.bitmap.close();
                continue;
            }

            if (frame.bitmap) {
                this.recordCtx.drawImage(frame.bitmap, 0, 0, this.recordCanvas.width, this.recordCanvas.height);
                frame.bitmap.close();
            }
            // 1フレーム分の時間を待機して滑らかにエンコード
            await new Promise(r => setTimeout(r, this.frameIntervalMs));
        }

        // 2. 過去フレーム再生後は、ライブカメラ映像をそのままキャンバスに毎フレーム描画
        const drawLive = () => {
            if (this.state !== 'RECORDING') return;

            if (this.video && this.video.readyState >= 2) {
                this.recordCtx.drawImage(this.video, 0, 0, this.recordCanvas.width, this.recordCanvas.height);
            }
            this.renderLoopId = setTimeout(drawLive, this.frameIntervalMs);
        };

        drawLive();
    }

    stopRecordingLoop() {
        if (this.renderLoopId) {
            clearTimeout(this.renderLoopId);
            this.renderLoopId = null;
        }
    }

    resetRecordingTimer() {
        if (this.recordingTimer) clearTimeout(this.recordingTimer);

        this.recordingTimer = setTimeout(() => {
            this.finishRecording();
        }, this.targetPostSeconds * 1000);
    }

    finishRecording() {
        if (this.state !== 'RECORDING') return;

        this.clearTimers();
        this.stopRecordingLoop();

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
                // クールダウン完了後にバッファリング監視を自動再開
                this.start();
            }
        }, 1000);
    }

    setState(newState) {
        this.state = newState;
        this.onStateChange(newState);
    }

    clearBuffer() {
        while (this.frameBuffer.length > 0) {
            const item = this.frameBuffer.shift();
            if (item.bitmap && typeof item.bitmap.close === 'function') {
                item.bitmap.close();
            }
        }
    }

    clearTimers() {
        if (this.recordingTimer) clearTimeout(this.recordingTimer);
        if (this.progressTimer) clearInterval(this.progressTimer);
        if (this.cooldownTimer) clearInterval(this.cooldownTimer);
        this.recordingTimer = null;
        this.progressTimer = null;
        this.cooldownTimer = null;
    }
}
