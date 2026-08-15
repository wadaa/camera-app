/**
 * motion_detector.js - Canvasフレーム差分解析による軽量・高精度な動体検知
 */

export class MotionDetector {
    constructor(videoElement, options = {}) {
        this.video = videoElement;
        
        // 解析用オフスクリーンCanvas（軽量化のため160x90固定）
        this.canvasWidth = 160;
        this.canvasHeight = 90;
        this.canvas = document.createElement('canvas');
        this.canvas.width = this.canvasWidth;
        this.canvas.height = this.canvasHeight;
        this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

        this.prevPixels = null;
        this.isRunning = false;
        this.animationFrameId = null;
        this.lastCheckTime = 0;
        this.checkInterval = 100; // 100msごと（10FPS）で解析して省エネ化

        // 設定値
        this.sensitivity = options.sensitivity || 25; // 1〜100 (高いほど敏感)
        this.minPixelPercent = options.minPixelPercent || 0.8; // 変化比率しきい値(%)
        this.maskGrid = options.maskGrid || []; // 16x9のboolean配列 (true: 除外)

        // コールバック
        this.onMotionDetected = options.onMotionDetected || (() => {});
        this.onScoreUpdate = options.onScoreUpdate || (() => {});
    }

    start() {
        if (this.isRunning) return;
        this.isRunning = true;
        this.prevPixels = null;
        this.lastCheckTime = performance.now();
        this.loop();
    }

    stop() {
        this.isRunning = false;
        if (this.animationFrameId) {
            cancelAnimationFrame(this.animationFrameId);
            this.animationFrameId = null;
        }
        this.prevPixels = null;
    }

    updateConfig(settings) {
        if (settings.sensitivity !== undefined) this.sensitivity = settings.sensitivity;
        if (settings.minPixelPercent !== undefined) this.minPixelPercent = settings.minPixelPercent;
        if (settings.maskGrid !== undefined) this.maskGrid = settings.maskGrid;
    }

    loop() {
        if (!this.isRunning) return;

        const now = performance.now();
        if (now - this.lastCheckTime >= this.checkInterval) {
            this.lastCheckTime = now;
            this.processFrame();
        }

        this.animationFrameId = requestAnimationFrame(() => this.loop());
    }

    processFrame() {
        if (!this.video || this.video.readyState < 2) return;

        // 映像を低解像度Canvasに縮小描画
        this.ctx.drawImage(this.video, 0, 0, this.canvasWidth, this.canvasHeight);
        const frame = this.ctx.getImageData(0, 0, this.canvasWidth, this.canvasHeight);
        const data = frame.data;
        const totalPixels = this.canvasWidth * this.canvasHeight;

        if (!this.prevPixels) {
            // 初回フレームは前フレームとして保持
            this.prevPixels = new Uint8Array(totalPixels);
            for (let i = 0; i < totalPixels; i++) {
                const r = data[i * 4];
                const g = data[i * 4 + 1];
                const b = data[i * 4 + 2];
                // グレースケール変換 (輝度)
                this.prevPixels[i] = (r * 299 + g * 587 + b * 114) / 1000;
            }
            return;
        }

        // 感度からピクセル差分のしきい値を計算 (sensitivity: 1〜100 -> diffThreshold: 45〜10)
        const diffThreshold = Math.max(10, Math.round(45 - (this.sensitivity * 0.35)));
        
        let changedPixels = 0;
        let validPixels = 0;

        const gridCols = 16;
        const gridRows = 9;
        const cellWidth = this.canvasWidth / gridCols;
        const cellHeight = this.canvasHeight / gridRows;

        const currentPixels = new Uint8Array(totalPixels);

        for (let y = 0; y < this.canvasHeight; y++) {
            const gridY = Math.min(gridRows - 1, Math.floor(y / cellHeight));

            for (let x = 0; x < this.canvasWidth; x++) {
                const idx = y * this.canvasWidth + x;
                const gridX = Math.min(gridCols - 1, Math.floor(x / cellWidth));
                const gridIndex = gridY * gridCols + gridX;

                const r = data[idx * 4];
                const g = data[idx * 4 + 1];
                const b = data[idx * 4 + 2];
                const gray = (r * 299 + g * 587 + b * 114) / 1000;
                currentPixels[idx] = gray;

                // マスクされたエリア（除外エリア）はスキップ
                if (this.maskGrid && this.maskGrid[gridIndex] === true) {
                    continue;
                }

                validPixels++;
                const diff = Math.abs(gray - this.prevPixels[idx]);
                if (diff > diffThreshold) {
                    changedPixels++;
                }
            }
        }

        this.prevPixels = currentPixels;

        if (validPixels === 0) validPixels = 1;
        const changePercent = (changedPixels / validPixels) * 100;

        // UIにスコア更新を通知
        this.onScoreUpdate(changePercent, this.minPixelPercent);

        // しきい値を超えたら動体検知
        if (changePercent >= this.minPixelPercent) {
            this.onMotionDetected(changePercent);
        }
    }
}
