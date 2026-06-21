import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

/* ----------------------------------------------------------------------
   AR Draw
   ----------------------------------------------------------------------
   The core idea: every point of a stroke is computed and stored in WORLD
   space the instant it's drawn, then parented to a group sitting at the
   AR reference-space origin (never the camera). After that, the camera
   can move freely — the geometry's vertex data never changes, so nothing
   drifts, rescales, or warps. Perspective makes it look bigger as you
   walk closer, exactly like a real object would.

   Drawing math, per touch point:
     1. Read the touch's targetRaySpace pose each frame -> ray origin +
        forward direction in world space (the browser computes this from
        the screen touch position automatically).
     2. Place the point at `origin + direction * depth`.
     3. `depth` is decided ONCE per stroke: if a real surface is detected
        under the very first touch (via WebXR hit-test), lock onto that
        surface's distance. Otherwise fall back to a fixed depth so you
        can still sketch in mid-air with nothing in front of you.
   ------------------------------------------------------------------- */

const DEFAULT_DEPTH = 0.55;       // metres, used when no surface is detected
const MIN_POINT_SPACING = 0.0025; // metres, avoids over-dense geometry

let camera, scene, renderer;
let session = null;
let referenceSpace = null;
let transientHitTestSource = null;

let strokesGroup;
let strokes = [];      // finished Line2 meshes, in draw order
let redoStack = [];    // strokes removed by undo, for redo

let isDrawing = false;
let activeInputSource = null;
let strokeDepth = DEFAULT_DEPTH;
let currentPoints = [];
let currentLine = null;

let currentColor = '#39ff88';
let currentWidthM = 0.008; // metres

try {
  init();
} catch (err) {
  const el = document.getElementById('status-msg');
  if (el) el.textContent = 'App failed to start: ' + err.message;
  console.error(err);
}

function init() {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 30);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  document.getElementById('app').appendChild(renderer.domElement);

  // World-anchored container. This is added directly to the scene, never
  // to the camera, which is the entire trick behind the locking behaviour.
  strokesGroup = new THREE.Group();
  scene.add(strokesGroup);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.3));

  window.addEventListener('resize', onWindowResize);
  setupUI();

  renderer.setAnimationLoop(onXRFrame);
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  for (const line of strokes) line.material.resolution.set(window.innerWidth, window.innerHeight);
  if (currentLine) currentLine.material.resolution.set(window.innerWidth, window.innerHeight);
}

/* ---------------------------- UI wiring ---------------------------- */

function setupUI() {
  document.getElementById('start-ar-btn').addEventListener('click', startAR);
  document.getElementById('exit-btn').addEventListener('click', () => session && session.end());
  document.getElementById('undo-btn').addEventListener('click', undoStroke);
  document.getElementById('clear-btn').addEventListener('click', clearAll);

  document.getElementById('brush-size').addEventListener('input', (e) => {
    currentWidthM = Number(e.target.value) / 1000;
  });

  const swatches = document.querySelectorAll('.swatch');
  swatches.forEach((btn) => {
    btn.addEventListener('click', () => {
      currentColor = btn.dataset.color;
      swatches.forEach((s) => s.classList.remove('selected'));
      btn.classList.add('selected');
    });
  });
  swatches[0].classList.add('selected');
}

function setStatus(msg) {
  document.getElementById('status-msg').textContent = msg || '';
}

function setHint(msg) {
  document.getElementById('hint').textContent = msg || '';
}

/* ------------------------------ AR session ------------------------------ */

async function startAR() {
  if (!navigator.xr) {
    setStatus('WebXR isn\'t available in this browser. Use Chrome on an ARCore-capable Android phone.');
    return;
  }

  const supported = await navigator.xr.isSessionSupported('immersive-ar');
  if (!supported) {
    setStatus('Immersive AR isn\'t supported on this device.');
    return;
  }

  try {
    session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local', 'hit-test'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: document.getElementById('ui-overlay') }
    });
  } catch (err) {
    setStatus('Could not start AR: ' + err.message);
    return;
  }

  await renderer.xr.setSession(session);
  referenceSpace = renderer.xr.getReferenceSpace();

  try {
    transientHitTestSource = await session.requestHitTestSourceForTransientInput({
      profile: 'generic-touchscreen',
      offsetRay: new XRRay()
    });
  } catch (err) {
    // Surface snapping is a nice-to-have; drawing still works without it.
    transientHitTestSource = null;
  }

  session.addEventListener('selectstart', onSelectStart);
  session.addEventListener('selectend', onSelectEnd);
  session.addEventListener('end', onSessionEnd);

  document.getElementById('start-screen').style.display = 'none';
  document.getElementById('toolbar').style.display = 'flex';
  setHint('Drag your finger anywhere on screen to draw');
}

function onSessionEnd() {
  session = null;
  referenceSpace = null;
  transientHitTestSource = null;
  isDrawing = false;
  activeInputSource = null;
  currentLine = null;
  document.getElementById('start-screen').style.display = 'flex';
  document.getElementById('toolbar').style.display = 'none';
}

/* ------------------------------ Drawing ------------------------------ */

function onSelectStart(event) {
  if (isDrawing) return; // ignore extra simultaneous touches, single-stroke at a time
  activeInputSource = event.inputSource;
  isDrawing = true;
  currentPoints = [];
  strokeDepth = DEFAULT_DEPTH;

  // One-shot surface check: if the first touch lands on a detected
  // surface, lock the whole stroke to that surface's distance.
  if (transientHitTestSource && event.frame) {
    const results = event.frame.getHitTestResultsForTransientInput(transientHitTestSource);
    for (const result of results) {
      if (result.inputSource !== activeInputSource || result.results.length === 0) continue;
      const pose = result.results[0].getPose(referenceSpace);
      if (pose) {
        const rayPose = event.frame.getPose(activeInputSource.targetRaySpace, referenceSpace);
        if (rayPose) {
          const origin = rayPose.transform.position;
          const hitPos = pose.transform.position;
          strokeDepth = Math.hypot(hitPos.x - origin.x, hitPos.y - origin.y, hitPos.z - origin.z);
        }
      }
      break;
    }
  }

  const geometry = new LineGeometry();
  const material = new LineMaterial({
    color: new THREE.Color(currentColor).getHex(),
    linewidth: currentWidthM,
    worldUnits: true,
    transparent: true,
  });
  material.resolution.set(window.innerWidth, window.innerHeight);

  currentLine = new Line2(geometry, material);
  currentLine.frustumCulled = false;
  strokesGroup.add(currentLine);
}

function onSelectEnd(event) {
  if (event.inputSource !== activeInputSource) return;
  isDrawing = false;

  if (currentPoints.length < 2) {
    strokesGroup.remove(currentLine); // too short / a single tap, discard
  } else {
    strokes.push(currentLine);
    redoStack = [];
  }
  currentLine = null;
  activeInputSource = null;
  currentPoints = [];
}

function onXRFrame(time, frame) {
  if (frame && isDrawing && activeInputSource) {
    const rayPose = frame.getPose(activeInputSource.targetRaySpace, referenceSpace);
    if (rayPose) {
      const pos = rayPose.transform.position;
      const orient = rayPose.transform.orientation;
      const origin = new THREE.Vector3(pos.x, pos.y, pos.z);
      const quat = new THREE.Quaternion(orient.x, orient.y, orient.z, orient.w);
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
      const point = origin.addScaledVector(dir, strokeDepth);

      const last = currentPoints[currentPoints.length - 1];
      if (!last || last.distanceTo(point) > MIN_POINT_SPACING) {
        currentPoints.push(point);
        updateCurrentLineGeometry();
      }
    }
  }
  renderer.render(scene, camera);
}

function updateCurrentLineGeometry() {
  if (!currentLine || currentPoints.length < 2) return;
  const positions = [];
  for (const p of currentPoints) positions.push(p.x, p.y, p.z);
  currentLine.geometry.setPositions(positions);
}

/* ------------------------------ Undo / Clear ------------------------------ */

function undoStroke() {
  const line = strokes.pop();
  if (!line) return;
  strokesGroup.remove(line);
  redoStack.push(line);
}

function clearAll() {
  for (const line of strokes) strokesGroup.remove(line);
  strokes = [];
  redoStack = [];
}
