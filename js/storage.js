/**
 * storage.js - 設定の管理(localStorage)と録画動画の管理(IndexedDB)
 */

// デフォルト設定
export const DEFAULT_SETTINGS = {
    preSeconds: 3,          // 検知前の録画秒数 (1〜10)
    postSeconds: 5,         // 検知後の録画秒数 (1〜15)
    maxDuration: 30,        // 連続検知時の最大延長秒数 (5〜60)
    extendOnMotion: true,   // 動きが続く限り延長するか
    sensitivity: 25,        // 検知感度 (1〜100: 数値が高いほど敏感)
    minPixelPercent: 0.8,   // 画面変化ピクセル比率のしきい値 (%)
    cooldownSeconds: 4,     // 検知後の待機時間 (秒)
    autoDownload: false,    // 検知時に即時ダウンロードするか
    soundAlert: false,      // 検知時に音を鳴らすか (デフォルトOFF)
    flashAlert: false,      // 検知時に背面LEDを点灯させるか
    vibrateAlert: false,    // 検知時にバイブレーションを鳴らすか (デフォルトOFF)
    stealthMode: false,     // 省電力・ステルスモード
    facingMode: 'environment', // カメラ向き ('environment' | 'user')
    resolution: '720p',     // 解像度 ('480p' | '720p' | '1080p')
    maskGrid: []            // 検知除外マスク (16x9グリッドのboolean配列)
};

const SETTINGS_KEY = 'motion_cam_settings_v1';
const DB_NAME = 'MotionCamDB';
const DB_VERSION = 1;
const STORE_NAME = 'recordings';

/**
 * 設定管理クラス
 */
export class SettingsManager {
    static load() {
        try {
            const raw = localStorage.getItem(SETTINGS_KEY);
            if (!raw) return { ...DEFAULT_SETTINGS };
            const parsed = JSON.parse(raw);
            return { ...DEFAULT_SETTINGS, ...parsed };
        } catch (e) {
            console.error('設定の読み込みに失敗しました:', e);
            return { ...DEFAULT_SETTINGS };
        }
    }

    static save(settings) {
        try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
        } catch (e) {
            console.error('設定の保存に失敗しました:', e);
        }
    }

    static reset() {
        try {
            localStorage.removeItem(SETTINGS_KEY);
            return { ...DEFAULT_SETTINGS };
        } catch (e) {
            console.error('設定のリセットに失敗しました:', e);
            return { ...DEFAULT_SETTINGS };
        }
    }
}

/**
 * IndexedDB 録画ギャラリーストレージクラス
 */
export class RecordingStorage {
    static dbPromise = null;

    static async getDB() {
        if (this.dbPromise) return this.dbPromise;

        this.dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    const store = db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                }
            };

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });

        return this.dbPromise;
    }

    static async saveRecording(blob, thumbnailDataUrl, durationSec) {
        const db = await this.getDB();
        const item = {
            timestamp: Date.now(),
            dateString: new Date().toLocaleString('ja-JP'),
            duration: durationSec,
            size: blob.size,
            blob: blob,
            thumbnail: thumbnailDataUrl
        };

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const req = store.add(item);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    static async getAllRecordings() {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            const req = store.getAll();
            req.onsuccess = () => {
                // 新しい順（降順）にソート
                const results = req.result || [];
                results.sort((a, b) => b.timestamp - a.timestamp);
                resolve(results);
            };
            req.onerror = () => reject(req.error);
        });
    }

    static async deleteRecording(id) {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const req = store.delete(id);
            req.onsuccess = () => resolve(true);
            req.onerror = () => reject(req.error);
        });
    }

    static async clearAllRecordings() {
        const db = await this.getDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const req = store.clear();
            req.onsuccess = () => resolve(true);
            req.onerror = () => reject(req.error);
        });
    }
}
