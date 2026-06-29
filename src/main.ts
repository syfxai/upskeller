import './style.css';
import Upscaler from 'upscaler';

// DOM Elements
const dropZone = document.getElementById('dropZone') as HTMLElement;
const fileInput = document.getElementById('fileInput') as HTMLInputElement;
const queueSection = document.getElementById('queueSection') as HTMLElement;
const queueTitle = document.getElementById('queueTitle') as HTMLElement;
const queueList = document.getElementById('queueList') as HTMLElement;
const addMoreBtn = document.getElementById('addMoreBtn') as HTMLButtonElement;
const clearQueueBtn = document.getElementById('clearQueueBtn') as HTMLButtonElement;
const upscaleBtn = document.getElementById('upscaleBtn') as HTMLButtonElement;
const batchProgress = document.getElementById('batchProgress') as HTMLElement;
const progressFill = document.getElementById('progressFill') as HTMLElement;
const progressText = document.getElementById('progressText') as HTMLElement;
const resultsSection = document.getElementById('resultsSection') as HTMLElement;
const resultsGrid = document.getElementById('resultsGrid') as HTMLElement;
const downloadAllBtn = document.getElementById('downloadAllBtn') as HTMLButtonElement;
const resetBtn = document.getElementById('resetBtn') as HTMLButtonElement;
const errorDiv = document.getElementById('error') as HTMLElement;
const modelStatus = document.getElementById('modelStatus') as HTMLElement;
const btnText = upscaleBtn.querySelector('.btn-text') as HTMLElement;
const btnLoader = upscaleBtn.querySelector('.btn-loader') as HTMLElement;
const btnLoaderText = btnLoader.querySelector('.btn-loader-text') as HTMLElement;

// State
interface QueuedImage {
  id: number;
  file: File;
  dataUrl: string;
  status: 'pending' | 'processing' | 'done' | 'error';
  resultSrc?: string;
  originalWidth?: number;
  originalHeight?: number;
  upscaledWidth?: number;
  upscaledHeight?: number;
}

let upscaler: InstanceType<typeof Upscaler> | null = null;
let modelLoaded = false;
let queue: QueuedImage[] = [];
let nextId = 0;
let selectedScale: 2 | 4 = 2;

// --- Error handling ---

function showError(message: string) {
  errorDiv.textContent = message;
  errorDiv.classList.remove('hidden');
  setTimeout(() => errorDiv.classList.add('hidden'), 5000);
}

function hideError() {
  errorDiv.classList.add('hidden');
}

// --- UI helpers ---

function updateQueueTitle() {
  const count = queue.length;
  queueTitle.textContent = `${count} image${count !== 1 ? 's' : ''} selected`;
}

function renderQueue() {
  queueList.innerHTML = '';
  queue.forEach((item, index) => {
    const div = document.createElement('div');
    div.className = 'queue-item';
    div.draggable = item.status === 'pending';
    div.dataset.index = String(index);
    div.innerHTML = `
      <span class="queue-drag-handle" title="Drag to reorder">⠿</span>
      <img class="queue-thumb" src="${item.dataUrl}" alt="" />
      <div class="queue-info">
        <div class="queue-name">${item.file.name}</div>
        <div class="queue-size">${formatSize(item.file.size)}</div>
      </div>
      <span class="queue-status ${item.status}">${statusLabel(item.status)}</span>
      <button class="queue-remove" data-id="${item.id}">×</button>
    `;
    queueList.appendChild(div);
  });
  updateQueueTitle();
  queueSection.classList.remove('hidden');

  // Bind remove buttons
  queueList.querySelectorAll('.queue-remove').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = parseInt((btn as HTMLElement).dataset.id || '0');
      queue = queue.filter((q) => q.id !== id);
      renderQueue();
    });
  });

  // Bind drag-to-reorder
  initDragReorder();
}

function statusLabel(s: QueuedImage['status']): string {
  switch (s) {
    case 'pending': return 'Waiting…';
    case 'processing': return 'Processing…';
    case 'done': return '✓ Done';
    case 'error': return '✕ Failed';
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderResults() {
  const doneItems = queue.filter((q) => q.status === 'done' && q.resultSrc);
  if (doneItems.length === 0) {
    resultsSection.classList.add('hidden');
    return;
  }

  resultsGrid.innerHTML = '';
  doneItems.forEach((item) => {
    const card = document.createElement('div');
    card.className = 'result-card';
    const baseName = item.file.name.replace(/\.[^.]+$/, '');
    card.innerHTML = `
      <div class="result-thumb-wrapper">
        <img src="${item.resultSrc}" alt="${item.file.name}" />
      </div>
      <div class="result-info">
        <div>
          <div class="result-name" title="${item.file.name}">${item.file.name}</div>
          <div class="result-dims">${item.originalWidth}×${item.originalHeight} → ${item.upscaledWidth ?? '?'}×${item.upscaledHeight ?? '?'} px</div>
        </div>
        <button class="result-download" data-src="${item.resultSrc}" data-name="${baseName}_upscaled.png">Save</button>
      </div>
    `;
    resultsGrid.appendChild(card);
  });

  // Bind individual download
  resultsGrid.querySelectorAll('.result-download').forEach((btn) => {
    btn.addEventListener('click', () => {
      const el = btn as HTMLElement;
      downloadFile(el.dataset.src || '', el.dataset.name || 'upscaled.png');
    });
  });

  // Bind comparison slider on thumbnail click
  resultsGrid.querySelectorAll('.result-thumb-wrapper').forEach((wrapper, i) => {
    wrapper.addEventListener('click', () => {
      const item = doneItems[i];
      if (item.dataUrl && item.resultSrc) {
        const origDims = `${item.originalWidth}×${item.originalHeight}`;
        const upDims = `${item.upscaledWidth}×${item.upscaledHeight}`;
        openCompare(item.dataUrl, item.resultSrc, item.file.name, origDims, upDims);
      }
    });
  });

  resultsSection.classList.remove('hidden');
}

function downloadFile(src: string, name: string) {
  const link = document.createElement('a');
  link.download = name;
  link.href = src;
  link.click();
}

// --- Model initialization ---

// Max input dim — keeps GPU textures within WebGL limits.
// Model intermediate tensors are ~5x input. On most GPUs,
// 256×256 input → 512×512 output stays safe (~600 MB GPU).
// 512×512 input → 1024×1024 output can exceed 1.2 GB GPU.
const MAX_INPUT_DIM = 256;

// Downscale large images to fit GPU limits
function prepareInput(img: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement {
  const w = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const h = 'naturalHeight' in img ? img.naturalHeight : img.height;
  if (w <= MAX_INPUT_DIM && h <= MAX_INPUT_DIM) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c;
  }
  const scale = MAX_INPUT_DIM / Math.max(w, h);
  const nw = Math.round(w * scale);
  const nh = Math.round(h * scale);
  console.log(`Downscaling: ${w}x${h} → ${nw}x${nh}`);
  const c = document.createElement('canvas');
  c.width = nw; c.height = nh;
  c.getContext('2d')!.drawImage(img, 0, 0, nw, nh);
  return c;
}

// Single 2× pass using execute() + tensor → canvas
async function upscaleOnce(input: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  if (!upscaler) throw new Error('Upscaler not initialized');
  console.log(`Upscale pass: ${input.width}x${input.height}`);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let tensor: any;
  try {
    tensor = await (upscaler as any).execute(input, { output: 'tensor' });
  } catch (err) {
    console.error('GPU execution failed:', err);
    throw new Error(
      'GPU out of memory — try a smaller image or lower scale. '
      + 'Close other tabs using WebGL and try again.'
    );
  }

  const shape = tensor.shape as number[];
  const dtype = tensor.dtype as string;
  console.log(`Tensor shape: [${shape}], dtype: ${dtype}`);

  // Handle both 3D [H,W,C] and 4D [B,H,W,C] tensor shapes
  let h: number, w: number, ch: number;
  if (shape.length === 4) {
    [, h, w, ch] = shape;
  } else {
    [h, w, ch] = shape;
  }

  // Validate tensor dimensions before processing
  if (w === 0 || h === 0 || ch === 0) {
    tensor.dispose();
    throw new Error(
      `Invalid tensor dimensions: ${w}x${h}x${ch}. `
      + 'The GPU may have run out of memory during upscaling.'
    );
  }

  let raw: Float32Array | Uint8Array;
  try {
    raw = await tensor.data() as Float32Array | Uint8Array;
  } catch (err) {
    tensor.dispose();
    console.error('Failed to read tensor data:', err);
    throw new Error('Failed to read GPU tensor data — try a smaller image.');
  }
  tensor.dispose();

  // Convert float32 [0,1] to uint8 [0,255]
  let data: Uint8Array;
  if (dtype === 'float32' || dtype === 'float16') {
    data = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      data[i] = Math.round(Math.max(0, Math.min(1, raw[i])) * 255);
    }
  } else {
    data = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Build RGBA ImageData
  const rgba = new Uint8ClampedArray(w * h * 4);
  if (ch === 4) {
    rgba.set(data);
  } else if (ch === 3) {
    for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
      rgba[j] = data[i];
      rgba[j + 1] = data[i + 1];
      rgba[j + 2] = data[i + 2];
      rgba[j + 3] = 255;
    }
  }
  ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
  console.log(`Output canvas: ${canvas.width}x${canvas.height}`);
  return canvas;
}

// Upscale: cap input, then 1 pass (2×) or 2 passes (4×)
async function upscaleImage(inputImg: HTMLImageElement | HTMLCanvasElement, scale: 2 | 4 = 2): Promise<string> {
  if (!upscaler) throw new Error('Upscaler not initialized');
  let current = prepareInput(inputImg);
  const passes = scale === 4 ? 2 : 1;
  for (let i = 0; i < passes; i++) {
    console.log(`Pass ${i + 1}/${passes}...`);
    current = await upscaleOnce(current);
    if (i < passes - 1) {
      // Cap intermediate result before next pass to avoid GPU overflow
      current = prepareInput(current);
    }
  }
  return current.toDataURL('image/png');
}

async function initUpscaler() {
  try {
    upscaler = new Upscaler();

    // Check WebGL context health
    const testCanvas = document.createElement('canvas');
    const gl = testCanvas.getContext('webgl') as WebGLRenderingContext | null;
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const gpuRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown';
      const maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      console.log(`GPU: ${gpuRenderer}, max texture: ${maxTexSize}px`);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }

    // Test the model with a tiny canvas to verify it works
    const testCanvas2 = document.createElement('canvas');
    testCanvas2.width = 4;
    testCanvas2.height = 4;
    const ctx = testCanvas2.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 4, 4);
    const testResult = (await upscaleOnce(testCanvas2)).toDataURL('image/png');
    const testImg = new Image();
    await new Promise<void>((resolve, reject) => {
      testImg.onload = () => resolve();
      testImg.onerror = () => reject(new Error('Failed to load test result'));
      testImg.src = testResult;
    });
    console.log(`Model test: input 4x4, output ${testImg.naturalWidth}x${testImg.naturalHeight}`);
    if (testImg.naturalWidth <= 4 || testImg.naturalHeight <= 4) {
      throw new Error('Model test did not upscale — output dimensions same as input');
    }
    modelLoaded = true;
    modelStatus.classList.add('ready');
    modelStatus.innerHTML = '✓ AI model ready';
  } catch (err) {
    console.error('Failed to initialize upscaler:', err);
    modelStatus.classList.add('ready');
    modelStatus.style.color = 'var(--error)';
    modelStatus.innerHTML = '✕ Failed to load model';
    showError('Failed to load AI model. Please refresh and try again.');
  }
}

// --- File handling ---

const MAX_FILES = 20;

function addFiles(files: FileList | File[]) {
  hideError();
  const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
  const remaining = MAX_FILES - queue.length;

  if (remaining <= 0) {
    showError(`Maximum ${MAX_FILES} files allowed`);
    return;
  }

  const filesToAdd = Array.from(files).slice(0, remaining);
  if (filesToAdd.length < files.length) {
    showError(`Max ${MAX_FILES} files — adding ${filesToAdd.length} of ${files.length}`);
  }

  filesToAdd.forEach((file) => {
    if (!validTypes.includes(file.type)) {
      showError(`Skipping "${file.name}" — unsupported format`);
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      showError(`Skipping "${file.name}" — exceeds 4 MB`);
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target?.result as string;
      queue.push({
        id: nextId++,
        file,
        dataUrl,
        status: 'pending',
      });
      renderQueue();
    };
    reader.readAsDataURL(file);
  });
}

// --- Batch upscale ---

async function upscaleAll() {
  if (!modelLoaded || !upscaler || queue.length === 0) return;

  const pendingItems = queue.filter((q) => q.status === 'pending');
  if (pendingItems.length === 0) return;

  const total = pendingItems.length;
  let done = 0;

  // Show progress
  batchProgress.classList.remove('hidden');
  progressFill.style.width = '0%';
  progressText.textContent = `0 / ${total}`;

  // Disable buttons
  btnText.classList.add('hidden');
  btnLoader.classList.remove('hidden');
  btnLoaderText.textContent = 'Processing…';
  upscaleBtn.disabled = true;

  for (const item of pendingItems) {
    item.status = 'processing';
    renderQueue();

    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = item.dataUrl;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to load image'));
      });

      item.originalWidth = img.naturalWidth;
      item.originalHeight = img.naturalHeight;

      console.log(`Upscaling "${item.file.name}" (${img.naturalWidth}x${img.naturalHeight}) at ${selectedScale}x`);
      const upscaledSrc = await upscaleImage(img, selectedScale);
      console.log(`Upscale result: ${typeof upscaledSrc}, length: ${String(upscaledSrc).length}`);
      const finalSrc = upscaledSrc;

      item.resultSrc = finalSrc;
      item.status = 'done';

      // Get upscaled dimensions from a temp image
      await new Promise<void>((resolve) => {
        const tempImg = new Image();
        tempImg.onload = () => {
          item.upscaledWidth = tempImg.naturalWidth;
          item.upscaledHeight = tempImg.naturalHeight;
          console.log(`Upscale verified: ${item.originalWidth}x${item.originalHeight} → ${tempImg.naturalWidth}x${tempImg.naturalHeight}`);
          resolve();
        };
        tempImg.src = finalSrc;
      });
      // If image was downscaled for GPU, adjust original to reflect what was actually processed
      if (item.upscaledWidth && item.originalWidth! > MAX_INPUT_DIM) {
        const inputScale = MAX_INPUT_DIM / Math.max(item.originalWidth!, item.originalHeight!);
        item.originalWidth = Math.round(item.originalWidth! * inputScale);
        item.originalHeight = Math.round(item.originalHeight! * inputScale);
      }
    } catch (err) {
      console.error(`Failed to upscale "${item.file.name}":`, err);
      item.status = 'error';
    }

    done++;
    const pct = Math.round((done / total) * 100);
    progressFill.style.width = `${pct}%`;
    progressText.textContent = `${done} / ${total}`;
    renderQueue();
  }

  // Done
  btnText.classList.remove('hidden');
  btnLoader.classList.add('hidden');
  upscaleBtn.disabled = false;
  renderResults();
  batchProgress.classList.add('hidden');
}

// --- Reset ---

function resetAll() {
  queue = [];
  queueSection.classList.add('hidden');
  batchProgress.classList.add('hidden');
  resultsSection.classList.add('hidden');
  resultsGrid.innerHTML = '';
  errorDiv.classList.add('hidden');
  fileInput.value = '';
  dropZone.classList.remove('hidden');
  progressFill.style.width = '0%';
}

// --- Event listeners ---

// Drag and drop
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('drag-over');
});
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const de = e as DragEvent;
  if (de.dataTransfer?.files.length) {
    addFiles(de.dataTransfer.files);
  }
});

// Click to upload
dropZone.addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});
fileInput.addEventListener('change', (e) => {
  const files = (e.target as HTMLInputElement).files;
  if (files?.length) addFiles(files);
});

// Add more
addMoreBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.value = '';
  fileInput.click();
});

// Clear queue
clearQueueBtn.addEventListener('click', () => {
  queue = [];
  renderQueue();
  queueSection.classList.add('hidden');
});

// Upscale all
upscaleBtn.addEventListener('click', upscaleAll);

// Download all
downloadAllBtn.addEventListener('click', () => {
  const doneItems = queue.filter((q) => q.status === 'done' && q.resultSrc);
  doneItems.forEach((item, i) => {
    const baseName = item.file.name.replace(/\.[^.]+$/, '');
    setTimeout(() => {
      downloadFile(item.resultSrc || '', `${baseName}_upscaled.png`);
    }, i * 300); // Stagger downloads
  });
});

// Reset
resetBtn.addEventListener('click', resetAll);

// --- Drag-to-reorder ---
let dragSrcIndex: number | null = null;

function initDragReorder() {
  const items = queueList.querySelectorAll('.queue-item');
  items.forEach((el) => {
    el.addEventListener('dragstart', (e) => {
      dragSrcIndex = parseInt((el as HTMLElement).dataset.index || '0');
      el.classList.add('dragging');
      (e as DragEvent).dataTransfer!.effectAllowed = 'move';
    });

    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      dragSrcIndex = null;
      // Remove all drag-over indicators
      queueList.querySelectorAll('.queue-item').forEach((item) => {
        item.classList.remove('drag-over-top', 'drag-over-bottom');
      });
    });

    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      const de = e as DragEvent;
      de.dataTransfer!.dropEffect = 'move';
      const targetIdx = parseInt((el as HTMLElement).dataset.index || '0');
      const canDrop = dragSrcIndex !== null && queue[targetIdx]?.status === 'pending' && queue[dragSrcIndex]?.status === 'pending';
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      el.classList.toggle('drag-over-top', canDrop && de.clientY < midY);
      el.classList.toggle('drag-over-bottom', canDrop && de.clientY >= midY);
    });

    el.addEventListener('dragleave', () => {
      el.classList.remove('drag-over-top', 'drag-over-bottom');
    });

    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const de = e as DragEvent;
      el.classList.remove('drag-over-top', 'drag-over-bottom');
      if (dragSrcIndex === null) return;

      const targetIndex = parseInt((el as HTMLElement).dataset.index || '0');
      if (dragSrcIndex === targetIndex) return;

      // Only reorder pending items
      const srcItem = queue[dragSrcIndex];
      const targetItem = queue[targetIndex];
      if (srcItem.status !== 'pending' || targetItem.status !== 'pending') return;

      // Reorder queue
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const insertBefore = de.clientY < midY;

      const movedItem = queue.splice(dragSrcIndex, 1)[0];
      let newIndex = targetIndex;
      if (dragSrcIndex < targetIndex) newIndex--;
      if (!insertBefore) newIndex++;
      queue.splice(newIndex, 0, movedItem);

      renderQueue();
    });
  });
}

// --- Comparison slider ---
const compareOverlay = document.getElementById('compareOverlay') as HTMLElement;
const compareClose = document.getElementById('compareClose') as HTMLButtonElement;
const compareContainer = document.getElementById('compareContainer') as HTMLElement;
const compareBefore = document.getElementById('compareBefore') as HTMLImageElement;
const compareAfter = document.getElementById('compareAfter') as HTMLImageElement;

const compareHandle = document.getElementById('compareHandle') as HTMLElement;
const compareTitle = document.getElementById('compareTitle') as HTMLElement;

function openCompare(originalSrc: string, upscaledSrc: string, name: string, origDims?: string, upDims?: string) {
  compareBefore.src = originalSrc;
  compareAfter.src = upscaledSrc;
  compareTitle.textContent = name + (origDims && upDims ? ` — ${origDims} → ${upDims}` : '');
  compareHandle.style.left = '50%';
  compareBefore.style.clipPath = 'inset(0 50% 0 0)';
  // Reset zoom
  const zoomSlider = document.getElementById('compareZoom') as HTMLInputElement;
  const zoomVal = document.getElementById('compareZoomValue') as HTMLElement;
  zoomSlider.value = '100';
  zoomVal.textContent = '100%';
  compareContainer.style.transform = '';
  compareContainer.style.transformOrigin = 'center center';
  // Reset zoom hint
  const hint = document.getElementById('compareZoomHint');
  if (hint) hint.style.opacity = '1';
  compareOverlay.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeCompare() {
  compareOverlay.classList.add('hidden');
  document.body.style.overflow = '';
  // Reset pan and zoom
  compareContainer.style.transform = '';
  const zoomSlider = document.getElementById('compareZoom') as HTMLInputElement;
  const zoomVal = document.getElementById('compareZoomValue') as HTMLElement;
  zoomSlider.value = '100';
  zoomVal.textContent = '100%';
  panX = 0;
  panY = 0;
}
// Pan state
let panX = 0;
let panY = 0;
let panStartX = 0;
let panStartY = 0;
let isPanning = false;

function isZoomedIn(): boolean {
  const zoom = parseInt(compareZoom.value);
  return zoom > 100;
}

function updatePanTransform() {
  compareContainer.style.transformOrigin = 'center center';
  const zoom = parseInt(compareZoom.value);
  const scale = zoom / 100;
  compareContainer.style.transform = `scale(${scale}) translate(${panX}px, ${panY}px)`;
}

function initCompareDrag() {
  let isDragging = false;

  function updatePosition(clientX: number) {
    const rect = compareContainer.getBoundingClientRect();
    let x = ((clientX - rect.left) / rect.width) * 100;
    x = Math.max(2, Math.min(98, x));
    compareBefore.style.clipPath = `inset(0 ${100 - x}% 0 0)`;
    compareHandle.style.left = `${x}%`;
  }

  compareContainer.addEventListener('mousedown', (e) => {
    if (isZoomedIn()) {
      // Pan mode when zoomed
      isPanning = true;
      panStartX = e.clientX - panX;
      panStartY = e.clientY - panY;
      compareContainer.style.cursor = 'grabbing';
      e.preventDefault();
    } else {
      isDragging = true;
      updatePosition(e.clientX);
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (isPanning) {
      panX = e.clientX - panStartX;
      panY = e.clientY - panStartY;
      updatePanTransform();
    } else if (isDragging) {
      e.preventDefault();
      updatePosition(e.clientX);
    }
  });

  window.addEventListener('mouseup', () => {
    isDragging = false;
    isPanning = false;
    compareContainer.style.cursor = isZoomedIn() ? 'grab' : 'col-resize';
  });

  // Touch support
  compareContainer.addEventListener('touchstart', (e) => {
    if (isZoomedIn()) {
      isPanning = true;
      panStartX = e.touches[0].clientX - panX;
      panStartY = e.touches[0].clientY - panY;
    } else {
      isDragging = true;
      updatePosition(e.touches[0].clientX);
    }
  }, { passive: true });

  window.addEventListener('touchmove', (e) => {
    if (isPanning) {
      panX = e.touches[0].clientX - panStartX;
      panY = e.touches[0].clientY - panStartY;
      updatePanTransform();
    } else if (isDragging) {
      updatePosition(e.touches[0].clientX);
    }
  }, { passive: true });

  window.addEventListener('touchend', () => {
    isDragging = false;
    isPanning = false;
  });
}

compareClose.addEventListener('click', closeCompare);
compareOverlay.addEventListener('click', (e) => {
  if (e.target === compareOverlay) closeCompare();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeCompare();
});

initCompareDrag();

// --- Scale buttons ---
const scaleButtons = document.getElementById('scaleButtons') as HTMLElement;
scaleButtons.addEventListener('click', (e) => {
  const btn = e.target as HTMLButtonElement;
  if (!btn.classList.contains('scale-btn')) return;
  scaleButtons.querySelectorAll('.scale-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  selectedScale = parseInt(btn.dataset.scale || '2') as 2 | 4;
});

// --- Compare zoom ---
const compareZoom = document.getElementById('compareZoom') as HTMLInputElement;
const compareZoomValue = document.getElementById('compareZoomValue') as HTMLElement;

compareZoom.addEventListener('input', (e) => {
  e.stopPropagation();
  const zoom = parseInt(compareZoom.value);
  compareZoomValue.textContent = `${zoom}%`;
  // Hide zoom hint after first interaction
  const hint = document.getElementById('compareZoomHint');
  if (hint) hint.style.opacity = '0';
  // Reset pan when zoom changes
  panX = 0;
  panY = 0;
  updatePanTransform();
  // Update cursor
  compareContainer.style.cursor = zoom > 100 ? 'grab' : 'col-resize';
});
compareZoom.addEventListener('mousedown', (e) => e.stopPropagation());
compareZoom.addEventListener('touchstart', (e) => e.stopPropagation());

// --- TNG button ---
const tngBtn = document.getElementById('tngBtn') as HTMLButtonElement;
const tngNumber = document.getElementById('tngNumber') as HTMLElement;
const tngCopied = document.getElementById('tngCopied') as HTMLElement;

tngBtn.addEventListener('click', () => {
  const isHidden = tngNumber.classList.contains('hidden');
  if (isHidden) {
    tngNumber.classList.remove('hidden');
    // Auto copy to clipboard
    navigator.clipboard.writeText('131853354999').then(() => {
      tngCopied.classList.add('show');
      setTimeout(() => tngCopied.classList.remove('show'), 2000);
    }).catch(() => {
      // Fallback for older browsers
      const range = document.createRange();
      range.selectNodeContents(tngNumber.querySelector('.tng-number-text')!);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
  } else {
    tngNumber.classList.add('hidden');
  }
});

// --- Bootstrap ---
initUpscaler();
