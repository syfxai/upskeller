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
    card.innerHTML = `
      <div class="result-compare">
        <div class="result-side">
          <span class="result-side-label">Original</span>
          <img src="${item.dataUrl}" alt="Original" />
        </div>
        <div class="result-side">
          <span class="result-side-label">Upscaled</span>
          <img src="${item.resultSrc}" alt="Upscaled" />
        </div>
      </div>
      <div class="result-info">
        <div>
          <div class="result-name" title="${item.file.name}">${item.file.name}</div>
          <div class="result-dims">${item.originalWidth}×${item.originalHeight} → ${item.upscaledWidth ?? '?'}×${item.upscaledHeight ?? '?'} px</div>
        </div>
        <button class="result-download" data-src="${item.resultSrc}" data-name="${item.file.name.replace(/\.[^.]+$/, '')}_upscaled.png">Save</button>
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

  resultsSection.classList.remove('hidden');
}

function downloadFile(src: string, name: string) {
  const link = document.createElement('a');
  link.download = name;
  link.href = src;
  link.click();
}

// --- Model initialization ---

async function initUpscaler() {
  try {
    upscaler = new Upscaler();

    // Quick sanity test
    const testCanvas = document.createElement('canvas');
    testCanvas.width = 4;
    testCanvas.height = 4;
    const ctx = testCanvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 4, 4);
    const testDataUrl = await (upscaler as any).upscale(testCanvas);
    const testImg = new Image();
    await new Promise<void>((resolve, reject) => {
      testImg.onload = () => resolve();
      testImg.onerror = () => reject(new Error('Failed to load test result'));
      testImg.src = testDataUrl;
    });
    console.log(`Model test: input 4x4, output ${testImg.naturalWidth}x${testImg.naturalHeight}`);
    if (testImg.naturalWidth <= 4 || testImg.naturalHeight <= 4) {
      throw new Error('Model test did not upscale');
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

// --- Upscale using built-in API ---

// Max input dim to keep GPU textures safe
const MAX_INPUT_DIM = 256;

async function upscaleImage(img: HTMLImageElement, scale: 2 | 4 = 2): Promise<string> {
  if (!upscaler) throw new Error('Upscaler not initialized');

  // Draw image to canvas, capping dimensions for GPU safety
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const canvas = document.createElement('canvas');
  if (Math.max(w, h) > MAX_INPUT_DIM) {
    const s = MAX_INPUT_DIM / Math.max(w, h);
    canvas.width = Math.round(w * s);
    canvas.height = Math.round(h * s);
    console.log(`Downscaling: ${w}x${h} → ${canvas.width}x${canvas.height}`);
  } else {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  // Use built-in upscale API (handles tensor conversion correctly)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result: string = await (upscaler as any).upscale(canvas);

  // For 4x, upscale the result again
  if (scale === 4) {
    const img2 = new Image();
    await new Promise<void>((resolve) => {
      img2.onload = () => resolve();
      img2.src = result;
    });
    const canvas2 = document.createElement('canvas');
    canvas2.width = img2.naturalWidth;
    canvas2.height = img2.naturalHeight;
    canvas2.getContext('2d')!.drawImage(img2, 0, 0);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return await (upscaler as any).upscale(canvas2);
  }

  return result;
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
      const resultSrc = await upscaleImage(img, selectedScale);
      console.log(`Upscale result: ${typeof resultSrc}, length: ${resultSrc.length}`);

      item.resultSrc = resultSrc;
      item.status = 'done';

      // Get upscaled dimensions
      await new Promise<void>((resolve) => {
        const tempImg = new Image();
        tempImg.onload = () => {
          item.upscaledWidth = tempImg.naturalWidth;
          item.upscaledHeight = tempImg.naturalHeight;
          console.log(`Upscale verified: ${item.originalWidth}x${item.originalHeight} → ${tempImg.naturalWidth}x${tempImg.naturalHeight}`);
          resolve();
        };
        tempImg.src = resultSrc;
      });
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
    }, i * 300);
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

      const srcItem = queue[dragSrcIndex];
      const targetItem = queue[targetIndex];
      if (srcItem.status !== 'pending' || targetItem.status !== 'pending') return;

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

// --- Scale buttons ---
const scaleButtons = document.getElementById('scaleButtons') as HTMLElement;
scaleButtons.addEventListener('click', (e) => {
  const btn = e.target as HTMLButtonElement;
  if (!btn.classList.contains('scale-btn')) return;
  scaleButtons.querySelectorAll('.scale-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  selectedScale = parseInt(btn.dataset.scale || '2') as 2 | 4;
});

// --- TNG button ---
const tngBtn = document.getElementById('tngBtn') as HTMLButtonElement;
const tngNumber = document.getElementById('tngNumber') as HTMLElement;
const tngCopied = document.getElementById('tngCopied') as HTMLElement;

tngBtn.addEventListener('click', () => {
  const isHidden = tngNumber.classList.contains('hidden');
  if (isHidden) {
    tngNumber.classList.remove('hidden');
    navigator.clipboard.writeText('131853354999').then(() => {
      tngCopied.classList.add('show');
      setTimeout(() => tngCopied.classList.remove('show'), 2000);
    }).catch(() => {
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
