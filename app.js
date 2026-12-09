(() => {
    'use strict';

    const STORAGE_KEY = 'mujahid-scanner-items-v1';
    const HINT_KEY = 'mujahid-scanner-install-hint';
    const AUTO_PREF_KEY = 'mujahid-scanner-auto';
    const AUTO_SCAN_INTERVAL_MS = 800;
    const MANUAL_MIN_CONFIDENCE = 55;

    // ---------- State ----------
    let items = loadItems();
    let videoStream = null;
    let isProcessing = false;
    let autoScanTimer = null;
    let isAutoScanActive = false;
    let tesseractWorker = null;
    let workerPromise = null;
    let audioCtx = null;
    let lastAutoAdd = { value: null };
    let autoMisses = 0;
    let manualQueued = false;
    let toastTimer = null;
    let cameraBlocked = false;
    let autoScanPref = loadAutoPref();
    let searchQuery = '';
    let zoomLevel = 1;

    // ---------- Elements ----------
    const $ = (id) => document.getElementById(id);
    const video = $('cameraVideo');
    const viewfinder = $('viewfinder');
    const cropCanvas = $('cropCanvas');
    const analysisCanvas = document.createElement('canvas');
    const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });
    const startCameraBtn = $('startCameraBtn');
    const cameraPlaceholder = $('cameraPlaceholder');
    const captureScanBtn = $('captureScanBtn');
    const scanSpinner = $('scanSpinner');
    const zoomButtons = Array.from(document.querySelectorAll('[data-zoom]'));
    const manualNumberInput = $('manualNumberInput');
    const manualAddBtn = $('manualAddBtn');
    const numbersListContainer = $('numbersListContainer');
    const totalSumDisplay = $('totalSumDisplay');
    const itemsCountBadge = $('itemsCountBadge');
    const listBadge = $('listBadge');
    const avgDisplay = $('avgDisplay');
    const maxDisplay = $('maxDisplay');
    const clearAllBtn = $('clearAllBtn');
    const copyListBtn = $('copyListBtn');
    const exportTextBtn = $('exportTextBtn');
    const autoScanToggle = $('autoScanToggle');
    const autoScanDot = $('autoScanDot');
    const autoScanText = $('autoScanText');
    const toast = $('toast');
    const toastMsg = $('toastMsg');
    const toastIcon = $('toastIcon');
    const installHint = $('installHint');
    const dismissInstallHint = $('dismissInstallHint');
    const headerShareBtn = $('headerShareBtn');
    const searchInput = $('searchInput');
    const searchCount = $('searchCount');
    const countCardValue = $('countCardValue');
    const lastDisplay = $('lastDisplay');
    const manualFab = $('manualFab');
    const manualSheet = $('manualSheet');
    const sheetBackdrop = $('sheetBackdrop');
    const manualCloseBtn = $('manualCloseBtn');

    // ---------- Persistence ----------
    function loadItems() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            return parsed
                .filter((it) => it && typeof it.value === 'number' && Number.isFinite(it.value) && it.value > 0)
                .map((it) => ({
                    id: String(it.id || `${it.createdAt || Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
                    value: it.value,
                    time: String(it.time || ''),
                    source: String(it.source || 'دەستی'),
                    createdAt: Number(it.createdAt) || Date.now(),
                }));
        } catch (e) {
            return [];
        }
    }

    function persist() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
        } catch (e) {
            // Storage can be unavailable in private mode; app still works in memory.
        }
    }

    function loadAutoPref() {
        try {
            const stored = localStorage.getItem(AUTO_PREF_KEY);
            return stored === null ? true : stored === '1';
        } catch (e) {
            return true;
        }
    }

    function saveAutoPref(active) {
        try {
            localStorage.setItem(AUTO_PREF_KEY, active ? '1' : '0');
        } catch (e) {
            // ignore
        }
    }

    // ---------- Sound & haptics ----------
    function playClickSound() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();

            const play = () => {
                const now = audioCtx.currentTime;
                const osc = audioCtx.createOscillator();
                const gain = audioCtx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(1320, now);
                gain.gain.setValueAtTime(0.0001, now);
                gain.gain.exponentialRampToValueAtTime(0.16, now + 0.008);
                gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
                osc.connect(gain).connect(audioCtx.destination);
                osc.start(now);
                osc.stop(now + 0.08);
            };

            if (audioCtx.state === 'suspended') {
                audioCtx.resume().then(play).catch(() => {});
            } else {
                play();
            }
        } catch (e) {
            // Audio can be blocked before the first user gesture.
        }
    }

    function playBeep(success = true) {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
            const now = audioCtx.currentTime;
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(success ? 1046.5 : 196, now);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.exponentialRampToValueAtTime(0.2, now + 0.012);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + (success ? 0.14 : 0.22));
            osc.connect(gain).connect(audioCtx.destination);
            osc.start(now);
            osc.stop(now + (success ? 0.16 : 0.24));
        } catch (e) {
            // Audio can be blocked before the first user gesture.
        }
        if (navigator.vibrate) navigator.vibrate(success ? 40 : [50, 50, 50]);
    }

    // ---------- Toast ----------
    function showNotification(message, type = 'info') {
        toastMsg.textContent = message;
        if (type === 'success') {
            toastIcon.className = 'fa-solid fa-circle-check text-emerald-500';
        } else if (type === 'error') {
            toastIcon.className = 'fa-solid fa-circle-exclamation text-rose-500';
        } else {
            toastIcon.className = 'fa-solid fa-circle-info text-emerald-500';
        }
        toast.classList.remove('opacity-0', 'pointer-events-none');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toast.classList.add('opacity-0', 'pointer-events-none');
        }, 2600);
    }

    // ---------- Camera ----------
    function stopCameraStream() {
        if (videoStream) {
            videoStream.getTracks().forEach((track) => track.stop());
            videoStream = null;
        }
    }

    function isCameraReady() {
        return Boolean(
            videoStream &&
            video.readyState >= 2 &&
            !video.paused &&
            !video.ended
        );
    }

    async function startCamera(notifyUser = true) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            showNotification('ئەم وێبگەڕە پشتگیری کامێرا ناکات', 'error');
            return;
        }

        stopCameraStream();

        try {
            videoStream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: { ideal: 'environment' },
                    width: { ideal: 2560 },
                    height: { ideal: 1440 },
                },
                audio: false,
            });
            video.srcObject = videoStream;
            await video.play().catch(() => {});
            const track = videoStream.getVideoTracks()[0];
            if (track && track.applyConstraints) {
                track
                    .applyConstraints({
                        advanced: [
                            { focusMode: 'continuous', exposureMode: 'continuous', whiteBalanceMode: 'continuous' },
                        ],
                    })
                    .catch(() => {});
            }
            cameraBlocked = false;
            cameraPlaceholder.classList.add('hidden');
            setZoom(zoomLevel);
            if (notifyUser) showNotification('کامێرا بە سەرکەوتوویی کرایەوە', 'success');
            initTesseractWorker();
        } catch (err) {
            console.error('Camera access error:', err);
            if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
                cameraBlocked = true;
            }
            cameraPlaceholder.classList.remove('hidden');
            showNotification('تکایە ڕێگە بە کامێرا بدە لە ڕێکخستنەکاندا', 'error');
        }
    }

    function ensureCameraRunning() {
        if (cameraBlocked) return;
        const track = videoStream && videoStream.getVideoTracks ? videoStream.getVideoTracks()[0] : null;
        if (track && track.readyState === 'live') {
            if (video.paused) video.play().catch(() => {});
            return;
        }
        startCamera(false);
    }

    // ---------- Zoom ----------
    function updateZoomControls() {
        zoomButtons.forEach((btn) => {
            btn.classList.toggle('zoom-btn-on', Number(btn.dataset.zoom) === zoomLevel);
        });
    }

    function setZoom(level) {
        zoomLevel = level;
        updateZoomControls();
        video.style.transform = level > 1 ? `scale(${level})` : '';
    }

    // ---------- OCR worker ----------
    function warmUpWorker(worker) {
        try {
            const canvas = document.createElement('canvas');
            canvas.width = 260;
            canvas.height = 90;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#111111';
            ctx.font = 'bold 52px sans-serif';
            ctx.textBaseline = 'middle';
            ctx.fillText('000', 24, 46);
            worker.recognize(canvas).catch(() => {});
        } catch (e) {
            // Warm-up is best effort only.
        }
    }

    function initTesseractWorker() {
        if (tesseractWorker) return Promise.resolve(tesseractWorker);
        if (workerPromise) return workerPromise;

        workerPromise = (async () => {
            if (!window.Tesseract) throw new Error('Tesseract library not loaded');
            const worker = await window.Tesseract.createWorker('eng', 1, {
                workerPath: new URL('assets/vendor/tesseract/worker.min.js', document.baseURI).href,
                corePath: new URL('assets/vendor/tesseract/', document.baseURI).href,
                langPath: new URL('assets/tessdata', document.baseURI).href,
                workerBlobURL: false,
                gzip: true,
            });
            await worker.setParameters({
                tessedit_char_whitelist: '0123456789.,',
                tessedit_pageseg_mode: '7',
                load_system_dawg: '0',
                load_freq_dawg: '0',
                user_defined_dpi: '300',
            });
            warmUpWorker(worker);
            tesseractWorker = worker;
            return worker;
        })().catch((err) => {
            workerPromise = null;
            throw err;
        });

        return workerPromise;
    }

    // ---------- Frame capture (maps the on-screen viewfinder to video pixels) ----------
    function getStripMapping() {
        if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return null;

        // The video may be CSS-scaled for digital zoom, so measure its stage
        // instead of the transformed video box.
        const stageRect = video.parentElement.getBoundingClientRect();
        const frameRect = viewfinder.getBoundingClientRect();
        if (!stageRect.width || !stageRect.height) return null;

        const digitalZoom = zoomLevel;
        const scale = Math.max(stageRect.width / video.videoWidth, stageRect.height / video.videoHeight) * digitalZoom;
        const mediaW = video.videoWidth * scale;
        const mediaH = video.videoHeight * scale;
        const mediaLeft = stageRect.left + (stageRect.width - mediaW) / 2;
        const mediaTop = stageRect.top + (stageRect.height - mediaH) / 2;

        let sx = (frameRect.left - mediaLeft) / scale;
        let sy = (frameRect.top - mediaTop) / scale;
        let sw = frameRect.width / scale;
        let sh = frameRect.height / scale;

        sx = Math.max(0, sx);
        sy = Math.max(0, sy);
        sw = Math.min(sw, video.videoWidth - sx);
        sh = Math.min(sh, video.videoHeight - sy);
        if (sw < 8 || sh < 8) return null;

        return { sx, sy, sw, sh };
    }

    function enhanceCanvas(canvas, binarize = true) {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const width = canvas.width;
        const height = canvas.height;
        const imgData = ctx.getImageData(0, 0, width, height);
        const data = imgData.data;
        const total = width * height;
        const gray = new Uint8ClampedArray(total);
        const histogram = new Uint32Array(256);

        for (let i = 0, p = 0; i < data.length; i += 4, p++) {
            const g = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
            gray[p] = g;
            histogram[g]++;
        }

        const low = ScannerOCR.percentileFromHistogram(histogram, total, 0.02);
        const high = ScannerOCR.percentileFromHistogram(histogram, total, 0.98);
        const span = Math.max(1, high - low);
        const stretched = new Uint32Array(256);
        for (let p = 0; p < total; p++) {
            const value = Math.max(0, Math.min(255, Math.round(((gray[p] - low) * 255) / span)));
            gray[p] = value;
            stretched[value]++;
        }

        const adaptive = binarize === 2 ? ScannerOCR.adaptiveBinarize(gray, width, height) : null;
        const threshold = binarize === true ? ScannerOCR.otsuFromHistogram(stretched, total) : -1;
        for (let p = 0; p < total; p++) {
            const value = adaptive ? (adaptive[p] ? 0 : 255) : binarize === true ? (gray[p] < threshold ? 0 : 255) : gray[p];
            const i = p * 4;
            data[i] = value;
            data[i + 1] = value;
            data[i + 2] = value;
            data[i + 3] = 255;
        }

        ctx.putImageData(imgData, 0, 0);
    }

    function captureViewfinderFrame(binarize = true, valueFocus = false) {
        const square = getStripMapping();
        if (!square) return null;

        const { sx, sy, sw, sh } = square;
        const videoW = video.videoWidth || sw;
        const videoH = video.videoHeight || sh;

        // Analyze a thin band around the square too, so a line that the
        // square edge cuts through can be told apart from one that fits.
        const haloX = Math.max(8, Math.round(sw * 0.06));
        const haloY = Math.max(8, Math.round(sh * 0.12));
        const ax = Math.max(0, sx - haloX);
        const ay = Math.max(0, sy - haloY);
        const ax2 = Math.min(videoW, sx + sw + haloX);
        const ay2 = Math.min(videoH, sy + sh + haloY);
        const drawW = ax2 - ax;
        const drawH = ay2 - ay;

        // This pass only locates the text band; OCR still uses the full camera
        // crop. Bound the analysis image to reduce per-frame work on phones.
        const analysisScale = Math.min(1, 640 / Math.max(drawW, drawH));
        const aw = Math.max(1, Math.round(drawW * analysisScale));
        const ah = Math.max(1, Math.round(drawH * analysisScale));

        analysisCanvas.width = aw;
        analysisCanvas.height = ah;
        analysisCtx.drawImage(video, ax, ay, drawW, drawH, 0, 0, aw, ah);

        const analysisData = analysisCtx.getImageData(0, 0, aw, ah).data;
        const totalPixels = aw * ah;
        const gray = new Uint8ClampedArray(totalPixels);

        for (let i = 0, p = 0; i < analysisData.length; i += 4, p++) {
            gray[p] = (analysisData[i] * 0.299 + analysisData[i + 1] * 0.587 + analysisData[i + 2] * 0.114) | 0;
        }

        const binary = ScannerOCR.adaptiveBinarize(gray, aw, ah);
        const inverseScale = 1 / analysisScale;

        const sqLeft = (sx - ax) * analysisScale;
        const sqTop = (sy - ay) * analysisScale;
        const sqRight = (sx + sw - ax) * analysisScale;
        const sqBottom = (sy + sh - ay) * analysisScale;

        const regionVideo = (region) => ({
            x: ax + region.left * inverseScale,
            y: ay + region.top * inverseScale,
            w: region.width * inverseScale,
            h: region.height * inverseScale,
        });
        const tolerance = 2;
        const insideSquare = (region) =>
            region.left >= sqLeft - tolerance &&
            region.top >= sqTop - tolerance &&
            region.left + region.width <= sqRight + tolerance &&
            region.top + region.height <= sqBottom + tolerance;

        // Values on forms are commonly right-aligned below their label.
        // Bias focus toward the value so OCR does not turn label strokes into digits.
        const focusX = sqLeft + (sqRight - sqLeft) * 0.72;
        let band = ScannerOCR.findTextRegion(binary, aw, ah, focusX);
        let detected = null;

        if (band) {
            if (insideSquare(band)) {
                detected = regionVideo(band);
            } else {
                // The band reaches the halo, so the square may be cutting the
                // line. Look at the square alone: a complete line there is
                // safe, anything still touching the square border is clipped.
                const sqX = Math.max(0, Math.round(sqLeft));
                const sqY = Math.max(0, Math.round(sqTop));
                const sqW = Math.max(1, Math.min(aw - sqX, Math.round(sqRight) - sqX));
                const sqH = Math.max(1, Math.min(ah - sqY, Math.round(sqBottom) - sqY));
                const sub = new Uint8Array(sqW * sqH);
                for (let y = 0; y < sqH; y++) {
                    const from = (sqY + y) * aw + sqX;
                    sub.set(binary.subarray(from, from + sqW), y * sqW);
                }
                const subBand = ScannerOCR.findTextRegion(sub, sqW, sqH, focusX - sqX);
                if (!subBand) return null;
                const clipped =
                    subBand.left <= 1 ||
                    subBand.top <= 1 ||
                    subBand.left + subBand.width >= sqW - 1 ||
                    subBand.top + subBand.height >= sqH - 1;
                if (clipped) return null;
                detected = {
                    x: ax + (sqX + subBand.left) * inverseScale,
                    y: ay + (sqY + subBand.top) * inverseScale,
                    w: subBand.width * inverseScale,
                    h: subBand.height * inverseScale,
                };
            }
        }

        // Forms often put a label above a right-aligned value. If the
        // label row is detected first, retry a tight lower-right value crop.
        const isWideValueCrop = valueFocus === 'wide';
        let cropX = valueFocus ? sx + sw * (isWideValueCrop ? 0.52 : 0.62) : sx;
        let cropY = valueFocus ? sy + sh * 0.49 : sy;
        let cropW = valueFocus ? sw * (isWideValueCrop ? 0.36 : 0.21) : sw;
        let cropH = valueFocus ? sh * 0.48 : sh;
        let upscale = valueFocus
            ? Math.min(6, Math.max(2, 60 / Math.max(1, sh * 0.18)))
            : Math.min(2.5, Math.max(1.5, 900 / Math.max(1, sw)));

        if (detected && !valueFocus) {
            const padXp = Math.max(8, Math.round(detected.w * 0.14));
            const padYp = Math.max(8, Math.round(detected.h * 0.5));
            const rx = Math.max(sx, detected.x - padXp);
            const ry = Math.max(sy, detected.y - padYp);
            const rr = Math.min(sx + sw, detected.x + detected.w + padXp);
            const rb = Math.min(sy + sh, detected.y + detected.h + padYp);

            cropX = rx;
            cropY = ry;
            cropW = rr - rx;
            cropH = rb - ry;

            upscale = Math.min(6, Math.max(2, 60 / Math.max(1, detected.h)));
        }

        // Never include anything outside the square in the OCR image.
        const cropRight = Math.min(sx + sw, cropX + cropW);
        const cropBottom = Math.min(sy + sh, cropY + cropH);
        cropX = Math.max(sx, cropX);
        cropY = Math.max(sy, cropY);
        cropW = cropRight - cropX;
        cropH = cropBottom - cropY;
        if (cropW < 8 || cropH < 8) return null;

        // Keep the line near 1000px wide: enough detail for Tesseract without
        // wasting time on oversized images.
        upscale = Math.min(upscale, 1000 / Math.max(1, cropW));
        const outW = Math.max(1, Math.round(cropW * upscale));
        const outH = Math.max(1, Math.round(cropH * upscale));

        cropCanvas.width = outW;
        cropCanvas.height = outH;
        const ctx = cropCanvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

        enhanceCanvas(cropCanvas, binarize);

        // Reject a lower-right fallback crop if a digit touches its left edge;
        // that can mean a longer value was cut and only its suffix remains.
        let valueCropClipped = false;
        if (valueFocus) {
            const pixels = ctx.getImageData(0, 0, outW, outH).data;
            const edgeWidth = Math.max(2, Math.round(outW * 0.12));
            const yStart = Math.round(outH * 0.12);
            const yEnd = Math.round(outH * 0.88);
            let darkEdgePixels = 0;
            for (let y = yStart; y < yEnd; y++) {
                for (let x = 0; x < edgeWidth; x++) {
                    if (pixels[(y * outW + x) * 4] < 110) darkEdgePixels++;
                }
            }
            valueCropClipped = darkEdgePixels >= Math.max(3, Math.round(outH * 0.04));
        }

        // Tesseract needs whitespace around the glyphs; a plain white frame
        // measurably improves recognition of short digit strings.
        const margin = Math.max(14, Math.round(outH * 0.25));
        const padded = document.createElement('canvas');
        padded.width = outW + margin * 2;
        padded.height = outH + margin * 2;
        const paddedCtx = padded.getContext('2d');
        paddedCtx.fillStyle = '#ffffff';
        paddedCtx.fillRect(0, 0, padded.width, padded.height);
        paddedCtx.drawImage(cropCanvas, margin, margin);
        padded.dataset.ocrBinarized = binarize === false ? 'false' : 'true';
        padded.dataset.ocrClipped = valueCropClipped ? 'true' : 'false';
        padded.dataset.ocrValueFocused = valueFocus ? 'true' : 'false';
        padded.dataset.ocrTextLike =
            !valueFocus && detected && detected.w / Math.max(1, detected.h) > 5.5 ? 'true' : 'false';

        return padded;
    }

    // ---------- OCR ----------
    function parseNumberFromOCR(text) {
        return window.ScannerOCR ? ScannerOCR.parseNumber(text) : null;
    }

    // Reads ٠١٢٣٤٥٦٧٨٩ with the bundled classifier; Tesseract's English model
    // cannot read these shapes at all.
    function recognizeArabicCanvas(canvas) {
        if (!window.ScannerOCR || typeof ScannerOCR.recognizeArabicDigits !== 'function') return null;
        const width = canvas.width;
        const height = canvas.height;
        if (width < 12 || height < 12) return null;

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const data = ctx.getImageData(0, 0, width, height).data;
        const total = width * height;
        const gray = new Uint8ClampedArray(total);
        const isBinary = canvas.dataset.ocrBinarized === 'true';
        const histogram = isBinary ? null : new Uint32Array(256);
        for (let i = 0, p = 0; i < data.length; i += 4, p++) {
            const g = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
            gray[p] = g;
            if (histogram) histogram[g]++;
        }

        // A binarized frame has only 0/255 values, so Otsu adds a full image
        // pass without improving the split. Keep Otsu for grayscale frames.
        let threshold = 128;
        if (!isBinary) {
            threshold = ScannerOCR.otsuFromHistogram(histogram, total);
            if (threshold <= 0 || threshold >= 255) threshold = 128;
        }
        const binary = new Uint8Array(total);
        for (let p = 0; p < total; p++) binary[p] = gray[p] < threshold ? 1 : 0;

        const read = ScannerOCR.recognizeArabicDigits(binary, width, height);
        if (!read) return null;
        const candidate = parseNumberFromOCR(read.text);
        if (candidate === null) return null;
        return { candidate, confidence: read.confidence };
    }

    async function recognizeFrame(worker, image) {
        const outputs = { text: true, blocks: false, hocr: false, tsv: false };
        let result;
        try {
            result = await worker.recognize(image, {}, outputs);
        } catch (err) {
            // Some iOS builds reject canvas input; a PNG data URL always works.
            result = await worker.recognize(image.toDataURL('image/png'));
        }
        const data = (result && result.data) || {};
        let candidate = parseNumberFromOCR(data.text || '');
        let confidence = typeof data.confidence === 'number' ? data.confidence : 0;

        // English Tesseract sometimes emits a few bogus Latin digits (with no
        // confidence) when it looks at Arabic-Indic numerals. Treat a read that
        // weak, with no Latin letters around it, as "nothing found" and let
        // the Arabic classifier try. A confident Latin read is never replaced.
        const hasLetters = /[A-Za-z]/.test(data.text || '');
        if (candidate === null || (confidence < 45 && !hasLetters)) {
            const arabic = recognizeArabicCanvas(image);
            if (arabic && (candidate === null || arabic.confidence > confidence)) {
                candidate = arabic.candidate;
                confidence = arabic.confidence;
            }
        }
        return {
            candidate,
            confidence,
            clipped: image.dataset && image.dataset.ocrClipped === 'true',
            valueFocused: image.dataset && image.dataset.ocrValueFocused === 'true',
            textLike: image.dataset && image.dataset.ocrTextLike === 'true',
        };
    }

    async function performScan(isAuto = false) {
        if (isProcessing) return;

        if (!isCameraReady()) {
            if (!isAuto) {
                cameraPlaceholder.classList.remove('hidden');
                showNotification('تکایە سەرەتا کامێرا بکەرەوە', 'error');
            }
            return;
        }

        isProcessing = true;
        if (!isAuto) scanSpinner.classList.remove('hidden');

        try {
            const worker = await initTesseractWorker();
            const frames = [
                () => captureViewfinderFrame(2),
                () => captureViewfinderFrame(true),
                () => captureViewfinderFrame(false),
                () => captureViewfinderFrame(false, 'wide'),
                () => captureViewfinderFrame(false, true),
                () => captureViewfinderFrame(2, 'wide'),
                () => captureViewfinderFrame(2, true),
            ];
            let best = null;
            let captured = false;
            const reads = [];

            for (let attempt = 0; attempt < frames.length; attempt++) {
                const image = frames[attempt]();
                if (!image) continue;
                captured = true;

                const result = await recognizeFrame(worker, image);
                if (result.candidate !== null && !result.clipped && !result.textLike) {
                    reads.push(result);
                    // A very clear read is safe to return immediately; unclear
                    // frames still require agreement from a second preprocessing pass.
                    if (result.confidence >= 90) {
                        best = result;
                        break;
                    }
                    const matching = reads.filter((read) => read.candidate === result.candidate);
                    const matchingConfidence = matching.reduce(
                        (sum, read) => sum + Math.max(0, read.confidence),
                        0
                    );
                    // Two weak reads of label strokes must not become a number.
                    // Keep uncertain reads moving until they agree with enough
                    // combined confidence or the value-focused crop is tried.
                    if (matching.length >= 2 && matchingConfidence >= 90) {
                        best = {
                            candidate: result.candidate,
                            confidence: Math.round(matchingConfidence / matching.length),
                        };
                        break;
                    }
                }
                if (attempt < frames.length - 1) {
                    await new Promise((resolve) => setTimeout(resolve, isAuto ? 60 : 120));
                }
            }

            if (best && best.candidate !== null) {
                if (isAuto) {
                    autoMisses = 0;
                    // Keep aiming at the same paper without adding duplicates.
                    if (lastAutoAdd.value === best.candidate) return;

                    lastAutoAdd = { value: best.candidate };
                    playBeep(true);
                    addNumberToList(best.candidate, 'کامێرا (خۆکار)');
                    showNotification(`ژمارەی ${formatNumber(best.candidate)} زیادکرا`, 'success');
                } else {
                    playBeep(true);
                    lastAutoAdd = { value: best.candidate };
                    autoMisses = 0;
                    addNumberToList(best.candidate, 'کامێرا');
                    if (best.confidence >= MANUAL_MIN_CONFIDENCE) {
                        showNotification(`ژمارەی ${formatNumber(best.candidate)} زیادکرا`, 'success');
                    } else {
                        showNotification(`ژمارەی ${formatNumber(best.candidate)} زیادکرا، بەڵام کەمێک ناڕوون بوو`, 'error');
                    }
                }
            } else if (isAuto) {
                autoMisses++;
                if (autoMisses >= 2) lastAutoAdd = { value: null };
            } else {
                playBeep(false);
                showNotification(
                    captured
                        ? 'ژمارەکە نەخوێندرایەوە، تکایە نزیکتر یان لە ڕووناکی باشتر بکەرەوە'
                        : 'ژمارەکە بە تەواوی لەناو چوارگۆشەکە دابنێ و دووبارە تاقی بکەرەوە',
                    'error'
                );
            }
        } catch (err) {
            console.error('Scan Error:', err);
            tesseractWorker = null;
            workerPromise = null;
            if (!isAuto) showNotification('هەڵەیەک لە خوێندنەوە ڕوویدا', 'error');
        } finally {
            isProcessing = false;
            scanSpinner.classList.add('hidden');
            if (manualQueued) {
                manualQueued = false;
                performScan(false);
            }
        }
    }

    function requestManualScan() {
        playClickSound();
        // Never drop a tap while the auto scanner is busy; run it right after.
        if (isProcessing) {
            manualQueued = true;
            return;
        }
        performScan(false);
    }

    // ---------- List & calculations ----------
    function addNumberToList(num, source = 'دەستی') {
        const now = new Date();
        const timeStr = now.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
        });

        items.unshift({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            value: num,
            time: timeStr,
            source,
            createdAt: Date.now(),
        });

        persist();
        renderList();
        updateCalculations();
    }

    function removeItem(id) {
        items = items.filter((item) => item.id !== id);
        persist();
        renderList();
        updateCalculations();
        showNotification('ژمارەکە سڕایەوە');
    }

    function formatNumber(num) {
        return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
    }

    function updateCalculations() {
        const count = items.length;
        itemsCountBadge.textContent = `${count} دانە`;
        listBadge.textContent = count;
        countCardValue.textContent = count;
        lastDisplay.textContent = count ? formatNumber(items[0].value) : '0';

        if (count === 0) {
            totalSumDisplay.textContent = '0';
            avgDisplay.textContent = '0';
            maxDisplay.textContent = '0';
            return;
        }

        const total = items.reduce((acc, curr) => acc + curr.value, 0);
        const avg = total / count;
        const max = Math.max(...items.map((item) => item.value));

        totalSumDisplay.textContent = formatNumber(total);
        avgDisplay.textContent = formatNumber(Math.round(avg * 100) / 100);
        maxDisplay.textContent = formatNumber(max);
    }

    function getFilteredItems() {
        const query = searchQuery.trim();
        if (!query) return items;

        const digits = query.replace(/[,\s]/g, '');
        return items.filter((item) => {
            const formatted = formatNumber(item.value);
            return formatted.includes(query) || String(item.value).includes(digits);
        });
    }

    function emptyStateMarkup(filteredOut) {
        if (filteredOut) {
            return `
                <div class="py-10 px-5 text-center border-2 border-dashed border-[#dbe5e0] rounded-[24px]">
                    <div class="w-14 h-14 mx-auto rounded-2xl bg-[#f2f5f4] text-[#a9b8b0] flex items-center justify-center text-2xl mb-3">
                        <i class="fa-solid fa-magnifying-glass"></i>
                    </div>
                    <p class="text-sm font-bold text-slate-700">هیچ ئەنجامێک نەدۆزرایەوە</p>
                    <p class="text-[11px] text-slate-500 mt-1">ژمارەیەکی تر تاقی بکەرەوە</p>
                </div>
            `;
        }

        return `
            <div class="py-10 px-5 text-center border-2 border-dashed border-[#dbe5e0] rounded-[24px]">
                <div class="w-14 h-14 mx-auto rounded-2xl bg-[#f2f5f4] text-[#a9b8b0] flex items-center justify-center text-2xl mb-3">
                    <i class="fa-regular fa-folder-open"></i>
                </div>
                <p class="text-sm font-bold text-slate-700">هیچ ژمارەیەک تۆمار نەکراوە</p>
                <p class="text-[11px] text-slate-500 mt-1 mb-4">بۆ دەستپێکردن کامێراکە بکەرەوە یان بە دەست زیاد بکە</p>
                <button data-empty-add class="px-5 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl text-xs font-bold active:scale-95 transition">
                    زیادکردنی ژمارەی نوێ
                </button>
            </div>
        `;
    }

    function renderList() {
        const visible = getFilteredItems();
        searchCount.textContent = `${visible.length} ئەنجام`;
        searchCount.classList.toggle('hidden', !searchQuery.trim());

        if (visible.length === 0) {
            numbersListContainer.innerHTML = emptyStateMarkup(items.length > 0);
            return;
        }

        numbersListContainer.innerHTML = visible
            .map((item, index) => {
                const displayIndex = visible.length - index;
                return `
                <div class="bg-white rounded-2xl border border-[#eef1ef] px-3.5 py-3 flex items-center justify-between gap-3 shadow-[0_2px_10px_rgba(18,45,35,0.04)]">
                    <div class="flex items-center gap-3 min-w-0">
                        <span class="w-8 h-8 shrink-0 rounded-xl bg-emerald-50 text-emerald-600 font-bold text-[11px] flex items-center justify-center font-mono">
                            ${displayIndex}
                        </span>
                        <div class="min-w-0">
                            <div class="text-[17px] font-extrabold text-slate-900 font-mono tracking-wide tabular truncate" dir="ltr">
                                ${formatNumber(item.value)}
                            </div>
                            <div class="text-[10px] text-slate-400 flex items-center gap-2 mt-0.5">
                                <span><i class="fa-regular fa-clock ml-1"></i>${item.time}</span>
                                <span class="w-1 h-1 rounded-full bg-slate-300"></span>
                                <span class="text-emerald-600/90 font-medium">${item.source}</span>
                            </div>
                        </div>
                    </div>
                    <button data-remove="${item.id}" class="w-8 h-8 shrink-0 rounded-xl bg-[#f6f8f7] hover:bg-rose-50 hover:text-rose-500 text-slate-400 flex items-center justify-center text-xs transition" aria-label="سڕینەوە">
                        <i class="fa-regular fa-trash-can"></i>
                    </button>
                </div>
                `;
            })
            .join('');
    }

    // ---------- Copy & share ----------
    function buildListText() {
        const total = items.reduce((acc, curr) => acc + curr.value, 0);
        let text = '📋 لیستی ژمارەکان:\n';
        text += '-------------------------\n';
        items
            .slice()
            .reverse()
            .forEach((item, i) => {
                text += `${i + 1}. ${formatNumber(item.value)}\n`;
            });
        text += '-------------------------\n';
        text += `کۆی گشتی: ${formatNumber(total)}\n`;
        text += `ژمارەی بڕگەکان: ${items.length}\n`;
        text += 'دیزاینکراوە لەلایەن: MUJAHED GALALY';
        return text;
    }

    async function copyText(text) {
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (e) {
            // fall through to legacy path
        }
        try {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.setAttribute('readonly', '');
            textarea.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
            document.body.appendChild(textarea);
            textarea.select();
            textarea.setSelectionRange(0, text.length);
            const ok = document.execCommand('copy');
            document.body.removeChild(textarea);
            return ok;
        } catch (e) {
            return false;
        }
    }

    async function copyListToClipboard() {
        if (items.length === 0) {
            showNotification('هیچ ژمارەیەک نییە بۆ کۆپیکردن!', 'error');
            return;
        }
        const ok = await copyText(buildListText());
        if (ok) {
            playBeep(true);
            showNotification('تەواوی لیست و کۆی گشتی کۆپی کرا', 'success');
        } else {
            showNotification('کۆپیکردن سەرکەوتوو نەبوو', 'error');
        }
    }

    async function shareOrExport() {
        if (items.length === 0) {
            showNotification('هیچ زانیارییەک نییە بۆ هاوبەشکردن', 'error');
            return;
        }

        const total = items.reduce((acc, curr) => acc + curr.value, 0);
        const shareData = {
            title: 'کۆی گشتی ژمارەکان',
            text: `کۆی گشتی: ${formatNumber(total)} (${items.length} ژمارە)`,
        };

        if (navigator.share) {
            try {
                await navigator.share(shareData);
                return;
            } catch (err) {
                if (err && err.name === 'AbortError') return;
            }
        }
        copyListToClipboard();
    }

    // ---------- Auto scan ----------
    function setAutoScanUi(active) {
        if (active) {
            autoScanDot.className = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse';
            autoScanText.textContent = 'خۆکار: بەڵێ';
            autoScanToggle.classList.add('auto-chip-on');
        } else {
            autoScanDot.className = 'w-2 h-2 rounded-full bg-slate-400';
            autoScanText.textContent = 'خۆکار: نا';
            autoScanToggle.classList.remove('auto-chip-on');
        }
    }

    function setAutoScan(active, announce = true) {
        isAutoScanActive = active;
        autoScanPref = active;
        saveAutoPref(active);
        setAutoScanUi(active);

        clearInterval(autoScanTimer);
        autoScanTimer = null;

        if (active) {
            if (announce) showNotification('خوێندنەوەی خۆکار چالاک کرا', 'success');
            ensureCameraRunning();
            autoScanTimer = setInterval(() => {
                if (!isProcessing && isAutoScanActive) performScan(true);
            }, AUTO_SCAN_INTERVAL_MS);
        } else {
            lastAutoAdd = { value: null };
            if (announce) showNotification('خوێندنەوەی خۆکار ناچالاک کرا');
        }
    }

    function toggleAutoScan() {
        setAutoScan(!isAutoScanActive, true);
    }

    // ---------- Reset ----------
    function resetAll() {
        if (items.length === 0) return;
        const confirmed = window.confirm('دڵنیایی لە سڕینەوەی هەموو ژمارەکان؟');
        if (!confirmed) return;

        items = [];
        lastAutoAdd = { value: null };
        searchQuery = '';
        searchInput.value = '';
        persist();
        renderList();
        updateCalculations();
        showNotification('هەموو ژمارەکان پاککرانەوە');
    }

    // ---------- Install hint (iOS Safari) ----------
    function setupInstallHint() {
        const standalone =
            window.matchMedia('(display-mode: standalone)').matches ||
            window.navigator.standalone === true;
        const isIOS =
            /iPad|iPhone|iPod/.test(navigator.userAgent) ||
            (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

        let dismissed = false;
        try {
            dismissed = localStorage.getItem(HINT_KEY) === '1';
        } catch (e) {
            dismissed = false;
        }

        if (!standalone && isIOS && !dismissed) {
            installHint.classList.remove('hidden');
        }

        dismissInstallHint.addEventListener('click', () => {
            installHint.classList.add('hidden');
            try {
                localStorage.setItem(HINT_KEY, '1');
            } catch (e) {
                // ignore
            }
        });
    }

    // ---------- Manual add sheet ----------
    function openManualSheet() {
        manualSheet.classList.remove('hidden');
        window.setTimeout(() => manualNumberInput.focus(), 120);
    }

    function closeManualSheet() {
        manualSheet.classList.add('hidden');
        manualNumberInput.blur();
    }

    // ---------- Events ----------
    startCameraBtn.addEventListener('click', () => {
        cameraBlocked = false;
        startCamera(true);
    });
    captureScanBtn.addEventListener('click', requestManualScan);
    autoScanToggle.addEventListener('click', toggleAutoScan);
    zoomButtons.forEach((btn) => {
        btn.addEventListener('click', () => setZoom(Number(btn.dataset.zoom)));
    });

    manualAddBtn.addEventListener('click', () => {
        const val = parseFloat(manualNumberInput.value);
        if (!Number.isFinite(val) || val <= 0) {
            showNotification('تکایە ژمارەیەکی دروست بنووسە', 'error');
            return;
        }
        addNumberToList(val, 'دەستی');
        manualNumberInput.value = '';
        closeManualSheet();
        showNotification(`ژمارەی ${formatNumber(val)} زیادکرا`, 'success');
    });

    manualNumberInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') manualAddBtn.click();
    });

    manualFab.addEventListener('click', openManualSheet);
    manualCloseBtn.addEventListener('click', closeManualSheet);
    sheetBackdrop.addEventListener('click', closeManualSheet);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !manualSheet.classList.contains('hidden')) closeManualSheet();
    });

    numbersListContainer.addEventListener('click', (e) => {
        const removeBtn = e.target.closest('[data-remove]');
        if (removeBtn) {
            removeItem(removeBtn.getAttribute('data-remove'));
            return;
        }
        if (e.target.closest('[data-empty-add]')) openManualSheet();
    });

    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        renderList();
    });

    clearAllBtn.addEventListener('click', resetAll);
    copyListBtn.addEventListener('click', copyListToClipboard);
    exportTextBtn.addEventListener('click', shareOrExport);
    headerShareBtn.addEventListener('click', shareOrExport);

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) ensureCameraRunning();
    });

    window.addEventListener('pageshow', (event) => {
        if (event.persisted) ensureCameraRunning();
    });

    // ---------- Boot ----------
    renderList();
    updateCalculations();
    setupInstallHint();

    if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    window.setTimeout(() => {
        if (autoScanPref) {
            setAutoScan(true, false);
        } else {
            startCamera(false);
        }
    }, 350);
})();
