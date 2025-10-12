import { DEBUG_VIEWS } from "./pipeline.js";

const STORAGE_KEY = "scanner-doc-settings-v1";

const DEFAULT_STATE = {
  preprocess: {
    blurType: "gaussian",
    kernelSize: 5,
    denoise: 75,
    brightness: 0,
    contrast: 1,
    gamma: 1,
    morphology: "none",
    morphKernel: 3,
    morphIterations: 1,
    gray: "cv"
  },
  threshold: {
    mode: "adaptiveGaussian",
    adaptiveBlock: 15,
    adaptiveC: 4,
    manualThreshold: 140,
    invert: true
  },
  edges: {
    cannyLow: 40,
    cannyHigh: 120,
    aperture: 3,
    dilateKernel: 3,
    dilateIterations: 1
  },
  contours: {
    retrieval: "list",
    epsilon: 2,
    minArea: 0.12,
    maxArea: 0.95,
    requireConvex: true,
    onlyQuads: true,
    aspectTolerance: 0.35,
    rectangularity: 0.75,
    perspectiveWeight: 0.45,
    choose: "score"
  },
  quad: {
    sort: "clockwise",
    width: 1480,
    height: 2100,
    border: "replicate",
    autoScaleA4: true
  },
  post: {
    paperEnhance: true,
    sharpen: 0.4,
    contrastStretch: 1,
    unsharpRadius: 2,
    unsharpAmount: 1,
    unsharpThreshold: 4,
    useClahe: false,
    clahe: {
      clipLimit: 2.0,
      tileSize: 8
    }
  },
  overlays: {
    debug: false,
    showEdges: false,
    showContours: false,
    showCandidates: false,
    showBestQuad: false,
    showDiagnostics: false
  }
};

const CONTROL_DEFS = [
  {
    id: "preprocess",
    title: "Preprocessing",
    items: [
      {
        id: "blurType",
        label: "Blur type",
        type: "select",
        options: [
          { value: "none", label: "None" },
          { value: "gaussian", label: "Gaussian" },
          { value: "median", label: "Median" },
          { value: "bilateral", label: "Bilateral" }
        ]
      },
      {
        id: "kernelSize",
        label: "Kernel size",
        type: "range",
        min: 1,
        max: 11,
        step: 2
      },
      {
        id: "denoise",
        label: "Denoise strength",
        type: "range",
        min: 0,
        max: 150,
        step: 1
      },
      {
        id: "brightness",
        label: "Brightness",
        type: "range",
        min: -100,
        max: 100,
        step: 1
      },
      {
        id: "contrast",
        label: "Contrast",
        type: "range",
        min: 0.5,
        max: 2,
        step: 0.05
      },
      {
        id: "gamma",
        label: "Gamma",
        type: "range",
        min: 0.5,
        max: 3,
        step: 0.05
      },
      {
        id: "morphology",
        label: "Morphology",
        type: "select",
        options: [
          { value: "none", label: "None" },
          { value: "open", label: "Open" },
          { value: "close", label: "Close" }
        ]
      },
      {
        id: "morphKernel",
        label: "Morph kernel",
        type: "range",
        min: 1,
        max: 15,
        step: 2
      },
      {
        id: "morphIterations",
        label: "Morph iterations",
        type: "range",
        min: 0,
        max: 3,
        step: 1
      },
      {
        id: "gray",
        label: "Grayscale method",
        type: "select",
        options: [
          { value: "cv", label: "cv.COLOR_RGBA2GRAY" },
          { value: "average", label: "Average" }
        ]
      }
    ]
  },
  {
    id: "threshold",
    title: "Thresholding",
    items: [
      {
        id: "mode",
        label: "Mode",
        type: "select",
        options: [
          { value: "otsu", label: "Otsu" },
          { value: "adaptiveMean", label: "AdaptiveMean" },
          { value: "adaptiveGaussian", label: "AdaptiveGaussian" },
          { value: "manual", label: "Manual" }
        ]
      },
      {
        id: "adaptiveBlock",
        label: "Adaptive block size",
        type: "range",
        min: 3,
        max: 31,
        step: 2
      },
      {
        id: "adaptiveC",
        label: "Offset (C)",
        type: "range",
        min: -20,
        max: 20,
        step: 1
      },
      {
        id: "manualThreshold",
        label: "Manual threshold",
        type: "range",
        min: 0,
        max: 255,
        step: 1
      },
      {
        id: "invert",
        label: "Invert binary",
        type: "toggle"
      }
    ]
  },
  {
    id: "edges",
    title: "Edge Detection",
    items: [
      {
        id: "cannyLow",
        label: "Canny low",
        type: "range",
        min: 0,
        max: 150,
        step: 1
      },
      {
        id: "cannyHigh",
        label: "Canny high",
        type: "range",
        min: 50,
        max: 300,
        step: 1
      },
      {
        id: "aperture",
        label: "Aperture",
        type: "select",
        options: [
          { value: 3, label: "3" },
          { value: 5, label: "5" },
          { value: 7, label: "7" }
        ]
      },
      {
        id: "dilateKernel",
        label: "Edge dilation kernel",
        type: "range",
        min: 1,
        max: 7,
        step: 2
      },
      {
        id: "dilateIterations",
        label: "Edge dilation iterations",
        type: "range",
        min: 0,
        max: 3,
        step: 1
      }
    ]
  },
  {
    id: "contours",
    title: "Contours",
    items: [
      {
        id: "retrieval",
        label: "Retrieval",
        type: "select",
        options: [
          { value: "list", label: "RETR_LIST" },
          { value: "external", label: "RETR_EXTERNAL" }
        ]
      },
      {
        id: "epsilon",
        label: "Approx epsilon %",
        type: "range",
        min: 0.5,
        max: 10,
        step: 0.1
      },
      {
        id: "minArea",
        label: "Min contour area %",
        type: "range",
        min: 0.1,
        max: 20,
        step: 0.1,
        formatter: (value) => `${value.toFixed(1)}%`
      },
      {
        id: "requireConvex",
        label: "Quad convexity check",
        type: "toggle"
      },
      {
        id: "onlyQuads",
        label: "Require 4-point polygons",
        type: "toggle"
      },
      {
        id: "aspectTolerance",
        label: "Aspect ratio tolerance",
        type: "range",
        min: 0,
        max: 1,
        step: 0.05
      },
      {
        id: "rectangularity",
        label: "Rectangularity min",
        type: "range",
        min: 0,
        max: 1,
        step: 0.05
      },
      {
        id: "perspectiveWeight",
        label: "Perspective score weight",
        type: "range",
        min: 0,
        max: 1,
        step: 0.05
      },
      {
        id: "choose",
        label: "Choose candidate",
        type: "select",
        options: [
          { value: "largest", label: "Largest area" },
          { value: "score", label: "Best score" }
        ]
      }
    ]
  },
  {
    id: "quad",
    title: "Quad & Warp",
    items: [
      {
        id: "sort",
        label: "Sort corners",
        type: "select",
        options: [
          { value: "clockwise", label: "Clockwise" },
          { value: "opencv", label: "OpenCV default" }
        ]
      },
      {
        id: "width",
        label: "Warp width",
        type: "range",
        min: 640,
        max: 2000,
        step: 10
      },
      {
        id: "height",
        label: "Warp height",
        type: "range",
        min: 640,
        max: 2000,
        step: 10
      },
      {
        id: "border",
        label: "Border mode",
        type: "select",
        options: [
          { value: "constant", label: "Constant" },
          { value: "replicate", label: "Replicate" }
        ]
      },
      {
        id: "autoScaleA4",
        label: "Auto scale to A4",
        type: "toggle"
      }
    ]
  },
  {
    id: "post",
    title: "Post-Enhance",
    items: [
      {
        id: "paperEnhance",
        label: "Paper enhance",
        type: "toggle"
      },
      {
        id: "sharpen",
        label: "Sharpen amount",
        type: "range",
        min: 0,
        max: 2,
        step: 0.05
      },
      {
        id: "contrastStretch",
        label: "Contrast stretch %",
        type: "range",
        min: 0,
        max: 5,
        step: 0.1
      },
      {
        id: "unsharpRadius",
        label: "Unsharp radius",
        type: "range",
        min: 0,
        max: 5,
        step: 0.5
      },
      {
        id: "unsharpAmount",
        label: "Unsharp amount",
        type: "range",
        min: 0,
        max: 3,
        step: 0.1
      },
      {
        id: "unsharpThreshold",
        label: "Unsharp threshold",
        type: "range",
        min: 0,
        max: 20,
        step: 1
      },
      {
        id: "useClahe",
        label: "CLAHE",
        type: "toggle"
      },
      {
        id: "clahe.clipLimit",
        label: "CLAHE clip limit",
        type: "range",
        min: 1,
        max: 6,
        step: 0.1
      },
      {
        id: "clahe.tileSize",
        label: "CLAHE tile grid",
        type: "range",
        min: 4,
        max: 16,
        step: 1
      }
    ]
  },
  {
    id: "overlays",
    title: "Overlays & Debug",
    items: [
      {
        id: "debug",
        label: "Debug overlays",
        type: "toggle"
      },
      {
        id: "showEdges",
        label: "Show edges overlay",
        type: "toggle"
      },
      {
        id: "showContours",
        label: "Show contours",
        type: "toggle"
      },
      {
        id: "showCandidates",
        label: "Show candidate quads",
        type: "toggle"
      },
      {
        id: "showBestQuad",
        label: "Highlight best quad",
        type: "toggle"
      },
      {
        id: "showDiagnostics",
        label: "Show rejection diagnostics",
        type: "toggle"
      }
    ]
  }
];

function deepClone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function mergeState(target, source) {
  Object.keys(source).forEach((key) => {
    const value = source[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (!target[key] || typeof target[key] !== "object") {
        target[key] = deepClone(value);
      } else {
        mergeState(target[key], value);
      }
    } else {
      target[key] = value;
    }
  });
}

function getNested(state, path) {
  const keys = path.split(".");
  let target = state;
  for (let i = 0; i < keys.length - 1; i += 1) {
    target = target[keys[i]];
  }
  return { target, key: keys[keys.length - 1] };
}

function formatValue(def, raw) {
  if (def.formatter) return def.formatter(raw);
  if (def.type === "range") return typeof raw === "number" ? raw.toFixed(2).replace(/\.00$/, "") : raw;
  return raw;
}

function createRangeInput(def, id) {
  const wrapper = document.createElement("div");
  wrapper.className = "control-item";
  const label = document.createElement("label");
  label.textContent = `${def.label}`;
  const valueSpan = document.createElement("span");
  valueSpan.className = "control-value";
  label.appendChild(valueSpan);
  const range = document.createElement("input");
  range.type = "range";
  range.min = def.min;
  range.max = def.max;
  range.step = def.step ?? 1;
  range.dataset.key = id;
  wrapper.append(label);
  wrapper.append(range);
  return { element: wrapper, input: range, valueSpan };
}

function createSelect(def, id) {
  const wrapper = document.createElement("div");
  wrapper.className = "control-item";
  const label = document.createElement("label");
  label.textContent = def.label;
  const select = document.createElement("select");
  def.options.forEach((opt) => {
    const option = document.createElement("option");
    option.value = String(opt.value);
    option.textContent = opt.label;
    select.appendChild(option);
  });
  select.dataset.key = id;
  wrapper.append(label, select);
  return { element: wrapper, input: select };
}

function createToggle(def, id) {
  const wrapper = document.createElement("div");
  wrapper.className = "control-item";
  const label = document.createElement("label");
  label.className = "toggle";
  const span = document.createElement("span");
  span.textContent = def.label;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.dataset.key = id;
  label.append(input, span);
  wrapper.appendChild(label);
  return { element: wrapper, input };
}

function applyValueDisplay(rangeDef, valueSpan, value) {
  if (!valueSpan) return;
  valueSpan.textContent = formatValue(rangeDef, value);
}

function applyToState(state, path, raw) {
  const { target, key } = getNested(state, path);
  target[key] = raw;
}

function parseValue(def, input) {
  if (def.type === "toggle") {
    return input.checked;
  }
  if (def.type === "select") {
    const value = input.value;
    if (def.options.some((opt) => typeof opt.value === "number")) {
      const numeric = Number(value);
      return Number.isNaN(numeric) ? value : numeric;
    }
    return value;
  }
  const numeric = Number(input.value);
  return Number.isNaN(numeric) ? def.min : numeric;
}

function hydrateInput(def, input, value, valueSpan) {
  if (def.type === "toggle") {
    input.checked = Boolean(value);
  } else if (def.type === "select") {
    input.value = String(value);
  } else {
    input.value = String(value);
    applyValueDisplay(def, valueSpan, value);
  }
}

function loadPersistedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed;
  } catch (err) {
    console.warn("Failed to parse saved settings", err);
    return null;
  }
}

function persistState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Unable to persist settings", err);
  }
}

function createPresetButton(preset, onSelect) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = preset.name;
  button.addEventListener("click", () => onSelect(preset));
  return button;
}

function downloadJSON(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 0);
}

function mapUiStateToSettings(uiState) {
  const state = deepClone(uiState);
  state.contours.minArea = (state.contours.minArea ?? 0.1) / 100;
  return state;
}

function mapSettingsToUiState(settings) {
  const state = deepClone(settings);
  state.contours.minArea = (state.contours.minArea ?? 0.1) * 100;
  return state;
}

export function initControls({
  container,
  presetRow,
  onChange,
  onPresetSelected,
  onExportSettings,
  onSavePreset,
  loadInput,
  onReset,
  presetDefinitions
}) {
  const persisted = loadPersistedState();
  const uiState = mapSettingsToUiState(DEFAULT_STATE);
  if (persisted) {
    mergeState(uiState, mapSettingsToUiState(persisted));
  }
  const controlRefs = new Map();

  CONTROL_DEFS.forEach((group) => {
    const groupEl = document.createElement("section");
    groupEl.className = "control-group";
    const heading = document.createElement("h3");
    heading.textContent = group.title;
    groupEl.appendChild(heading);

    group.items.forEach((item) => {
      const id = `${group.id}.${item.id}`;
      let control;
      if (item.type === "range") {
        control = createRangeInput(item, id);
      } else if (item.type === "select") {
        control = createSelect(item, id);
      } else {
        control = createToggle(item, id);
      }
      groupEl.appendChild(control.element);
      controlRefs.set(id, { def: item, input: control.input, valueSpan: control.valueSpan });
    });

    container.appendChild(groupEl);
  });

  function emit() {
    const settings = mapUiStateToSettings(uiState);
    persistState(settings);
    if (typeof onChange === "function") onChange(settings);
  }

  function syncControls() {
    controlRefs.forEach(({ def, input, valueSpan }, key) => {
      const { target, key: leaf } = getNested(uiState, key);
      const value = target[leaf];
      hydrateInput(def, input, value, valueSpan);
    });
  }

  controlRefs.forEach(({ def, input, valueSpan }, key) => {
    input.addEventListener("input", (event) => {
      const value = parseValue(def, event.target);
      applyValueDisplay(def, valueSpan, value);
      applyToState(uiState, key, value);
      if (key === "overlays.debug") {
        const toggles = ["showEdges", "showContours", "showCandidates", "showBestQuad", "showDiagnostics"];
        toggles.forEach((prop) => {
          applyToState(uiState, `overlays.${prop}`, value);
          const ref = controlRefs.get(`overlays.${prop}`);
          if (ref) {
            ref.input.checked = Boolean(value);
          }
        });
      } else if (key.startsWith("overlays.") && key !== "overlays.debug") {
        const toggles = ["showEdges", "showContours", "showCandidates", "showBestQuad", "showDiagnostics"];
        const allEnabled = toggles.every((prop) => uiState.overlays[prop]);
        uiState.overlays.debug = allEnabled;
        const debugRef = controlRefs.get("overlays.debug");
        if (debugRef) {
          debugRef.input.checked = allEnabled;
        }
      }
      emit();
    });
    if (def.type !== "range") {
      input.addEventListener("change", (event) => {
        const value = parseValue(def, event.target);
        applyValueDisplay(def, valueSpan, value);
        applyToState(uiState, key, value);
        emit();
      });
    }
  });

  syncControls();
  emit();

  const presetButtons = [];
  if (Array.isArray(presetDefinitions)) {
    presetDefinitions.forEach((preset) => {
      const button = createPresetButton(preset, (p) => {
        const mapped = mapSettingsToUiState(p.settings);
        mergeState(uiState, mapped);
        syncControls();
        emit();
        presetButtons.forEach((btn) => btn.classList.remove("active"));
        button.classList.add("active");
        if (typeof onPresetSelected === "function") onPresetSelected(p);
      });
      presetRow.appendChild(button);
      presetButtons.push(button);
    });
    if (presetButtons.length) presetButtons[0].classList.add("active");
  }

  if (loadInput) {
    loadInput.addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          const mapped = mapSettingsToUiState(parsed.settings ?? parsed);
          mergeState(uiState, mapped);
          syncControls();
          emit();
        } catch (err) {
          console.error("Failed to load preset", err);
        }
        loadInput.value = "";
      };
      reader.readAsText(file);
    });
  }

  return {
    getState: () => mapUiStateToSettings(uiState),
    reset: () => {
      const mapped = mapSettingsToUiState(DEFAULT_STATE);
      mergeState(uiState, mapped);
      syncControls();
      emit();
      if (typeof onReset === "function") onReset();
    },
    exportSettings: () => {
      const settings = mapUiStateToSettings(uiState);
      downloadJSON(`scanner-settings-${Date.now()}.json`, settings);
      if (typeof onExportSettings === "function") onExportSettings(settings);
    },
    savePreset: (name) => {
      const settings = mapUiStateToSettings(uiState);
      const preset = { name, settings };
      downloadJSON(`scanner-preset-${name || "custom"}.json`, preset);
      if (typeof onSavePreset === "function") onSavePreset(preset);
    },
    setClaheAvailable: (available) => {
      const claheControls = ["post.useClahe", "post.clahe.clipLimit", "post.clahe.tileSize"];
      claheControls.forEach((key) => {
        const ref = controlRefs.get(key);
        if (!ref) return;
        ref.input.disabled = !available;
        ref.input.closest(".control-item").classList.toggle("disabled", !available);
      });
      if (!available) {
        applyToState(uiState, "post.useClahe", false);
        emit();
      }
    }
  };
}

export function getDebugViewOptions() {
  return DEBUG_VIEWS.map((view) => ({ value: view.key, label: view.label }));
}

export { DEFAULT_STATE };
