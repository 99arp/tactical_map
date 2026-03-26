//// filepath: /home/qnc/tactical-map/src/image_visualizer.ts
import RosService from '../../services/ros_subscriber';

class ImageVisualizer {
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private rosService: RosService;
    private loggedOnce = false;

    // Offscreen canvas for full-res image
    private offscreenCanvas: HTMLCanvasElement;
    private offscreenCtx: CanvasRenderingContext2D;

    // Size of the *display* box (in canvas pixels)
    // Change these to whatever "small" size you want
    private targetWidth = 400;
    private targetHeight = 300;

    constructor(canvasId: string, rosService: RosService, eventName: string) {
        this.canvas = document.getElementById(canvasId) as HTMLCanvasElement;
        if (!this.canvas) {
            throw new Error(`Canvas with id "${canvasId}" not found`);
        }

        const ctx = this.canvas.getContext('2d');
        if (!ctx) {
            throw new Error('Unable to get 2D context from canvas');
        }

        this.ctx = ctx;
        this.rosService = rosService;

        // Fix the visible canvas size once; we draw inside this box
        this.canvas.width = this.targetWidth;
        this.canvas.height = this.targetHeight;

        // Smoothing when scaling
        this.ctx.imageSmoothingEnabled = true;

        // Offscreen full-res canvas
        this.offscreenCanvas = document.createElement('canvas');
        const offCtx = this.offscreenCanvas.getContext('2d');
        if (!offCtx) {
            throw new Error('Unable to get 2D context from offscreen canvas');
        }
        this.offscreenCtx = offCtx;
        this.offscreenCtx.imageSmoothingEnabled = true;

        this.rosService.addEventListener(eventName, (ev: Event) => {
            const msg = (ev as CustomEvent<any>).detail;

            if (!this.loggedOnce) {
                console.log(`${eventName} msg:`, msg);
                this.loggedOnce = true;
            }

            this.drawImageMsg(msg);
        });
    }

    private drawImageMsg(msg: any) {
        if (!msg) {
            return;
        }

        const { height, width, encoding, data, step } = msg;

        if (!height || !width || !encoding || data == null) {
            console.warn('Image message missing fields:', { height, width, encoding, hasData: data != null });
            return;
        }

        // 1) Normalize data to Uint8Array
        let rawBytes: Uint8Array;

        if (typeof data === 'string') {
            // rosbridge usually sends uint8[] as base64 string
            try {
                const binary = atob(data);
                const len = binary.length;
                rawBytes = new Uint8Array(len);
                for (let i = 0; i < len; i++) {
                    rawBytes[i] = binary.charCodeAt(i);
                }
            } catch (e) {
                console.error('Failed to base64-decode image data:', e);
                return;
            }
        } else if (Array.isArray(data)) {
            rawBytes = new Uint8Array(data);
        } else if (data instanceof Uint8Array) {
            rawBytes = data;
        } else {
            console.warn('Unsupported image data type:', typeof data, data);
            return;
        }

        // 2) Determine channels and check step
        const channels =
            encoding === 'rgb8' || encoding === 'bgr8' ? 3 :
            encoding === 'mono8' ? 1 : null;

        if (channels == null) {
            console.warn('Unsupported encoding:', encoding);
            return;
        }

        const expectedStep = width * channels;
        if (typeof step === 'number' && step !== expectedStep) {
            console.warn(`Unsupported step (padding) in image: step=${step}, expected=${expectedStep}`);
            // Can implement padding handling if needed
            return;
        }

        // 3) Draw full-res RGBA into offscreen canvas
        this.offscreenCanvas.width = width;
        this.offscreenCanvas.height = height;

        const imageData = this.offscreenCtx.createImageData(width, height);
        const dst = imageData.data; // Uint8ClampedArray, RGBA

        if (encoding === 'rgb8') {
            // rawBytes = [R,G,B,R,G,B,...]
            for (let src = 0, dstIdx = 0; src < rawBytes.length; src += 3, dstIdx += 4) {
                dst[dstIdx]     = rawBytes[src];       // R
                dst[dstIdx + 1] = rawBytes[src + 1];   // G
                dst[dstIdx + 2] = rawBytes[src + 2];   // B
                dst[dstIdx + 3] = 255;                 // A
            }
        } else if (encoding === 'bgr8') {
            // rawBytes = [B,G,R,B,G,R,...]
            for (let src = 0, dstIdx = 0; src < rawBytes.length; src += 3, dstIdx += 4) {
                dst[dstIdx]     = rawBytes[src + 2];   // R
                dst[dstIdx + 1] = rawBytes[src + 1];   // G
                dst[dstIdx + 2] = rawBytes[src];       // B
                dst[dstIdx + 3] = 255;                 // A
            }
        } else if (encoding === 'mono8') {
            // rawBytes = [gray, gray, ...]
            for (let src = 0, dstIdx = 0; src < rawBytes.length; src++, dstIdx += 4) {
                const g = rawBytes[src];
                dst[dstIdx]     = g;
                dst[dstIdx + 1] = g;
                dst[dstIdx + 2] = g;
                dst[dstIdx + 3] = 255;
            }
        } else {
            console.warn('Unsupported encoding (should have been caught earlier):', encoding);
            return;
        }

        this.offscreenCtx.putImageData(imageData, 0, 0);

        // 4) Fit proportionally inside targetWidth x targetHeight
        const boxW = this.targetWidth;
        const boxH = this.targetHeight;

        const scale = Math.min(boxW / width, boxH / height, 1); // never upscale
        const drawW = width * scale;
        const drawH = height * scale;

        const offsetX = (boxW - drawW) / 2;
        const offsetY = (boxH - drawH) / 2;

        // Clear visible canvas and draw scaled, centered image
        this.ctx.clearRect(0, 0, boxW, boxH);
        this.ctx.drawImage(
            this.offscreenCanvas,
            0, 0, width, height,           // source rect
            offsetX, offsetY, drawW, drawH // dest rect
        );
    }
}

export default ImageVisualizer;
