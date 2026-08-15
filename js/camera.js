/**
 * camera.js - カメラデバイスの制御、ストリーム取得、フラッシュ(トーチ)制御
 */

export class CameraManager {
    constructor(videoElement) {
        this.video = videoElement;
        this.stream = null;
        this.track = null;
        this.torchSupported = false;
        this.isTorchOn = false;
    }

    /**
     * 指定した条件でカメラを起動
     */
    async start(facingMode = 'environment', resolution = '720p') {
        this.stop();

        const resMap = {
            '480p': { width: { ideal: 640 }, height: { ideal: 480 } },
            '720p': { width: { ideal: 1280 }, height: { ideal: 720 } },
            '1080p': { width: { ideal: 1920 }, height: { ideal: 1080 } }
        };

        const videoConstraints = {
            facingMode: { ideal: facingMode },
            ...(resMap[resolution] || resMap['720p'])
        };

        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: videoConstraints,
                audio: true // 音声も合わせて録音
            });
        } catch (err) {
            console.warn('マイク付きでのカメラ起動に失敗したため、映像のみで再試行します:', err);
            // マイクが許可されない場合は映像のみで起動
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: videoConstraints,
                audio: false
            });
        }

        this.video.srcObject = this.stream;
        await this.video.play();

        this.track = this.stream.getVideoTracks()[0];
        this.checkTorchSupport();

        return this.stream;
    }

    /**
     * カメラ停止
     */
    stop() {
        if (this.isTorchOn) {
            this.setTorch(false).catch(() => {});
        }
        if (this.stream) {
            this.stream.getTracks().forEach(track => track.stop());
            this.stream = null;
            this.track = null;
        }
        if (this.video) {
            this.video.srcObject = null;
        }
    }

    /**
     * トーチ（フラッシュライト）がサポートされているか確認
     */
    checkTorchSupport() {
        if (!this.track) {
            this.torchSupported = false;
            return;
        }

        const capabilities = this.track.getCapabilities ? this.track.getCapabilities() : {};
        this.torchSupported = !!capabilities.torch;
    }

    /**
     * トーチ（フラッシュライト）のON/OFF
     */
    async setTorch(enabled) {
        if (!this.torchSupported || !this.track) return false;
        try {
            await this.track.applyConstraints({
                advanced: [{ torch: enabled }]
            });
            this.isTorchOn = enabled;
            return true;
        } catch (err) {
            console.error('トーチの切り替えに失敗しました:', err);
            return false;
        }
    }

    /**
     * 現在のカメラフレームからサムネイル（DataURL）をキャプチャ
     */
    captureThumbnail(width = 320, height = 180) {
        if (!this.video || this.video.readyState < 2) return null;

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(this.video, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', 0.7);
    }

    getStream() {
        return this.stream;
    }
}
