import type {
  DecodedGifAnimation,
  EditParams,
  ExifMetadata,
  HistogramData,
} from "./types";

interface ViewerWasmExports {
  memory: WebAssembly.Memory;
  wasm_alloc(size: number): number;
  wasm_dealloc(ptr: number, size: number): void;
  dsp_process_rgba(
    srcPtr: number,
    dstPtr: number,
    w: number,
    h: number,
    paramsPtr: number,
    paramsLen: number
  ): number;
  transform_free_rotate_perspective(
    srcPtr: number,
    dstPtr: number,
    w: number,
    h: number,
    angleDeg: number,
    perspH: number,
    perspV: number,
    autoCrop: number
  ): number;
  compute_histogram(
    rgbaPtr: number,
    w: number,
    h: number,
    outPtr: number
  ): number;
  transform_rotate_90(
    srcPtr: number,
    w: number,
    h: number,
    dir: number,
    dstPtr: number
  ): number;
  transform_flip(
    ptr: number,
    w: number,
    h: number,
    horizontal: number
  ): number;
  transform_resize_bicubic(
    srcPtr: number,
    sw: number,
    sh: number,
    dstPtr: number,
    dw: number,
    dh: number
  ): number;
  decode_extended_image(
    bytesPtr: number,
    bytesLen: number,
    extPtr: number,
    extLen: number
  ): number;
  decoded_image_width(): number;
  decoded_image_height(): number;
  decoded_image_ptr(): number;
  decoded_image_free(): void;
  gif_decode(bytesPtr: number, bytesLen: number, maxFrames: number): number;
  gif_width(): number;
  gif_height(): number;
  gif_frame_delay_ms(index: number): number;
  gif_frame_ptr(index: number): number;
  gif_free(): void;
  parse_exif_metadata(bytesPtr: number, bytesLen: number): number;
  exif_metadata_ptr(): number;
  encode_image_bytes(
    rgbaPtr: number,
    w: number,
    h: number,
    formatId: number
  ): number;
  encoded_output_ptr(): number;
  encoded_output_free(): void;
}

const HISTOGRAM_U32_LEN = 256 * 4 + 4;
const PARAM_F32_LEN = 14;

let wasmPromise: Promise<ViewerWasmExports> | null = null;
let loadedCore: ViewerWasmExports | null = null;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

export async function loadWasmCore(): Promise<ViewerWasmExports> {
  if (loadedCore) return loadedCore;
  if (wasmPromise) return wasmPromise;
  wasmPromise = (async () => {
    const url = new URL("./pkg/image_viewer_core.wasm", window.location.href).toString();
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`加载 Rust WASM 核心失败: HTTP ${resp.status}`);
    }
    const bytes = await resp.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    loadedCore = instance.exports as unknown as ViewerWasmExports;
    return loadedCore;
  })();
  return wasmPromise;
}

/** Run full Rust WASM DSP pipeline (+ optional free-angle rotation & perspective correction). */
export async function wasmProcessImageData(
  src: ImageData,
  params: EditParams
): Promise<ImageData> {
  const core = await loadWasmCore();
  const w = src.width;
  const h = src.height;
  const byteLen = src.data.byteLength;
  const paramBytes = PARAM_F32_LEN * 4;

  const needGeo =
    Math.abs(params.freeAngle) > 1e-3 ||
    Math.abs(params.perspH) > 1e-4 ||
    Math.abs(params.perspV) > 1e-4;

  const srcPtr = core.wasm_alloc(byteLen);
  const dstPtr = core.wasm_alloc(byteLen);
  const paramPtr = core.wasm_alloc(paramBytes);
  if (!srcPtr || !dstPtr || !paramPtr) {
    if (srcPtr) core.wasm_dealloc(srcPtr, byteLen);
    if (dstPtr) core.wasm_dealloc(dstPtr, byteLen);
    if (paramPtr) core.wasm_dealloc(paramPtr, paramBytes);
    throw new Error("WASM 线性内存分配失败");
  }

  try {
    new Uint8Array(core.memory.buffer, srcPtr, byteLen).set(src.data);

    let inputForDsp = srcPtr;
    let outputForDsp = dstPtr;

    if (needGeo) {
      core.transform_free_rotate_perspective(
        srcPtr,
        dstPtr,
        w,
        h,
        params.freeAngle,
        params.perspH,
        params.perspV,
        params.autoCropRotated ? 1 : 0
      );
      inputForDsp = dstPtr;
      outputForDsp = srcPtr;
    }

    const pArr = new Float32Array(core.memory.buffer, paramPtr, PARAM_F32_LEN);
    pArr[0] = params.brightness;
    pArr[1] = params.contrast;
    pArr[2] = params.gamma;
    pArr[3] = params.saturation;
    pArr[4] = params.cyanRed;
    pArr[5] = params.magentaGreen;
    pArr[6] = params.yellowBlue;
    pArr[7] = params.ldcShadows;
    pArr[8] = params.ldcHighlights;
    pArr[9] = params.sharpness;
    pArr[10] = params.sharpenRadius;
    pArr[11] = params.autoCorrect ? 1 : 0;
    pArr[12] = params.landscape ? 1 : 0;
    pArr[13] = params.channelMode;

    core.dsp_process_rgba(inputForDsp, outputForDsp, w, h, paramPtr, PARAM_F32_LEN);

    const out = new Uint8ClampedArray(byteLen);
    out.set(new Uint8Array(core.memory.buffer, outputForDsp, byteLen));
    return new ImageData(out, w, h);
  } finally {
    core.wasm_dealloc(srcPtr, byteLen);
    core.wasm_dealloc(dstPtr, byteLen);
    core.wasm_dealloc(paramPtr, paramBytes);
  }
}

export async function wasmComputeHistogram(img: ImageData): Promise<HistogramData> {
  const core = await loadWasmCore();
  const byteLen = img.data.byteLength;
  const outBytes = HISTOGRAM_U32_LEN * 4;
  const srcPtr = core.wasm_alloc(byteLen);
  const outPtr = core.wasm_alloc(outBytes);
  try {
    new Uint8Array(core.memory.buffer, srcPtr, byteLen).set(img.data);
    core.compute_histogram(srcPtr, img.width, img.height, outPtr);
    const view = new Uint32Array(core.memory.buffer, outPtr, HISTOGRAM_U32_LEN);
    const copy = new Uint32Array(view);
    return {
      r: copy.subarray(0, 256),
      g: copy.subarray(256, 512),
      b: copy.subarray(512, 768),
      luma: copy.subarray(768, 1024),
      meanLuma: copy[1024] / 100,
      shadowClipPct: copy[1025] / 10000,
      highlightClipPct: copy[1026] / 10000,
      sampledPixels: copy[1027],
    };
  } finally {
    core.wasm_dealloc(srcPtr, byteLen);
    core.wasm_dealloc(outPtr, outBytes);
  }
}

export async function wasmTransformRotateFlip(
  src: ImageData,
  rotateSteps: number,
  flipH: boolean,
  flipV: boolean
): Promise<ImageData> {
  const steps = ((rotateSteps % 4) + 4) % 4;
  if (steps === 0 && !flipH && !flipV) {
    return src;
  }
  const core = await loadWasmCore();
  let curW = src.width;
  let curH = src.height;
  const byteLen = src.data.byteLength;
  const ptrA = core.wasm_alloc(byteLen);
  const ptrB = core.wasm_alloc(byteLen);
  try {
    new Uint8Array(core.memory.buffer, ptrA, byteLen).set(src.data);
    let activePtr = ptrA;
    if (steps !== 0) {
      core.transform_rotate_90(ptrA, curW, curH, steps, ptrB);
      activePtr = ptrB;
      if (steps % 2 === 1) {
        const tmp = curW;
        curW = curH;
        curH = tmp;
      }
    }
    if (flipH) {
      core.transform_flip(activePtr, curW, curH, 1);
    }
    if (flipV) {
      core.transform_flip(activePtr, curW, curH, 0);
    }
    const out = new Uint8ClampedArray(byteLen);
    out.set(new Uint8Array(core.memory.buffer, activePtr, byteLen));
    return new ImageData(out, curW, curH);
  } finally {
    core.wasm_dealloc(ptrA, byteLen);
    core.wasm_dealloc(ptrB, byteLen);
  }
}

export async function wasmResizeBicubic(
  src: ImageData,
  targetW: number,
  targetH: number
): Promise<ImageData> {
  const dw = Math.max(1, Math.round(targetW));
  const dh = Math.max(1, Math.round(targetH));
  if (dw === src.width && dh === src.height) return src;
  const core = await loadWasmCore();
  const sLen = src.data.byteLength;
  const dLen = dw * dh * 4;
  const sPtr = core.wasm_alloc(sLen);
  const dPtr = core.wasm_alloc(dLen);
  try {
    new Uint8Array(core.memory.buffer, sPtr, sLen).set(src.data);
    core.transform_resize_bicubic(sPtr, src.width, src.height, dPtr, dw, dh);
    const out = new Uint8ClampedArray(dLen);
    out.set(new Uint8Array(core.memory.buffer, dPtr, dLen));
    return new ImageData(out, dw, dh);
  } finally {
    core.wasm_dealloc(sPtr, sLen);
    core.wasm_dealloc(dPtr, dLen);
  }
}

export async function wasmDecodeExtendedImage(
  rawBytes: Uint8Array,
  ext: string
): Promise<ImageData | null> {
  const core = await loadWasmCore();
  const extBytes = textEncoder.encode(ext.toLowerCase());
  const dataPtr = core.wasm_alloc(rawBytes.byteLength);
  const extPtr = extBytes.byteLength > 0 ? core.wasm_alloc(extBytes.byteLength) : 0;
  try {
    new Uint8Array(core.memory.buffer, dataPtr, rawBytes.byteLength).set(rawBytes);
    if (extPtr) {
      new Uint8Array(core.memory.buffer, extPtr, extBytes.byteLength).set(extBytes);
    }
    const ok = core.decode_extended_image(dataPtr, rawBytes.byteLength, extPtr, extBytes.byteLength);
    if (!ok) return null;
    const w = core.decoded_image_width();
    const h = core.decoded_image_height();
    const outPtr = core.decoded_image_ptr();
    if (!w || !h || !outPtr) return null;
    const len = w * h * 4;
    const rgba = new Uint8ClampedArray(len);
    rgba.set(new Uint8Array(core.memory.buffer, outPtr, len));
    return new ImageData(rgba, w, h);
  } finally {
    core.decoded_image_free();
    core.wasm_dealloc(dataPtr, rawBytes.byteLength);
    if (extPtr) core.wasm_dealloc(extPtr, extBytes.byteLength);
  }
}

export async function wasmDecodeGif(
  rawBytes: Uint8Array,
  maxFrames = 300
): Promise<DecodedGifAnimation | null> {
  const core = await loadWasmCore();
  const dataPtr = core.wasm_alloc(rawBytes.byteLength);
  try {
    new Uint8Array(core.memory.buffer, dataPtr, rawBytes.byteLength).set(rawBytes);
    const count = core.gif_decode(dataPtr, rawBytes.byteLength, maxFrames);
    if (count === 0) return null;
    const width = core.gif_width();
    const height = core.gif_height();
    if (!width || !height) return null;
    const frameBytes = width * height * 4;
    const frames: DecodedGifAnimation["frames"] = [];
    for (let i = 0; i < count; i++) {
      const ptr = core.gif_frame_ptr(i);
      const delayMs = core.gif_frame_delay_ms(i);
      if (!ptr) continue;
      const rgba = new Uint8ClampedArray(frameBytes);
      rgba.set(new Uint8Array(core.memory.buffer, ptr, frameBytes));
      frames.push({ delayMs, rgba });
    }
    return frames.length > 0 ? { width, height, frames } : null;
  } finally {
    core.gif_free();
    core.wasm_dealloc(dataPtr, rawBytes.byteLength);
  }
}

export async function wasmParseExif(rawBytes: Uint8Array): Promise<ExifMetadata> {
  if (rawBytes.byteLength < 8) return {};
  const core = await loadWasmCore();
  // Limit header scan buffer to 512 KB for instant metadata parsing
  const slice = rawBytes.byteLength > 512 * 1024 ? rawBytes.subarray(0, 512 * 1024) : rawBytes;
  const ptr = core.wasm_alloc(slice.byteLength);
  try {
    new Uint8Array(core.memory.buffer, ptr, slice.byteLength).set(slice);
    const len = core.parse_exif_metadata(ptr, slice.byteLength);
    if (!len) return {};
    const outPtr = core.exif_metadata_ptr();
    if (!outPtr) return {};
    const jsonBytes = new Uint8Array(core.memory.buffer, outPtr, len);
    const text = textDecoder.decode(jsonBytes);
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as ExifMetadata;
    }
    return {};
  } catch {
    return {};
  } finally {
    core.wasm_dealloc(ptr, slice.byteLength);
  }
}

export async function wasmEncodeImage(
  img: ImageData,
  format: "bmp" | "qoi" | "tga"
): Promise<Uint8Array> {
  const core = await loadWasmCore();
  const formatId = format === "bmp" ? 1 : format === "qoi" ? 2 : 3;
  const len = img.data.byteLength;
  const ptr = core.wasm_alloc(len);
  try {
    new Uint8Array(core.memory.buffer, ptr, len).set(img.data);
    const outLen = core.encode_image_bytes(ptr, img.width, img.height, formatId);
    if (!outLen) {
      throw new Error(`Rust WASM 编码 ${format.toUpperCase()} 失败`);
    }
    const outPtr = core.encoded_output_ptr();
    const out = new Uint8Array(outLen);
    out.set(new Uint8Array(core.memory.buffer, outPtr, outLen));
    return out;
  } finally {
    core.encoded_output_free();
    core.wasm_dealloc(ptr, len);
  }
}
