/**
 * recorder.js - 常時リングバッファリングと動体検知時の前後n秒録画・WebM結合
 */

export class BufferedRecorder {
    constructor(stream, options = {}) {
        this.stream = stream;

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

        // 内部状態 ('IDLE' | 'BUFFERING' | 'RECORDING' | 'COOLDOWN')
        this.state = 'IDLE';
        this.mediaRecorder = null;
        this.ringBuffer = []; // { chunk: Blob, timestamp: number }
        this.activeChunks = [];
        this.headerChunk = null;

        this.recordingStartTime = 0;
        this.recordingTimer = null;
        this.progressTimer = null;
        this.cooldownTimer = null;

        this.targetPostSeconds = this.postSeconds;
        this.actualRecordingStartTimestamp = 0;
    }

    updateStream(newStream) {
        this.stop();
        this.stream = newStream;
    }

    updateConfig(settings) {
        if (settings.preSeconds !== undefined) this.preSeconds = settings.preSeconds;
        if (settings.postSeconds !== undefined) this.postSeconds = settings.postSeconds;
        if (settings.maxDuration !== undefined) this.maxDuration = settings.maxDuration;
        if (settings.extendOnMotion !== undefined) this.extendOnMotion = settings.extendOnMotion;
        if (settings.cooldownSeconds !== undefined) this.cooldownSeconds = settings.cooldownSeconds;
    }

    /**
     * バッファリング（監視）開始
     */
    start() {
        if (!this.stream || this.state === 'BUFFERING' || this.state === 'RECORDING') return;

        this.cleanTimers();
        this.ringBuffer = [];
        this.headerChunk = null;
        this.setState('BUFFERING');

        this.initMediaRecorder();
    }

    /**
     * 録画・バッファリング停止
     */
    stop() {
        this.cleanTimers();
        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            try {
                this.mediaRecorder.stop();
            } catch (e) {}
        }
        this.mediaRecorder = null;
        this.ringBuffer = [];
        this.activeChunks = [];
        this.headerChunk = null;
        this.setState('IDLE');
    }

    initMediaRecorder() {
        if (!this.stream) return;

        const mimeTypes = [
            'video/webm;codecs=vp8,opus',
            'video/webm;codecs=vp9,opus',
            'video/webm'
        ];

        let selectedMimeType = '';
        for (const type of mimeTypes) {
            if (MediaRecorder.isTypeSupported(type)) {
                selectedMimeType = type;
                break;
            }
        }

        const options = selectedMimeType ? { mimeType: selectedMimeType } : {};

        try {
            this.mediaRecorder = new MediaRecorder(this.stream, options);
        } catch (e) {
            console.error('MediaRecorderの初期化に失敗しました:', e);
            return;
        }

        this.mediaRecorder.ondataavailable = (e) => {
            if (!e.data || e.data.size === 0) return;

            const now = Date.now();

            if (!this.headerChunk) {
                this.headerChunk = e.data;
            }

            if (this.state === 'BUFFERING') {
                // リングバッファに蓄積
                this.ringBuffer.push({ chunk: e.data, timestamp: now });

                // preSeconds + 1秒 以上古いチャンクを破棄
                const expireTime = now - ((this.preSeconds + 1) * 1000);
                while (this.ringBuffer.length > 0 && this.ringBuffer[0].timestamp < expireTime) {
                    this.ringBuffer.shift();
                }
            } else if (this.state === 'RECORDING') {
                // 録画中の保存バケットに追加
                this.activeChunks.push(e.data);
            }
        };

        // 1000ms（1秒）ごとにデータチャンクを生成
        this.mediaRecorder.start(1000);
    }

    /**
     * 動体検知トリガー
     */
    triggerMotion() {
        if (this.state === 'COOLDOWN' || this.state === 'IDLE') {
            return false;
        }

        if (this.state === 'RECORDING') {
            // すでに録画中の場合、動きがあれば延長判定
            if (this.extendOnMotion) {
                const currentDuration = (Date.now() - this.recordingStartTime) / 1000;
                if (currentDuration + this.postSeconds <= this.maxDuration) {
                    this.targetPostSeconds = this.postSeconds;
                    // タイマーを再設定
                    this.resetRecordingTimer();
                }
            }
            return true;
        }

        if (this.state === 'BUFFERING') {
            this.startRecordingFromBuffer();
            return true;
        }

        return false;
    }

    startRecordingFromBuffer() {
        this.setState('RECORDING');
        this.recordingStartTime = Date.now();
        this.targetPostSeconds = this.postSeconds;

        // リングバッファから直近 preSeconds 分のチャンクを抽出
        const now = Date.now();
        const cutoffTime = now - (this.preSeconds * 1000);
        const preChunks = this.ringBuffer
            .filter(item => item.timestamp >= cutoffTime)
            .map(item => item.chunk);

        this.activeChunks = [];

        // ヘッダーが欠落しないよう先頭に追加（既にある場合は重複回避）
        if (this.headerChunk && (!preChunks.length || preChunks[0] !== this.headerChunk)) {
            this.activeChunks.push(this.headerChunk);
        }

        this.activeChunks.push(...preChunks);

        // プログレス通知タイマー
        this.progressTimer = setInterval(() => {
            const elapsed = Math.min(this.maxDuration, (Date.now() - this.recordingStartTime) / 1000);
            this.onRecordingProgress(elapsed, this.preSeconds + this.targetPostSeconds);
        }, 200);

        this.resetRecordingTimer();
    }

    resetRecordingTimer() {
        if (this.recordingTimer) {
            clearTimeout(this.recordingTimer);
        }

        // postSeconds 秒後に録画終了処理
        this.recordingTimer = setTimeout(() => {
            this.finishRecording();
        }, this.targetPostSeconds * 1000);
    }

    finishRecording() {
        if (this.state !== 'RECORDING') return;

        this.cleanTimers();

        // 最後のチャンクをフラッシュ要求
        if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
            try {
                this.mediaRecorder.requestData();
            } catch (e) {}
        }

        setTimeout(() => {
            const mimeType = this.mediaRecorder?.mimeType || 'video/webm';
            const totalBlob = new Blob(this.activeChunks, { type: mimeType });
            const totalDurationSec = Math.round(((Date.now() - this.recordingStartTime) / 1000) + this.preSeconds);

            this.onRecordingComplete(totalBlob, totalDurationSec);

            // クールダウン状態へ移行
            this.startCooldown();
        }, 300);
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
                // クールダウン終了後、バッファリング監視を自動再開
                this.ringBuffer = [];
                this.activeChunks = [];
                this.setState('BUFFERING');
            }
        }, 1000);
    }

    setState(newState) {
        this.state = newState;
        this.onStateChange(newState);
    }

    cleanTimers() {
        if (this.recordingTimer) clearTimeout(this.recordingTimer);
        if (this.progressTimer) clearInterval(this.progressTimer);
        if (this.cooldownTimer) clearInterval(this.cooldownTimer);
        this.recordingTimer = null;
        this.progressTimer = null;
        this.cooldownTimer = null;
    }
}
