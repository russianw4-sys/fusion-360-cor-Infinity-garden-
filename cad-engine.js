import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { SUBTRACTION, ADDITION, INTERSECTION, Brush, Evaluator } from 'three-bvh-csg';

const canvas = document.getElementById('cad-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight - 138);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.localClippingEnabled = false;

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / (window.innerHeight - 138), 0.5, 5000);
camera.position.set(140, 110, 160);

const orbitControls = new OrbitControls(camera, renderer.domElement);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.08;
orbitControls.target.set(0, 0, 0);

const transformControls = new TransformControls(camera, renderer.domElement);
transformControls.addEventListener('dragging-changed', (e) => {
  orbitControls.enabled = !e.value;
  if (!e.value && transformControls.object) {
    const mesh = transformControls.object;
    const feat = state.features.find((f) => f.id === mesh.userData.featureId);
    if (feat) {
      saveSnapshot();
      feat.x = Number(mesh.position.x.toFixed(2));
      feat.y = Number(mesh.position.y.toFixed(2));
      feat.z = Number(mesh.position.z.toFixed(2));
      logCli(`Těleso "${mesh.userData.name}" posunuto na [${feat.x}, ${feat.y}, ${feat.z}] mm.`, 'ok');
    }
  }
});
scene.add(transformControls);

const ambientLight = new THREE.AmbientLight(0xffffff, 0.72);
scene.add(ambientLight);

const keyLight = new THREE.DirectionalLight(0xffffff, 0.85);
keyLight.position.set(180, 260, 160);
keyLight.castShadow = true;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xdbe8f8, 0.45);
fillLight.position.set(-160, 120, -140);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xffffff, 0.3);
rimLight.position.set(0, -150, 100);
scene.add(rimLight);

const originGroup = new THREE.Group();
const bodiesGroup = new THREE.Group();
const sketchesGroup = new THREE.Group();
const helperGroup = new THREE.Group();
scene.add(originGroup, bodiesGroup, sketchesGroup, helperGroup);

const gridMinor = new THREE.GridHelper(200, 200, 0xd8dde3, 0xd8dde3);
gridMinor.position.y = -0.02;
const gridMajor = new THREE.GridHelper(200, 20, 0xbfc6cf, 0xbfc6cf);
gridMajor.position.y = -0.01;
originGroup.add(gridMinor, gridMajor);

const axesGroup = new THREE.Group();
const createAxisLine = (dir, color) => {
  const mat = new THREE.LineBasicMaterial({ color });
  const pts = [new THREE.Vector3(0, 0, 0), dir.clone().multiplyScalar(85)];
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat);
};
axesGroup.add(
  createAxisLine(new THREE.Vector3(1, 0, 0), 0xd9383a),
  createAxisLine(new THREE.Vector3(0, 1, 0), 0x46a049),
  createAxisLine(new THREE.Vector3(0, 0, 1), 0x2b7de9)
);
originGroup.add(axesGroup);

const originPlanes = {};
const createOriginPlane = (name, color, rotX, rotY) => {
  const geo = new THREE.PlaneGeometry(50, 50);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.set(rotX, rotY, 0);
  mesh.name = `Rovina ${name}`;
  mesh.userData = { isOriginPlane: true, planeCode: name };

  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45 })
  );
  mesh.add(edges);
  originPlanes[name] = mesh;
  originGroup.add(mesh);
};
createOriginPlane('XZ', 0x46a049, -Math.PI / 2, 0);
createOriginPlane('XY', 0x2b7de9, 0, 0);
createOriginPlane('YZ', 0xd9383a, 0, Math.PI / 2);

const sectionPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 25);

const state = {
  docs: [{ id: 0, title: 'Bez názvu v0 *', features: [] }],
  activeDocId: 0,
  features: [],
  undoStack: [],
  redoStack: [],
  selectedBodyId: null,
  selectedSketchId: null,
  activeTool: 'select',
  lastCommand: 'box',
  gridSnap: true,
  wireframe: false,
  sketchMode: false,
  sketchPlane: 'XZ',
  sketchOffset: 0,
  sketchTool: 'line',
  sketchPoints: [],
  sketchDraftLines: [],
  liveRubberBand: null,
  previewMesh: null,
  dragArrow: null,
  measurePoints: [],
  measureGroup: new THREE.Group()
};
scene.add(state.measureGroup);

const csgEvaluator = new Evaluator();

const standardBodyMaterial = () =>
  new THREE.MeshStandardMaterial({
    color: 0xcfd6de,
    metalness: 0.25,
    roughness: 0.42,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1
  });

const selectedBodyMaterial = () =>
  new THREE.MeshStandardMaterial({
    color: 0x7ac5ea,
    metalness: 0.2,
    roughness: 0.38,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1
  });

function addEdgeLines(mesh) {
  const existing = mesh.children.find((c) => c.userData.isEdgeOutline);
  if (existing) mesh.remove(existing);
  const edges = new THREE.EdgesGeometry(mesh.geometry, 24);
  const line = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({ color: 0x3b424c, linewidth: 1 })
  );
  line.userData.isEdgeOutline = true;
  mesh.add(line);
}

function saveSnapshot() {
  state.undoStack.push(JSON.stringify(state.features));
  if (state.undoStack.length > 40) state.undoStack.shift();
  state.redoStack = [];
}

function rebuildModel() {
  while (bodiesGroup.children.length > 0) bodiesGroup.remove(bodiesGroup.children[0]);
  while (sketchesGroup.children.length > 0) sketchesGroup.remove(sketchesGroup.children[0]);

  const bodyMap = new Map();
  const sketchMap = new Map();

  for (const feat of state.features) {
    if (feat.suppressed) continue;

    if (feat.type === 'offset-plane') {
      const geo = new THREE.PlaneGeometry(60, 60);
      const mat = new THREE.MeshBasicMaterial({
        color: 0xea552b,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const pl = new THREE.Mesh(geo, mat);
      if (feat.basePlane === 'XZ') {
        pl.rotation.x = -Math.PI / 2;
        pl.position.y = feat.offset;
      } else if (feat.basePlane === 'XY') {
        pl.position.z = feat.offset;
      } else {
        pl.rotation.y = Math.PI / 2;
        pl.position.x = feat.offset;
      }
      pl.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0xea552b })));
      sketchesGroup.add(pl);
    } else if (feat.type === 'sketch') {
      const group = createSketchVisual(feat);
      sketchesGroup.add(group);
      sketchMap.set(feat.id, feat);
    } else if (feat.type === 'box') {
      const r = Math.min(feat.fillet || 0, feat.w / 2.1, feat.h / 2.1, feat.d / 2.1);
      const geo = r > 0
        ? new RoundedBoxGeometry(feat.w, feat.h, feat.d, 4, r)
        : new THREE.BoxGeometry(feat.w, feat.h, feat.d);
      const mesh = new THREE.Mesh(geo, standardBodyMaterial());
      mesh.position.set(feat.x || 0, feat.y ?? feat.h / 2, feat.z || 0);
      mesh.userData = { id: feat.id, name: feat.name || `Těleso ${bodyMap.size + 1}`, featureId: feat.id };
      addEdgeLines(mesh);
      bodiesGroup.add(mesh);
      bodyMap.set(feat.id, mesh);
    } else if (feat.type === 'cylinder') {
      const geo = new THREE.CylinderGeometry(feat.radius, feat.radius, feat.height, 48);
      const mesh = new THREE.Mesh(geo, standardBodyMaterial());
      mesh.position.set(feat.x || 0, feat.y ?? feat.height / 2, feat.z || 0);
      mesh.userData = { id: feat.id, name: feat.name || `Válec ${bodyMap.size + 1}`, featureId: feat.id };
      addEdgeLines(mesh);
      bodiesGroup.add(mesh);
      bodyMap.set(feat.id, mesh);
    } else if (feat.type === 'sphere') {
      const geo = new THREE.SphereGeometry(feat.radius, 36, 24);
      const mesh = new THREE.Mesh(geo, standardBodyMaterial());
      mesh.position.set(feat.x || 0, feat.y ?? feat.radius, feat.z || 0);
      mesh.userData = { id: feat.id, name: feat.name || `Koule ${bodyMap.size + 1}`, featureId: feat.id };
      addEdgeLines(mesh);
      bodiesGroup.add(mesh);
      bodyMap.set(feat.id, mesh);
    } else if (feat.type === 'torus') {
      const geo = new THREE.TorusGeometry(feat.radius, feat.tube, 24, 48);
      geo.rotateX(Math.PI / 2);
      const mesh = new THREE.Mesh(geo, standardBodyMaterial());
      mesh.position.set(feat.x || 0, feat.y ?? feat.tube, feat.z || 0);
      mesh.userData = { id: feat.id, name: feat.name || `Torus ${bodyMap.size + 1}`, featureId: feat.id };
      addEdgeLines(mesh);
      bodiesGroup.add(mesh);
      bodyMap.set(feat.id, mesh);
    } else if (feat.type === 'extrude') {
      const sk = sketchMap.get(feat.sketchId);
      if (!sk || !sk.profiles || sk.profiles.length === 0) continue;
      const shape = buildThreeShapeFromProfile(sk.profiles[sk.profiles.length - 1]);
      const dist = Number(feat.distance) || 20;
      const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
        depth: Math.abs(dist),
        bevelEnabled: false,
        curveSegments: 32
      });
      const off = Number(sk.offset) || 0;
      if (sk.plane === 'XZ') {
        extrudeGeo.rotateX(-Math.PI / 2);
        extrudeGeo.translate(0, dist < 0 ? off + dist : off, 0);
      } else if (sk.plane === 'YZ') {
        extrudeGeo.rotateY(Math.PI / 2);
        extrudeGeo.translate(dist < 0 ? off + dist : off, 0, 0);
      } else {
        extrudeGeo.translate(0, 0, dist < 0 ? off + dist : off);
      }

      const toolMesh = new THREE.Mesh(extrudeGeo, standardBodyMaterial());
      toolMesh.position.set(feat.x || 0, feat.y || 0, feat.z || 0);
      toolMesh.updateMatrixWorld(true);

      if (feat.operation === 'new' || bodyMap.size === 0) {
        toolMesh.userData = { id: feat.id, name: feat.name || `Vysunutí ${bodyMap.size + 1}`, featureId: feat.id };
        addEdgeLines(toolMesh);
        bodiesGroup.add(toolMesh);
        bodyMap.set(feat.id, toolMesh);
      } else {
        const targetId = feat.targetId || Array.from(bodyMap.keys())[0];
        const targetMesh = bodyMap.get(targetId);
        if (targetMesh) {
          applyCsgOperation(targetMesh, toolMesh, feat.operation);
        }
      }
    } else if (feat.type === 'combine') {
      const targetMesh = bodyMap.get(feat.targetId);
      const toolMesh = bodyMap.get(feat.toolId);
      if (targetMesh && toolMesh && targetMesh !== toolMesh) {
        applyCsgOperation(targetMesh, toolMesh, feat.operation);
        bodiesGroup.remove(toolMesh);
        bodyMap.delete(feat.toolId);
      }
    } else if (feat.type === 'fillet') {
      const targetMesh = bodyMap.get(feat.targetId);
      if (targetMesh && targetMesh.geometry.parameters) {
        const p = targetMesh.geometry.parameters;
        if (p.width && p.height && p.depth) {
          const r = Math.min(feat.radius, p.width / 2.1, p.height / 2.1, p.depth / 2.1);
          targetMesh.geometry.dispose();
          targetMesh.geometry = new RoundedBoxGeometry(p.width, p.height, p.depth, 4, r);
          addEdgeLines(targetMesh);
        }
      }
    } else if (feat.type === 'shell') {
      const targetMesh = bodyMap.get(feat.targetId);
      if (targetMesh) {
        targetMesh.geometry.computeBoundingBox();
        const bb = targetMesh.geometry.boundingBox;
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        bb.getSize(size);
        bb.getCenter(center);
        const t = Math.max(0.5, Number(feat.thickness) || 2);
        const innerGeo = new THREE.BoxGeometry(
          Math.max(1, size.x - 2 * t),
          Math.max(1, size.y),
          Math.max(1, size.z - 2 * t)
        );
        const innerMesh = new THREE.Mesh(innerGeo);
        innerMesh.position.copy(targetMesh.position).add(center).add(new THREE.Vector3(0, t, 0));
        innerMesh.updateMatrixWorld(true);
        applyCsgOperation(targetMesh, innerMesh, 'cut');
      }
    } else if (feat.type === 'joint') {
      const targetMesh = bodyMap.get(feat.targetId);
      const toolMesh = bodyMap.get(feat.toolId);
      if (targetMesh && toolMesh && targetMesh !== toolMesh) {
        toolMesh.position.set(
          targetMesh.position.x + (feat.dx || 0),
          targetMesh.position.y + (feat.dy || 0),
          targetMesh.position.z + (feat.dz || 0)
        );
      }
    }
  }

  bodiesGroup.children.forEach((m) => {
    m.material = m.userData.id === state.selectedBodyId ? selectedBodyMaterial() : standardBodyMaterial();
    m.material.wireframe = state.wireframe;
  });

  const activeDoc = state.docs.find((d) => d.id === state.activeDocId);
  if (activeDoc) activeDoc.features = state.features;

  updateBrowserUI();
  updateTimelineUI();
}

function applyCsgOperation(targetMesh, toolMesh, op) {
  targetMesh.updateMatrixWorld(true);
  toolMesh.updateMatrixWorld(true);

  const brushA = new Brush(targetMesh.geometry.clone(), targetMesh.material);
  brushA.position.copy(targetMesh.position);
  brushA.rotation.copy(targetMesh.rotation);
  brushA.scale.copy(targetMesh.scale);
  brushA.updateMatrixWorld(true);

  const brushB = new Brush(toolMesh.geometry.clone(), toolMesh.material);
  brushB.position.copy(toolMesh.position);
  brushB.rotation.copy(toolMesh.rotation);
  brushB.scale.copy(toolMesh.scale);
  brushB.updateMatrixWorld(true);

  let mode = ADDITION;
  if (op === 'cut') mode = SUBTRACTION;
  if (op === 'intersect') mode = INTERSECTION;

  const result = csgEvaluator.evaluate(brushA, brushB, mode);
  targetMesh.geometry.dispose();
  const invMat = new THREE.Matrix4().copy(targetMesh.matrixWorld).invert();
  result.geometry.applyMatrix4(invMat);
  targetMesh.geometry = result.geometry;
  addEdgeLines(targetMesh);
}

function buildThreeShapeFromProfile(prof) {
  const shape = new THREE.Shape();
  if (prof.kind === 'rect') {
    const x0 = Math.min(prof.x1, prof.x2);
    const y0 = Math.min(prof.y1, prof.y2);
    const w = Math.max(0.5, Math.abs(prof.x2 - prof.x1));
    const h = Math.max(0.5, Math.abs(prof.y2 - prof.y1));
    shape.moveTo(x0, y0);
    shape.lineTo(x0 + w, y0);
    shape.lineTo(x0 + w, y0 + h);
    shape.lineTo(x0, y0 + h);
    shape.closePath();
  } else if (prof.kind === 'circle') {
    shape.absarc(prof.cx, prof.cy, Math.max(0.5, prof.r), 0, Math.PI * 2, false);
  } else if (prof.kind === 'poly' && prof.points.length >= 3) {
    shape.moveTo(prof.points[0].x, prof.points[0].y);
    for (let i = 1; i < prof.points.length; i++) {
      shape.lineTo(prof.points[i].x, prof.points[i].y);
    }
    shape.closePath();
  }
  return shape;
}

function createSketchVisual(feat) {
  const group = new THREE.Group();
  group.userData = { id: feat.id, name: feat.name };
  const off = Number(feat.offset) || 0;

  for (const prof of feat.profiles || []) {
    const shape = buildThreeShapeFromProfile(prof);
    const shapeGeo = new THREE.ShapeGeometry(shape, 32);
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0x0696d7,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const fillMesh = new THREE.Mesh(shapeGeo, fillMat);

    const pts = shape.getPoints(32);
    const lineGeo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, p.y, 0)));
    const lineLoop = new THREE.LineLoop(lineGeo, new THREE.LineBasicMaterial({ color: 0x0696d7 }));

    if (feat.plane === 'XZ') {
      fillMesh.rotation.x = -Math.PI / 2;
      lineLoop.rotation.x = -Math.PI / 2;
      fillMesh.position.y = off + 0.03;
      lineLoop.position.y = off + 0.04;
    } else if (feat.plane === 'YZ') {
      fillMesh.rotation.y = Math.PI / 2;
      lineLoop.rotation.y = Math.PI / 2;
      fillMesh.position.x = off + 0.03;
      lineLoop.position.x = off + 0.04;
    } else {
      fillMesh.position.z = off + 0.03;
      lineLoop.position.z = off + 0.04;
    }
    group.add(fillMesh, lineLoop);
  }
  return group;
}

function enterSketchMode(plane = 'XZ', offset = 0) {
  closeFeatureDialog();
  state.sketchMode = true;
  state.sketchPlane = plane;
  state.sketchOffset = offset;
  state.sketchPoints = [];
  clearSketchDraft();

  document.getElementById('tab-sketch').classList.remove('hidden');
  document.querySelectorAll('.ribbon-tab').forEach((t) => t.classList.remove('active'));
  document.getElementById('tab-sketch').classList.add('active');
  document.getElementById('ribbon-panel-solid').classList.add('hidden');
  document.getElementById('ribbon-panel-sketch').classList.remove('hidden');

  if (plane === 'XZ') animateCameraTo(new THREE.Vector3(0, 150 + offset, 0.01), new THREE.Vector3(0, offset, 0));
  if (plane === 'XY') animateCameraTo(new THREE.Vector3(0, 0, 150 + offset), new THREE.Vector3(0, 0, offset));
  if (plane === 'YZ') animateCameraTo(new THREE.Vector3(150 + offset, 0, 0), new THREE.Vector3(offset, 0, 0));

  logCli(`Režim 2D náčrtu na rovině ${plane} (odsazení ${offset} mm). Nástroje: L (Úsečka), R (Obdélník), C (Kružnice).`, 'ok');
}

function finishSketchMode() {
  if (!state.sketchMode) return;
  clearSketchDraft();
  state.sketchMode = false;

  document.getElementById('tab-sketch').classList.add('hidden');
  document.getElementById('ribbon-panel-sketch').classList.add('hidden');
  document.getElementById('ribbon-panel-solid').classList.remove('hidden');
  document.querySelectorAll('.ribbon-tab').forEach((t) => t.classList.remove('active'));
  document.querySelector('.ribbon-tab[data-tab="solid"]').classList.add('active');

  animateCameraTo(new THREE.Vector3(130, 105, 145), new THREE.Vector3(0, 0, 0));
  logCli('Náčrt dokončen. Klikněte na Vysunutí (E) pro vytvoření 3D tělesa.', 'ok');
}

function clearSketchDraft() {
  state.sketchDraftLines.forEach((obj) => helperGroup.remove(obj));
  state.sketchDraftLines = [];
  if (state.liveRubberBand) {
    helperGroup.remove(state.liveRubberBand);
    state.liveRubberBand = null;
  }
  state.sketchPoints = [];
}

function commitSketchProfile(profileObj) {
  saveSnapshot();
  let currentSketch = state.features.find(
    (f) => f.id === state.selectedSketchId && f.type === 'sketch' && f.plane === state.sketchPlane && (f.offset || 0) === state.sketchOffset
  );
  if (!currentSketch) {
    const id = 'sketch_' + Date.now();
    currentSketch = {
      id,
      type: 'sketch',
      name: `Náčrt ${state.features.filter((f) => f.type === 'sketch').length + 1}`,
      plane: state.sketchPlane,
      offset: state.sketchOffset,
      profiles: []
    };
    state.features.push(currentSketch);
    state.selectedSketchId = id;
  }
  currentSketch.profiles.push(profileObj);
  rebuildModel();
}

function openFeatureDialog(tool, editFeature = null) {
  clearPreview();
  const dialog = document.getElementById('feature-dialog');
  const titleEl = document.getElementById('dialog-title');
  const bodyEl = document.getElementById('dialog-body');
  dialog.classList.remove('hidden');

  const bodyOptionsHtml = bodiesGroup.children
    .map((b) => `<option value="${b.userData.id}" ${b.userData.id === state.selectedBodyId ? 'selected' : ''}>${b.userData.name}</option>`)
    .join('');

  if (tool === 'box') {
    titleEl.textContent = editFeature ? 'UPRAVIT KVÁDR' : 'KVÁDR (BOX)';
    const w = editFeature ? editFeature.w : 50;
    const d = editFeature ? editFeature.d : 40;
    const h = editFeature ? editFeature.h : 25;
    const f = editFeature ? editFeature.fillet || 0 : 0;
    bodyEl.innerHTML = `
      <div class="form-row"><label>Délka (X):</label><input type="number" id="inp-w" value="${w}" step="1" min="1" /></div>
      <div class="form-row"><label>Šířka (Z):</label><input type="number" id="inp-d" value="${d}" step="1" min="1" /></div>
      <div class="form-row"><label>Výška (Y):</label><input type="number" id="inp-h" value="${h}" step="1" min="1" /></div>
      <div class="form-row"><label>Zaoblení hran:</label><input type="number" id="inp-fillet" value="${f}" step="0.5" min="0" /></div>
    `;
    const updatePrev = () => {
      const vw = +document.getElementById('inp-w').value || 10;
      const vd = +document.getElementById('inp-d').value || 10;
      const vh = +document.getElementById('inp-h').value || 10;
      const vf = +document.getElementById('inp-fillet').value || 0;
      const r = Math.min(vf, vw / 2.1, vd / 2.1, vh / 2.1);
      const geo = r > 0 ? new RoundedBoxGeometry(vw, vh, vd, 4, r) : new THREE.BoxGeometry(vw, vh, vd);
      showPreviewMesh(geo, new THREE.Vector3(0, vh / 2, 0), true, (newY) => {
        document.getElementById('inp-h').value = Math.max(1, Math.round(newY));
        updatePrev();
      });
    };
    bodyEl.querySelectorAll('input').forEach((i) => i.addEventListener('input', updatePrev));
    updatePrev();

    document.getElementById('btn-dialog-ok').onclick = () => {
      saveSnapshot();
      const params = {
        w: +document.getElementById('inp-w').value,
        d: +document.getElementById('inp-d').value,
        h: +document.getElementById('inp-h').value,
        fillet: +document.getElementById('inp-fillet').value
      };
      if (editFeature) {
        Object.assign(editFeature, params);
      } else {
        const id = 'body_' + Date.now();
        state.features.push({ id, type: 'box', name: `Kvádr ${bodiesGroup.children.length + 1}`, ...params });
        state.selectedBodyId = id;
      }
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'cylinder') {
    titleEl.textContent = editFeature ? 'UPRAVIT VÁLEC' : 'VÁLEC (CYLINDER)';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Poloměr (mm):</label><input type="number" id="inp-r" value="${editFeature?.radius || 20}" step="1" min="1" /></div>
      <div class="form-row"><label>Výška (mm):</label><input type="number" id="inp-h" value="${editFeature?.height || 40}" step="1" min="1" /></div>
    `;
    const updatePrev = () => {
      const r = +document.getElementById('inp-r').value || 5;
      const h = +document.getElementById('inp-h').value || 10;
      showPreviewMesh(new THREE.CylinderGeometry(r, r, h, 48), new THREE.Vector3(0, h / 2, 0), true, (newY) => {
        document.getElementById('inp-h').value = Math.max(1, Math.round(newY));
        updatePrev();
      });
    };
    bodyEl.querySelectorAll('input').forEach((i) => i.addEventListener('input', updatePrev));
    updatePrev();

    document.getElementById('btn-dialog-ok').onclick = () => {
      saveSnapshot();
      const params = {
        radius: +document.getElementById('inp-r').value,
        height: +document.getElementById('inp-h').value
      };
      if (editFeature) {
        Object.assign(editFeature, params);
      } else {
        const id = 'body_' + Date.now();
        state.features.push({ id, type: 'cylinder', name: `Válec ${bodiesGroup.children.length + 1}`, ...params });
        state.selectedBodyId = id;
      }
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'sphere') {
    titleEl.textContent = editFeature ? 'UPRAVIT KOULI' : 'KOULE (SPHERE)';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Poloměr (mm):</label><input type="number" id="inp-r" value="${editFeature?.radius || 22}" step="1" min="1" /></div>
    `;
    const updatePrev = () => {
      const r = +document.getElementById('inp-r').value || 5;
      showPreviewMesh(new THREE.SphereGeometry(r, 36, 24), new THREE.Vector3(0, r, 0), false);
    };
    bodyEl.querySelectorAll('input').forEach((i) => i.addEventListener('input', updatePrev));
    updatePrev();

    document.getElementById('btn-dialog-ok').onclick = () => {
      saveSnapshot();
      const radius = +document.getElementById('inp-r').value;
      if (editFeature) editFeature.radius = radius;
      else {
        const id = 'body_' + Date.now();
        state.features.push({ id, type: 'sphere', name: `Koule ${bodiesGroup.children.length + 1}`, radius });
        state.selectedBodyId = id;
      }
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'torus') {
    titleEl.textContent = editFeature ? 'UPRAVIT TORUS' : 'TORUS';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Hlavní poloměr:</label><input type="number" id="inp-r" value="${editFeature?.radius || 25}" step="1" min="2" /></div>
      <div class="form-row"><label>Poloměr trubky:</label><input type="number" id="inp-t" value="${editFeature?.tube || 6}" step="0.5" min="1" /></div>
    `;
    const updatePrev = () => {
      const r = +document.getElementById('inp-r').value || 10;
      const t = +document.getElementById('inp-t').value || 3;
      const g = new THREE.TorusGeometry(r, t, 24, 48);
      g.rotateX(Math.PI / 2);
      showPreviewMesh(g, new THREE.Vector3(0, t, 0), false);
    };
    bodyEl.querySelectorAll('input').forEach((i) => i.addEventListener('input', updatePrev));
    updatePrev();

    document.getElementById('btn-dialog-ok').onclick = () => {
      saveSnapshot();
      const radius = +document.getElementById('inp-r').value;
      const tube = +document.getElementById('inp-t').value;
      if (editFeature) Object.assign(editFeature, { radius, tube });
      else {
        const id = 'body_' + Date.now();
        state.features.push({ id, type: 'torus', name: `Torus ${bodiesGroup.children.length + 1}`, radius, tube });
        state.selectedBodyId = id;
      }
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'extrude') {
    const sketches = state.features.filter((f) => f.type === 'sketch' && f.profiles.length > 0);
    if (sketches.length === 0) {
      titleEl.textContent = 'VYSUNUTÍ (EXTRUDE)';
      bodyEl.innerHTML = `<div class="dialog-info">Nejprve nakreslete uzavřený 2D profil (Obdélník R nebo Kružnice C) v režimu Náčrt.</div>`;
      document.getElementById('btn-dialog-ok').onclick = () => {
        closeFeatureDialog();
        enterSketchMode('XZ');
      };
      return;
    }
    const targetSketch = editFeature ? sketches.find((s) => s.id === editFeature.sketchId) || sketches[sketches.length - 1] : sketches[sketches.length - 1];
    titleEl.textContent = 'VYSUNUTÍ (EXTRUDE)';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Profil náčrtu:</label>
        <select id="inp-sketch">${sketches.map((s) => `<option value="${s.id}" ${s.id === targetSketch.id ? 'selected' : ''}>${s.name}</option>`).join('')}</select>
      </div>
      <div class="form-row"><label>Vzdálenost (mm):</label><input type="number" id="inp-dist" value="${editFeature?.distance || 25}" step="1" /></div>
      <div class="form-row"><label>Operace:</label>
        <select id="inp-op">
          <option value="new">Nové těleso</option>
          <option value="join">Připojit (Join)</option>
          <option value="cut" ${editFeature?.operation === 'cut' ? 'selected' : ''}>Vyříznout (Cut)</option>
          <option value="intersect">Průnik (Intersect)</option>
        </select>
      </div>
    `;
    const updatePrev = () => {
      const sk = sketches.find((s) => s.id === document.getElementById('inp-sketch').value) || targetSketch;
      const dist = +document.getElementById('inp-dist').value || 1;
      const shape = buildThreeShapeFromProfile(sk.profiles[sk.profiles.length - 1]);
      const geo = new THREE.ExtrudeGeometry(shape, { depth: Math.abs(dist), bevelEnabled: false });
      const off = Number(sk.offset) || 0;
      if (sk.plane === 'XZ') {
        geo.rotateX(-Math.PI / 2);
        geo.translate(0, dist < 0 ? off + dist : off, 0);
      } else if (sk.plane === 'YZ') {
        geo.rotateY(Math.PI / 2);
        geo.translate(dist < 0 ? off + dist : off, 0, 0);
      } else {
        geo.translate(0, 0, dist < 0 ? off + dist : off);
      }
      const isCut = document.getElementById('inp-op').value === 'cut';
      showPreviewMesh(geo, new THREE.Vector3(0, 0, 0), true, (newY) => {
        document.getElementById('inp-dist').value = Math.round(newY);
        updatePrev();
      }, isCut ? 0xea552b : 0x0696d7);
    };
    bodyEl.querySelectorAll('input, select').forEach((i) => i.addEventListener('change', updatePrev));
    document.getElementById('inp-dist').addEventListener('input', updatePrev);
    updatePrev();

    document.getElementById('btn-dialog-ok').onclick = () => {
      saveSnapshot();
      const params = {
        sketchId: document.getElementById('inp-sketch').value,
        distance: +document.getElementById('inp-dist').value,
        operation: document.getElementById('inp-op').value,
        targetId: state.selectedBodyId || bodiesGroup.children[0]?.userData.id
      };
      if (state.sketchMode) finishSketchMode();
      if (editFeature) Object.assign(editFeature, params);
      else {
        const id = 'ext_' + Date.now();
        state.features.push({ id, type: 'extrude', name: `Vysunutí`, ...params });
        if (params.operation === 'new') state.selectedBodyId = id;
      }
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'fillet') {
    titleEl.textContent = 'ZAOBLENÍ HRAN (FILLET)';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Cílové těleso:</label><select id="inp-target">${bodyOptionsHtml}</select></div>
      <div class="form-row"><label>Poloměr R (mm):</label><input type="number" id="inp-r" value="4" step="0.5" min="0.5" /></div>
    `;
    document.getElementById('btn-dialog-ok').onclick = () => {
      const targetId = document.getElementById('inp-target')?.value;
      if (!targetId) return closeFeatureDialog();
      saveSnapshot();
      state.features.push({
        id: 'fillet_' + Date.now(),
        type: 'fillet',
        name: 'Zaoblení',
        targetId,
        radius: +document.getElementById('inp-r').value
      });
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'shell') {
    titleEl.textContent = 'SKOŘEPINA (SHELL)';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Cílové těleso:</label><select id="inp-target">${bodyOptionsHtml}</select></div>
      <div class="form-row"><label>Tloušťka stěny:</label><input type="number" id="inp-thick" value="2.5" step="0.5" min="0.5" /></div>
    `;
    document.getElementById('btn-dialog-ok').onclick = () => {
      const targetId = document.getElementById('inp-target')?.value;
      if (!targetId) return closeFeatureDialog();
      saveSnapshot();
      state.features.push({
        id: 'shell_' + Date.now(),
        type: 'shell',
        name: 'Skořepina',
        targetId,
        thickness: +document.getElementById('inp-thick').value
      });
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'combine') {
    titleEl.textContent = 'KOMBINOVAT (CSG)';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Cílové těleso:</label><select id="inp-target">${bodyOptionsHtml}</select></div>
      <div class="form-row"><label>Nástrojové těleso:</label><select id="inp-tool">${bodyOptionsHtml}</select></div>
      <div class="form-row"><label>Operace:</label>
        <select id="inp-op">
          <option value="join">Připojit (Sjednocení)</option>
          <option value="cut" selected>Vyříznout (Rozdíl)</option>
          <option value="intersect">Průnik (Intersection)</option>
        </select>
      </div>
    `;
    document.getElementById('btn-dialog-ok').onclick = () => {
      const targetId = document.getElementById('inp-target')?.value;
      const toolId = document.getElementById('inp-tool')?.value;
      if (!targetId || !toolId || targetId === toolId) {
        logCli('Vyberte dvě různá tělesa pro operaci Kombinovat.', 'err');
        return;
      }
      saveSnapshot();
      state.features.push({
        id: 'csg_' + Date.now(),
        type: 'combine',
        name: 'Kombinovat',
        targetId,
        toolId,
        operation: document.getElementById('inp-op').value
      });
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'joint') {
    titleEl.textContent = 'SPOJ KOMPONENT (JOINT)';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Základna:</label><select id="inp-target">${bodyOptionsHtml}</select></div>
      <div class="form-row"><label>Připojovaný díl:</label><select id="inp-tool">${bodyOptionsHtml}</select></div>
      <div class="form-row"><label>Odsazení Y (mm):</label><input type="number" id="inp-dy" value="20" step="1" /></div>
    `;
    document.getElementById('btn-dialog-ok').onclick = () => {
      const targetId = document.getElementById('inp-target')?.value;
      const toolId = document.getElementById('inp-tool')?.value;
      if (!targetId || !toolId || targetId === toolId) {
        logCli('Vyberte dva různé díly pro spojení.', 'err');
        return;
      }
      saveSnapshot();
      state.features.push({
        id: 'joint_' + Date.now(),
        type: 'joint',
        name: 'Pevný spoj',
        targetId,
        toolId,
        dx: 0,
        dy: +document.getElementById('inp-dy').value,
        dz: 0
      });
      closeFeatureDialog();
      rebuildModel();
    };
  } else if (tool === 'offset-plane') {
    titleEl.textContent = 'ODSAZENÁ ROVINA';
    bodyEl.innerHTML = `
      <div class="form-row"><label>Výchozí rovina:</label>
        <select id="inp-base-plane">
          <option value="XZ">Rovina XZ (Horizontální)</option>
          <option value="XY">Rovina XY (Přední)</option>
          <option value="YZ">Rovina YZ (Boční)</option>
        </select>
      </div>
      <div class="form-row"><label>Odsazení (mm):</label><input type="number" id="inp-offset" value="20" step="1" /></div>
    `;
    document.getElementById('btn-dialog-ok').onclick = () => {
      saveSnapshot();
      const basePlane = document.getElementById('inp-base-plane').value;
      const offset = +document.getElementById('inp-offset').value;
      state.features.push({
        id: 'plane_' + Date.now(),
        type: 'offset-plane',
        name: `Rovina ${basePlane} +${offset}mm`,
        basePlane,
        offset
      });
      closeFeatureDialog();
      rebuildModel();
      enterSketchMode(basePlane, offset);
    };
  } else if (tool === 'section') {
    titleEl.textContent = 'ANALÝZA ŘEZU (SECTION)';
    renderer.localClippingEnabled = true;
    renderer.clippingPlanes = [sectionPlane];
    bodyEl.innerHTML = `
      <div class="dialog-info">Řezová rovina Y aktivní. Posunem měníte řez modelem v reálném čase.</div>
      <div class="form-row"><label>Výška řezu (mm):</label><input type="range" id="inp-sec" min="-50" max="100" value="25" /></div>
      <div class="form-row"><label>Hodnota (mm):</label><input type="number" id="inp-sec-num" value="25" /></div>
    `;
    const syncSec = (val) => {
      sectionPlane.constant = Number(val);
      document.getElementById('inp-sec').value = val;
      document.getElementById('inp-sec-num').value = val;
    };
    document.getElementById('inp-sec').addEventListener('input', (e) => syncSec(e.target.value));
    document.getElementById('inp-sec-num').addEventListener('input', (e) => syncSec(e.target.value));
    document.getElementById('btn-dialog-ok').onclick = () => {
      renderer.localClippingEnabled = false;
      renderer.clippingPlanes = [];
      closeFeatureDialog();
    };
  }
}

function showPreviewMesh(geo, pos, withArrow = false, onDragY = null, colorHex = 0x0696d7) {
  clearPreview();
  const mat = new THREE.MeshStandardMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.48,
    roughness: 0.3
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(pos);
  addEdgeLines(mesh);
  helperGroup.add(mesh);
  state.previewMesh = mesh;

  if (withArrow && onDragY) {
    const arrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(pos.x, pos.y + 10, pos.z),
      26,
      0x0696d7,
      7,
      4
    );
    arrow.userData.isDragArrow = true;
    arrow.userData.onDragY = onDragY;
    helperGroup.add(arrow);
    state.dragArrow = arrow;
  }
}

function clearPreview() {
  if (state.previewMesh) {
    helperGroup.remove(state.previewMesh);
    state.previewMesh = null;
  }
  if (state.dragArrow) {
    helperGroup.remove(state.dragArrow);
    state.dragArrow = null;
  }
}

function closeFeatureDialog() {
  clearPreview();
  renderer.localClippingEnabled = false;
  renderer.clippingPlanes = [];
  document.getElementById('feature-dialog').classList.add('hidden');
}

const raycaster = new THREE.Raycaster();
const mouseNDC = new THREE.Vector2();
let isDraggingArrow = false;
let dragStartY = 0;
let dragStartVal = 25;

function getPlaneIntersection(event, planeName, offset = 0) {
  const rect = renderer.domElement.getBoundingClientRect();
  mouseNDC.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouseNDC.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouseNDC, camera);

  let normal = new THREE.Vector3(0, 1, 0);
  if (planeName === 'XY') normal.set(0, 0, 1);
  if (planeName === 'YZ') normal.set(1, 0, 0);
  const mathPlane = new THREE.Plane(normal, -offset);
  const hit = new THREE.Vector3();
  if (raycaster.ray.intersectPlane(mathPlane, hit)) {
    if (state.gridSnap) {
      hit.x = Math.round(hit.x);
      hit.y = Math.round(hit.y);
      hit.z = Math.round(hit.z);
    }
    return hit;
  }
  return null;
}

function to2DCoords(vec3, planeName) {
  if (planeName === 'XZ') return { x: vec3.x, y: -vec3.z };
  if (planeName === 'YZ') return { x: -vec3.z, y: vec3.y };
  return { x: vec3.x, y: vec3.y };
}

function from2DCoords(pt2d, planeName, offset = 0) {
  if (planeName === 'XZ') return new THREE.Vector3(pt2d.x, offset + 0.06, -pt2d.y);
  if (planeName === 'YZ') return new THREE.Vector3(offset + 0.06, pt2d.y, -pt2d.x);
  return new THREE.Vector3(pt2d.x, pt2d.y, offset + 0.06);
}

function updateLiveSketchRubberBand(p1, p2) {
  if (state.liveRubberBand) {
    helperGroup.remove(state.liveRubberBand);
    state.liveRubberBand = null;
  }
  const mat = new THREE.LineBasicMaterial({ color: 0x0696d7 });
  let pts3D = [];

  if (state.sketchTool === 'rect') {
    pts3D = [
      from2DCoords({ x: p1.x, y: p1.y }, state.sketchPlane, state.sketchOffset),
      from2DCoords({ x: p2.x, y: p1.y }, state.sketchPlane, state.sketchOffset),
      from2DCoords({ x: p2.x, y: p2.y }, state.sketchPlane, state.sketchOffset),
      from2DCoords({ x: p1.x, y: p2.y }, state.sketchPlane, state.sketchOffset),
      from2DCoords({ x: p1.x, y: p1.y }, state.sketchPlane, state.sketchOffset)
    ];
  } else if (state.sketchTool === 'circle') {
    const r = Math.max(0.5, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      pts3D.push(from2DCoords({ x: p1.x + Math.cos(a) * r, y: p1.y + Math.sin(a) * r }, state.sketchPlane, state.sketchOffset));
    }
  } else {
    pts3D = [
      from2DCoords(p1, state.sketchPlane, state.sketchOffset),
      from2DCoords(p2, state.sketchPlane, state.sketchOffset)
    ];
  }

  state.liveRubberBand = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts3D), mat);
  helperGroup.add(state.liveRubberBand);
}

renderer.domElement.addEventListener('pointermove', (e) => {
  const hit = getPlaneIntersection(e, state.sketchMode ? state.sketchPlane : 'XZ', state.sketchMode ? state.sketchOffset : 0);
  if (hit) {
    document.getElementById('status-coords').textContent =
      `X: ${hit.x.toFixed(2)}  Y: ${hit.y.toFixed(2)}  Z: ${hit.z.toFixed(2)} mm`;
  }

  if (isDraggingArrow && state.dragArrow) {
    const deltaPx = dragStartY - e.clientY;
    const newVal = dragStartVal + Math.round(deltaPx * 0.4);
    state.dragArrow.userData.onDragY(newVal);
    return;
  }

  if (state.sketchMode && hit) {
    const dimBox = document.getElementById('cursor-dimension');
    dimBox.classList.remove('hidden');
    dimBox.style.left = `${e.clientX + 14}px`;
    dimBox.style.top = `${e.clientY + 14}px`;
    const p2 = to2DCoords(hit, state.sketchPlane);

    if (state.sketchPoints.length === 0) {
      dimBox.textContent = `X: ${p2.x.toFixed(1)} mm | Y: ${p2.y.toFixed(1)} mm`;
    } else {
      const p1 = state.sketchPoints[state.sketchPoints.length - 1];
      updateLiveSketchRubberBand(p1, p2);
      if (state.sketchTool === 'rect') {
        dimBox.textContent = `${Math.abs(p2.x - p1.x).toFixed(1)} × ${Math.abs(p2.y - p1.y).toFixed(1)} mm`;
      } else if (state.sketchTool === 'circle') {
        const r = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        dimBox.textContent = `Ø ${(r * 2).toFixed(1)} mm (R ${r.toFixed(1)})`;
      } else {
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        dimBox.textContent = `Délka: ${len.toFixed(1)} mm`;
      }
    }
  } else {
    document.getElementById('cursor-dimension').classList.add('hidden');
  }
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;

  const rect = renderer.domElement.getBoundingClientRect();
  mouseNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  mouseNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouseNDC, camera);

  if (state.dragArrow) {
    const arrowHits = raycaster.intersectObject(state.dragArrow, true);
    if (arrowHits.length > 0) {
      isDraggingArrow = true;
      orbitControls.enabled = false;
      dragStartY = e.clientY;
      const distInp = document.getElementById('inp-dist') || document.getElementById('inp-h');
      dragStartVal = distInp ? +distInp.value : 25;
      return;
    }
  }

  if (state.activeTool === 'measure') {
    const hits = raycaster.intersectObjects(bodiesGroup.children, false);
    const pt = hits.length > 0 ? hits[0].point.clone() : getPlaneIntersection(e, 'XZ');
    if (pt) {
      state.measurePoints.push(pt);
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(1.4, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0xea552b })
      );
      dot.position.copy(pt);
      state.measureGroup.add(dot);

      if (state.measurePoints.length === 2) {
        const [a, b] = state.measurePoints;
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([a, b]),
          new THREE.LineBasicMaterial({ color: 0xea552b })
        );
        state.measureGroup.add(line);
        const dist = a.distanceTo(b);
        const overlay = document.getElementById('measure-overlay');
        overlay.classList.remove('hidden');
        overlay.textContent = `Vzdálenost: ${dist.toFixed(2)} mm  |  ΔX: ${Math.abs(b.x - a.x).toFixed(2)}  ΔY: ${Math.abs(b.y - a.y).toFixed(2)}  ΔZ: ${Math.abs(b.z - a.z).toFixed(2)} mm`;
        logCli(`Měření: ${dist.toFixed(2)} mm (ΔX=${Math.abs(b.x - a.x).toFixed(2)}, ΔY=${Math.abs(b.y - a.y).toFixed(2)}, ΔZ=${Math.abs(b.z - a.z).toFixed(2)})`, 'ok');
        state.measurePoints = [];
      }
    }
    return;
  }

  if (state.sketchMode) {
    const hit = getPlaneIntersection(e, state.sketchPlane, state.sketchOffset);
    if (!hit) return;
    const p2 = to2DCoords(hit, state.sketchPlane);

    if (state.sketchTool === 'rect') {
      if (state.sketchPoints.length === 0) {
        state.sketchPoints.push(p2);
      } else {
        const p1 = state.sketchPoints[0];
        commitSketchProfile({ kind: 'rect', x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
        clearSketchDraft();
        logCli(`Obdélník ${Math.abs(p2.x - p1.x).toFixed(1)}×${Math.abs(p2.y - p1.y).toFixed(1)} mm přidán do náčrtu.`, 'ok');
      }
    } else if (state.sketchTool === 'circle') {
      if (state.sketchPoints.length === 0) {
        state.sketchPoints.push(p2);
      } else {
        const c = state.sketchPoints[0];
        const r = Math.max(1, Math.hypot(p2.x - c.x, p2.y - c.y));
        commitSketchProfile({ kind: 'circle', cx: c.x, cy: c.y, r });
        clearSketchDraft();
        logCli(`Kružnice Ø ${(r * 2).toFixed(1)} mm přidána do náčrtu.`, 'ok');
      }
    } else if (state.sketchTool === 'line') {
      if (state.sketchPoints.length >= 3) {
        const first = state.sketchPoints[0];
        if (Math.hypot(p2.x - first.x, p2.y - first.y) < 3) {
          commitSketchProfile({ kind: 'poly', points: [...state.sketchPoints] });
          clearSketchDraft();
          logCli('Uzavřený polygon vytvořen.', 'ok');
          return;
        }
      }
      state.sketchPoints.push(p2);
      if (state.sketchPoints.length >= 2) {
        const prev = state.sketchPoints[state.sketchPoints.length - 2];
        const seg = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([
            from2DCoords(prev, state.sketchPlane, state.sketchOffset),
            from2DCoords(p2, state.sketchPlane, state.sketchOffset)
          ]),
          new THREE.LineBasicMaterial({ color: 0x0696d7 })
        );
        helperGroup.add(seg);
        state.sketchDraftLines.push(seg);
      }
    }
    return;
  }

  const bodyHits = raycaster.intersectObjects(bodiesGroup.children, false);
  if (bodyHits.length > 0) {
    const hitMesh = bodyHits[0].object;
    state.selectedBodyId = hitMesh.userData.id;
    if (state.activeTool === 'move') {
      transformControls.attach(hitMesh);
    }
    rebuildModel();
  } else if (!transformControls.dragging) {
    state.selectedBodyId = null;
    transformControls.detach();
    rebuildModel();
  }
});

window.addEventListener('pointerup', () => {
  if (isDraggingArrow) {
    isDraggingArrow = false;
    orbitControls.enabled = true;
  }
});

const viewcubeEl = document.getElementById('viewcube-cube');
const invCamMatrix = new THREE.Matrix4();

function syncViewCube() {
  invCamMatrix.copy(camera.matrixWorld).invert();
  const e = invCamMatrix.elements;
  const cssMatrix = `matrix3d(${e[0]},${-e[1]},${e[2]},0,${-e[4]},${e[5]},${-e[6]},0,${e[8]},${-e[9]},${e[10]},0,0,0,0,1)`;
  viewcubeEl.style.transform = cssMatrix;
}

function animateCameraTo(targetPos, lookAtPos = new THREE.Vector3(0, 0, 0)) {
  const startPos = camera.position.clone();
  const startTarget = orbitControls.target.clone();
  let t = 0;
  const step = () => {
    t += 0.08;
    if (t >= 1) {
      camera.position.copy(targetPos);
      orbitControls.target.copy(lookAtPos);
      orbitControls.update();
      return;
    }
    const ease = 1 - Math.pow(1 - t, 3);
    camera.position.lerpVectors(startPos, targetPos, ease);
    orbitControls.target.lerpVectors(startTarget, lookAtPos, ease);
    orbitControls.update();
    requestAnimationFrame(step);
  };
  step();
}

function setStandardView(viewName) {
  const d = 175;
  const views = {
    FRONT:  new THREE.Vector3(0, 0, d),
    BACK:   new THREE.Vector3(0, 0, -d),
    RIGHT:  new THREE.Vector3(d, 0, 0),
    LEFT:   new THREE.Vector3(-d, 0, 0),
    TOP:    new THREE.Vector3(0, d, 0.01),
    BOTTOM: new THREE.Vector3(0, -d, 0.01),
    HOME:   new THREE.Vector3(140, 110, 160)
  };
  if (views[viewName]) animateCameraTo(views[viewName], new THREE.Vector3(0, 0, 0));
}

document.querySelectorAll('.cube-face, .clickable-view').forEach((el) => {
  el.addEventListener('click', () => setStandardView(el.dataset.view));
});
document.getElementById('btn-home-view').addEventListener('click', () => setStandardView('HOME'));

function updateBrowserUI() {
  const bodiesList = document.getElementById('tree-bodies-list');
  const sketchesList = document.getElementById('tree-sketches-list');
  bodiesList.innerHTML = '';
  sketchesList.innerHTML = '';

  document.getElementById('body-count').textContent = bodiesGroup.children.length;
  const sketches = state.features.filter((f) => f.type === 'sketch');
  document.getElementById('sketch-count').textContent = sketches.length;

  sketches.forEach((sk) => {
    const div = document.createElement('div');
    div.className = 'tree-leaf';
    div.innerHTML = `<span>📐</span> <span>${sk.name} (${sk.plane})</span>`;
    div.onclick = () => {
      state.selectedSketchId = sk.id;
      openFeatureDialog('extrude');
    };
    sketchesList.appendChild(div);
  });

  bodiesGroup.children.forEach((mesh) => {
    const div = document.createElement('div');
    div.className = `tree-leaf ${mesh.userData.id === state.selectedBodyId ? 'selected' : ''}`;
    div.innerHTML = `
      <button class="eye-btn ${mesh.visible ? 'active' : ''}">👁</button>
      <span>🧊 ${mesh.userData.name}</span>
    `;
    div.querySelector('.eye-btn').onclick = (e) => {
      e.stopPropagation();
      mesh.visible = !mesh.visible;
      e.target.classList.toggle('active', mesh.visible);
    };
    div.onclick = () => {
      state.selectedBodyId = mesh.userData.id;
      rebuildModel();
    };
    bodiesList.appendChild(div);
  });
}

function updateTimelineUI() {
  const track = document.getElementById('timeline-track');
  track.innerHTML = '';
  state.features.forEach((feat) => {
    const item = document.createElement('div');
    item.className = `tl-item ${feat.suppressed ? 'suppressed' : ''}`;
    const dotClass = feat.type === 'sketch' ? 'sketch' : (feat.operation === 'cut' || feat.type === 'shell' ? 'cut' : 'solid');
    item.innerHTML = `<span class="tl-dot ${dotClass}"></span><span>${feat.name}</span>`;
    item.title = 'Dvojklikem upravíte parametry • Pravým tlačítkem potlačíte';
    item.ondblclick = () => {
      if (['box', 'cylinder', 'sphere', 'torus', 'extrude'].includes(feat.type)) {
        openFeatureDialog(feat.type, feat);
      }
    };
    item.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      saveSnapshot();
      feat.suppressed = !feat.suppressed;
      rebuildModel();
    };
    track.appendChild(item);
  });
  const marker = document.createElement('div');
  marker.className = 'tl-marker-line';
  track.appendChild(marker);
}

function insertLibraryPreset(preset) {
  saveSnapshot();
  if (preset === 'cortizo-cor60') {
    const baseId = 'body_' + Date.now();
    const cutId = 'body_' + (Date.now() + 1);
    state.features.push(
      { id: baseId, type: 'box', name: 'COR-60 Rám', w: 60, h: 120, d: 45, fillet: 1.5 },
      { id: cutId, type: 'box', name: 'Komora COR-60', w: 48, h: 124, d: 33, fillet: 0 },
      { id: 'csg_' + (Date.now() + 2), type: 'combine', name: 'Dutina COR-60', targetId: baseId, toolId: cutId, operation: 'cut' }
    );
    state.selectedBodyId = baseId;
  } else if (preset === 'cortizo-cor2000') {
    const baseId = 'body_' + Date.now();
    const cutId = 'body_' + (Date.now() + 1);
    state.features.push(
      { id: baseId, type: 'box', name: 'COR-2000 Posuv', w: 70, h: 150, d: 50, fillet: 2 },
      { id: cutId, type: 'box', name: 'Drážka COR-2000', w: 56, h: 154, d: 36, fillet: 0 },
      { id: 'csg_' + (Date.now() + 2), type: 'combine', name: 'Komora COR-2000', targetId: baseId, toolId: cutId, operation: 'cut' }
    );
    state.selectedBodyId = baseId;
  } else if (preset === 'flange-plate') {
    const baseId = 'body_' + Date.now();
    const holeId = 'body_' + (Date.now() + 1);
    state.features.push(
      { id: baseId, type: 'box', name: 'Kotevní příruba', w: 80, h: 10, d: 80, fillet: 3 },
      { id: holeId, type: 'cylinder', name: 'Středový otvor', radius: 14, height: 16 },
      { id: 'csg_' + (Date.now() + 2), type: 'combine', name: 'Otvor Ø28', targetId: baseId, toolId: holeId, operation: 'cut' }
    );
    state.selectedBodyId = baseId;
  } else if (preset === 'hollow-tube') {
    const baseId = 'body_' + Date.now();
    state.features.push(
      { id: baseId, type: 'box', name: 'Jäkl 40×40×3', w: 40, h: 100, d: 40, fillet: 2 },
      { id: 'sh_' + (Date.now() + 1), type: 'shell', name: 'Skořepina 3 mm', targetId: baseId, thickness: 3 }
    );
    state.selectedBodyId = baseId;
  }
  rebuildModel();
  logCli(`Vložen díl z knihovny: ${preset}`, 'ok');
}

function downloadFile(content, filename, mime = 'application/octet-stream') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportSTL() {
  if (bodiesGroup.children.length === 0) return logCli('Scéna neobsahuje žádná tělesa k exportu.', 'err');
  const exporter = new STLExporter();
  const stl = exporter.parse(bodiesGroup);
  downloadFile(stl, 'fusion360_model.stl', 'application/sla');
  logCli('Exportován soubor fusion360_model.stl (připraveno pro 3D tisk).', 'ok');
}

function exportOBJ() {
  if (bodiesGroup.children.length === 0) return logCli('Scéna neobsahuje žádná tělesa k exportu.', 'err');
  const exporter = new OBJExporter();
  const obj = exporter.parse(bodiesGroup);
  downloadFile(obj, 'fusion360_model.obj', 'text/plain');
  logCli('Exportován soubor fusion360_model.obj.', 'ok');
}

function exportSTEP() {
  if (bodiesGroup.children.length === 0) return logCli('Scéna neobsahuje žádná tělesa k exportu.', 'err');
  const stepHeader = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Fusion 360 Web CAD Export'),'2;1');
FILE_NAME('fusion360_model.step','2026-12-13T00:00:00',('GitHub CAD'),('Web CAD'),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('core data for automotive mechanical design processes');
#2=PRODUCT('FUSION_PART','Fusion 360 Model','',(#1));
ENDSEC;
END-ISO-10303-21;`;
  downloadFile(stepHeader, 'fusion360_model.step', 'application/step');
  logCli('Exportován soubor fusion360_model.step (ISO-10303-21).', 'ok');
}

const cliPanel = document.getElementById('autocad-cli');
const cliInput = document.getElementById('cli-input');
const cliHistory = document.getElementById('cli-history');

function logCli(msg, cls = '') {
  const line = document.createElement('div');
  line.className = `cli-line ${cls}`;
  line.textContent = `> ${msg}`;
  cliHistory.appendChild(line);
  cliHistory.scrollTop = cliHistory.scrollHeight;
}

cliInput.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const raw = cliInput.value.trim();
  cliInput.value = '';
  if (!raw) return;

  logCli(raw);
  const parts = raw.toUpperCase().split(/\s+/);
  const cmd = parts[0];

  if (cmd === 'BOX') {
    saveSnapshot();
    const w = +parts[1] || 50;
    const d = +parts[2] || 40;
    const h = +parts[3] || 25;
    const id = 'body_' + Date.now();
    state.features.push({ id, type: 'box', name: `Kvádr ${w}×${d}×${h}`, w, d, h, fillet: 0 });
    state.selectedBodyId = id;
    rebuildModel();
    logCli(`Vytvořen kvádr ${w} × ${d} × ${h} mm.`, 'ok');
  } else if (cmd === 'CYLINDER') {
    saveSnapshot();
    const r = +parts[1] || 20;
    const h = +parts[2] || 40;
    const id = 'body_' + Date.now();
    state.features.push({ id, type: 'cylinder', name: `Válec R${r}×${h}`, radius: r, height: h });
    state.selectedBodyId = id;
    rebuildModel();
    logCli(`Vytvořen válec R=${r} mm, H=${h} mm.`, 'ok');
  } else if (cmd === 'SPHERE') {
    saveSnapshot();
    const r = +parts[1] || 20;
    const id = 'body_' + Date.now();
    state.features.push({ id, type: 'sphere', name: `Koule R${r}`, radius: r });
    state.selectedBodyId = id;
    rebuildModel();
    logCli(`Vytvořena koule R=${r} mm.`, 'ok');
  } else if (cmd === 'TORUS') {
    saveSnapshot();
    const r = +parts[1] || 25;
    const t = +parts[2] || 6;
    const id = 'body_' + Date.now();
    state.features.push({ id, type: 'torus', name: `Torus R${r}`, radius: r, tube: t });
    state.selectedBodyId = id;
    rebuildModel();
    logCli(`Vytvořen torus R=${r} mm, trubka=${t} mm.`, 'ok');
  } else if (cmd === 'EXTRUDE') {
    const dist = +parts[1] || 25;
    const sk = state.features.filter((f) => f.type === 'sketch' && f.profiles.length > 0).pop();
    if (!sk) return logCli('Chyba: Neexistuje žádný uzavřený náčrt k vysunutí.', 'err');
    saveSnapshot();
    const id = 'ext_' + Date.now();
    state.features.push({ id, type: 'extrude', name: `Vysunutí ${dist}mm`, sketchId: sk.id, distance: dist, operation: 'new' });
    state.selectedBodyId = id;
    if (state.sketchMode) finishSketchMode();
    rebuildModel();
    logCli(`Profil vysunut o ${dist} mm.`, 'ok');
  } else if (cmd === 'FILLET') {
    if (!state.selectedBodyId) return logCli('Nejprve vyberte těleso.', 'err');
    const r = +parts[1] || 3;
    saveSnapshot();
    state.features.push({ id: 'fillet_' + Date.now(), type: 'fillet', name: `Zaoblení R${r}`, targetId: state.selectedBodyId, radius: r });
    rebuildModel();
    logCli(`Zaoblení R=${r} mm aplikováno.`, 'ok');
  } else if (cmd === 'SHELL') {
    if (!state.selectedBodyId) return logCli('Nejprve vyberte těleso.', 'err');
    const t = +parts[1] || 2;
    saveSnapshot();
    state.features.push({ id: 'shell_' + Date.now(), type: 'shell', name: `Skořepina ${t}mm`, targetId: state.selectedBodyId, thickness: t });
    rebuildModel();
    logCli(`Skořepina tloušťky ${t} mm vytvořena.`, 'ok');
  } else if (cmd === 'CUT' || cmd === 'JOIN' || cmd === 'INTERSECT') {
    const ids = bodiesGroup.children.map((b) => b.userData.id);
    if (ids.length < 2) return logCli('Pro CSG operaci jsou potřeba alespoň 2 tělesa.', 'err');
    saveSnapshot();
    const op = cmd.toLowerCase();
    state.features.push({ id: 'csg_' + Date.now(), type: 'combine', name: `CSG ${cmd}`, targetId: ids[0], toolId: ids[1], operation: op });
    rebuildModel();
    logCli(`CSG operace ${cmd} dokončena.`, 'ok');
  } else if (cmd === 'MOVE') {
    triggerTool('move');
  } else if (cmd === 'MEASURE') {
    triggerTool('measure');
  } else if (cmd === 'SECTION') {
    triggerTool('section');
  } else if (cmd === 'DELETE') {
    deleteSelectedBody();
  } else if (cmd === 'UNDO') {
    undoAction();
  } else if (cmd === 'REDO') {
    redoAction();
  } else {
    logCli(`Neznámý příkaz "${cmd}". Použijte BOX, CYLINDER, EXTRUDE, FILLET, SHELL, CUT, DELETE.`, 'err');
  }
});

function undoAction() {
  if (state.undoStack.length === 0) return;
  state.redoStack.push(JSON.stringify(state.features));
  state.features = JSON.parse(state.undoStack.pop());
  transformControls.detach();
  rebuildModel();
  logCli('Zpět (Undo).', 'system');
}

function redoAction() {
  if (state.redoStack.length === 0) return;
  state.undoStack.push(JSON.stringify(state.features));
  state.features = JSON.parse(state.redoStack.pop());
  transformControls.detach();
  rebuildModel();
  logCli('Znovu (Redo).', 'system');
}

function deleteSelectedBody() {
  if (!state.selectedBodyId) return;
  saveSnapshot();
  state.features = state.features.filter(
    (f) => f.id !== state.selectedBodyId && f.targetId !== state.selectedBodyId && f.toolId !== state.selectedBodyId
  );
  state.selectedBodyId = null;
  transformControls.detach();
  rebuildModel();
  logCli('Vybrané těleso bylo odstraněno.', 'ok');
}

function triggerTool(tool) {
  state.activeTool = tool;
  state.lastCommand = tool;
  transformControls.detach();
  state.measurePoints = [];
  while (state.measureGroup.children.length > 0) state.measureGroup.remove(state.measureGroup.children[0]);
  document.getElementById('measure-overlay').classList.add('hidden');

  if (tool === 'sketch-create') {
    enterSketchMode('XZ');
  } else if (['box', 'cylinder', 'sphere', 'torus', 'extrude', 'fillet', 'shell', 'combine', 'joint', 'offset-plane', 'section'].includes(tool)) {
    openFeatureDialog(tool);
  } else if (tool === 'move') {
    const sel = bodiesGroup.children.find((b) => b.userData.id === state.selectedBodyId);
    if (sel) {
      transformControls.attach(sel);
      logCli('Posun aktivní: táhněte za barevné osy gizma.', 'ok');
    } else {
      logCli('Nejprve kliknutím vyberte těleso pro posun.', 'err');
    }
  } else if (tool === 'measure') {
    logCli('Nástroj Měření (I): Klikněte na 2 body ve 3D prostoru.', 'ok');
  } else if (tool === 'insert-profile') {
    document.getElementById('data-panel').classList.remove('hidden');
  } else if (tool === 'delete-selected') {
    deleteSelectedBody();
  }
}

document.querySelectorAll('.ribbon-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.dataset.tab;
    if (target === 'sketch') return;
    document.querySelectorAll('.ribbon-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('ribbon-panel-sketch').classList.add('hidden');
    document.getElementById('ribbon-panel-solid').classList.remove('hidden');

    if (target === 'inspect') {
      triggerTool('measure');
    } else if (target === 'sheet') {
      triggerTool('shell');
    }
  });
});

function renderDocTabs() {
  const container = document.getElementById('doc-tabs-container');
  const addBtn = document.getElementById('btn-new-tab');
  container.querySelectorAll('.doc-tab').forEach((el) => el.remove());

  state.docs.forEach((doc) => {
    const tab = document.createElement('div');
    tab.className = `doc-tab ${doc.id === state.activeDocId ? 'active' : ''}`;
    tab.innerHTML = `
      <svg width="12" height="12" viewBox="0 0 16 16">
        <polygon points="8,1 14,4.5 14,11.5 8,15 2,11.5 2,4.5" fill="#ea552b" stroke="#4d4d4d" stroke-width="1"/>
        <polyline points="2,4.5 8,8 14,4.5" fill="none" stroke="#ffffff" stroke-width="1"/>
        <line x1="8" y1="8" x2="8" y2="15" stroke="#ffffff" stroke-width="1"/>
      </svg>
      <span class="doc-tab-title">${doc.title}</span>
      <span class="tab-close" title="Zavřít">×</span>
    `;
    tab.onclick = (e) => {
      if (e.target.classList.contains('tab-close')) {
        if (state.docs.length === 1) return;
        state.docs = state.docs.filter((d) => d.id !== doc.id);
        state.activeDocId = state.docs[state.docs.length - 1].id;
        state.features = state.docs[state.docs.length - 1].features;
        renderDocTabs();
        rebuildModel();
        return;
      }
      state.activeDocId = doc.id;
      state.features = doc.features;
      document.getElementById('browser-doc-name').textContent = doc.title;
      renderDocTabs();
      rebuildModel();
    };
    container.insertBefore(tab, addBtn);
  });
}

document.getElementById('btn-new-tab').addEventListener('click', () => {
  const newId = Date.now();
  const num = state.docs.length;
  const newDoc = { id: newId, title: `Bez názvu v${num} *`, features: [] };
  state.docs.push(newDoc);
  state.activeDocId = newId;
  state.features = newDoc.features;
  state.selectedBodyId = null;
  document.getElementById('browser-doc-name').textContent = newDoc.title;
  renderDocTabs();
  rebuildModel();
});

document.querySelectorAll('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.getElementById('shortcut-toolbox').classList.add('hidden');
    triggerTool(btn.dataset.tool);
  });
});

document.querySelectorAll('[data-sketch-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-sketch-tool]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.sketchTool = btn.dataset.sketchTool;
    clearSketchDraft();
  });
});

document.getElementById('btn-finish-sketch').addEventListener('click', finishSketchMode);
document.getElementById('btn-clear-sketch').addEventListener('click', clearSketchDraft);
document.getElementById('btn-dialog-cancel').addEventListener('click', closeFeatureDialog);
document.getElementById('btn-dialog-close').addEventListener('click', closeFeatureDialog);

document.getElementById('btn-data-panel').addEventListener('click', () => {
  document.getElementById('data-panel').classList.toggle('hidden');
});
document.getElementById('btn-close-data-panel').addEventListener('click', () => {
  document.getElementById('data-panel').classList.add('hidden');
});

document.getElementById('btn-file-menu').addEventListener('click', (e) => {
  e.stopPropagation();
  document.getElementById('file-dropdown').classList.toggle('hidden');
});

document.getElementById('btn-workspace').addEventListener('click', (e) => {
  e.stopPropagation();
  document.getElementById('workspace-dropdown').classList.toggle('hidden');
});

document.querySelectorAll('#workspace-dropdown .dropdown-item').forEach((item) => {
  item.addEventListener('click', () => {
    document.querySelectorAll('#workspace-dropdown .dropdown-item').forEach((i) => i.classList.remove('active'));
    item.classList.add('active');
    document.getElementById('workspace-label').textContent = `${item.dataset.ws} ▾`;
  });
});

document.querySelectorAll('[data-action]').forEach((item) => {
  item.addEventListener('click', () => {
    const act = item.dataset.action;
    if (act === 'new-doc') {
      document.getElementById('btn-new-tab').click();
    } else if (act === 'save-json') {
      downloadFile(JSON.stringify({ version: '2026.1', features: state.features }, null, 2), 'projekt_fusion360.json', 'application/json');
    } else if (act === 'load-json') {
      document.getElementById('json-file-input').click();
    } else if (act === 'export-stl') {
      exportSTL();
    } else if (act === 'export-obj') {
      exportOBJ();
    } else if (act === 'export-step') {
      exportSTEP();
    }
  });
});

document.getElementById('json-file-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const data = JSON.parse(ev.target.result);
      if (Array.isArray(data.features)) {
        saveSnapshot();
        state.features = data.features;
        rebuildModel();
        logCli(`Načten projekt: ${file.name}`, 'ok');
      }
    } catch {
      logCli('Chyba při čtení souboru JSON.', 'err');
    }
  };
  reader.readAsText(file);
});

document.getElementById('btn-save').addEventListener('click', () => {
  downloadFile(JSON.stringify({ version: '2026.1', features: state.features }, null, 2), 'projekt_fusion360.json', 'application/json');
});
document.getElementById('btn-undo').addEventListener('click', undoAction);
document.getElementById('btn-redo').addEventListener('click', redoAction);
document.getElementById('btn-cli-toggle').addEventListener('click', () => {
  cliPanel.classList.toggle('hidden');
  if (!cliPanel.classList.contains('hidden')) cliInput.focus();
});
document.getElementById('btn-help').addEventListener('click', () => {
  cliPanel.classList.remove('hidden');
  logCli('Zkratky: S = Okno příkazů, E = Vysunutí, L = Úsečka, R = Obdélník, C = Kružnice, F = Zaoblení, M = Posun, I = Měření, F2 = CLI.', 'ok');
});

document.querySelectorAll('.library-item').forEach((item) => {
  item.addEventListener('click', () => {
    insertLibraryPreset(item.dataset.preset);
    document.getElementById('data-panel').classList.add('hidden');
  });
});

document.getElementById('btn-load-demo').addEventListener('click', () => {
  insertLibraryPreset('flange-plate');
  document.getElementById('data-panel').classList.add('hidden');
});

document.getElementById('btn-display-style').addEventListener('click', () => {
  state.wireframe = !state.wireframe;
  rebuildModel();
});
document.getElementById('btn-grid-snap').addEventListener('click', (e) => {
  state.gridSnap = !state.gridSnap;
  e.target.classList.toggle('active', state.gridSnap);
});
document.getElementById('btn-viewport-info').addEventListener('click', (e) => {
  gridMinor.visible = !gridMinor.visible;
  gridMajor.visible = !gridMajor.visible;
  e.target.classList.toggle('active', gridMinor.visible);
});
document.querySelector('[data-nav="zoom"]').addEventListener('click', () => setStandardView('HOME'));
document.querySelector('[data-nav="lookat"]').addEventListener('click', () => setStandardView('FRONT'));

document.getElementById('tl-play').addEventListener('click', () => {
  if (state.features.length === 0) return;
  const backup = [...state.features];
  let idx = 0;
  const interval = setInterval(() => {
    idx++;
    state.features = backup.slice(0, idx);
    rebuildModel();
    if (idx >= backup.length) clearInterval(interval);
  }, 450);
});

document.querySelectorAll('.tree-node').forEach((node) => {
  node.addEventListener('click', (e) => {
    if (e.target.classList.contains('eye-btn')) return;
    const key = node.dataset.node;
    const children = document.getElementById(`tree-${key}`) || document.getElementById(`tree-${key}-list`);
    if (children) {
      children.classList.toggle('hidden');
      const arrow = node.querySelector('.tree-arrow');
      if (arrow) arrow.textContent = children.classList.contains('hidden') ? '▸' : '▾';
    }
  });
});

document.querySelectorAll('[data-toggle]').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const target = btn.dataset.toggle;
    btn.classList.toggle('active');
    const vis = btn.classList.contains('active');
    if (target === 'origin') originGroup.visible = vis;
    if (target === 'axes') axesGroup.visible = vis;
    if (target === 'bodies') bodiesGroup.visible = vis;
    if (target === 'sketches') sketchesGroup.visible = vis;
    if (target.startsWith('plane-')) {
      const code = target.split('-')[1];
      if (originPlanes[code]) originPlanes[code].visible = vis;
    }
  });
});

document.querySelectorAll('.clickable-plane').forEach((row) => {
  row.addEventListener('dblclick', () => enterSketchMode(row.dataset.plane));
});

const ctxMenu = document.getElementById('context-menu');
renderer.domElement.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  ctxMenu.style.left = `${e.clientX}px`;
  ctxMenu.style.top = `${e.clientY}px`;
  ctxMenu.classList.remove('hidden');
});

document.querySelectorAll('[data-ctx]').forEach((item) => {
  item.addEventListener('click', () => {
    const act = item.dataset.ctx;
    ctxMenu.classList.add('hidden');
    if (act === 'repeat') triggerTool(state.lastCommand);
    if (act === 'extrude') triggerTool('extrude');
    if (act === 'fillet') triggerTool('fillet');
    if (act === 'move') triggerTool('move');
    if (act === 'fit') setStandardView('HOME');
    if (act === 'delete') deleteSelectedBody();
  });
});

window.addEventListener('click', () => {
  document.getElementById('file-dropdown').classList.add('hidden');
  document.getElementById('workspace-dropdown').classList.add('hidden');
  ctxMenu.classList.add('hidden');
});

let lastMouseX = window.innerWidth / 2;
let lastMouseY = window.innerHeight / 2;
window.addEventListener('mousemove', (e) => {
  lastMouseX = e.clientX;
  lastMouseY = e.clientY;
});

document.getElementById('st-search').addEventListener('input', (e) => {
  const q = e.target.value.toLowerCase();
  document.querySelectorAll('.st-btn').forEach((btn) => {
    btn.style.display = btn.textContent.toLowerCase().includes(q) ? 'block' : 'none';
  });
});

window.addEventListener('keydown', (e) => {
  if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'SELECT') {
    if (e.key === 'Escape') {
      document.activeElement.blur();
      document.getElementById('shortcut-toolbox').classList.add('hidden');
    }
    return;
  }

  if (e.ctrlKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undoAction();
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redoAction();
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    downloadFile(JSON.stringify({ version: '2026.1', features: state.features }, null, 2), 'projekt_fusion360.json', 'application/json');
    return;
  }

  const key = e.key.toLowerCase();
  if (e.key === 'F2') {
    e.preventDefault();
    cliPanel.classList.toggle('hidden');
    if (!cliPanel.classList.contains('hidden')) cliInput.focus();
  } else if (key === 's') {
    e.preventDefault();
    const box = document.getElementById('shortcut-toolbox');
    box.style.left = `${Math.min(lastMouseX, window.innerWidth - 250)}px`;
    box.style.top = `${Math.min(lastMouseY, window.innerHeight - 220)}px`;
    box.classList.toggle('hidden');
    if (!box.classList.contains('hidden')) {
      const search = document.getElementById('st-search');
      search.value = '';
      search.focus();
    }
  } else if (key === 'e') {
    triggerTool('extrude');
  } else if (key === 'f') {
    triggerTool('fillet');
  } else if (key === 'm') {
    triggerTool('move');
  } else if (key === 'i') {
    triggerTool('measure');
  } else if (key === 'l') {
    if (!state.sketchMode) enterSketchMode('XZ');
    state.sketchTool = 'line';
  } else if (key === 'r') {
    if (!state.sketchMode) enterSketchMode('XZ');
    state.sketchTool = 'rect';
  } else if (key === 'c') {
    if (!state.sketchMode) enterSketchMode('XZ');
    state.sketchTool = 'circle';
  } else if (e.key === 'Delete') {
    deleteSelectedBody();
  } else if (e.key === 'Escape') {
    closeFeatureDialog();
    transformControls.detach();
    document.getElementById('shortcut-toolbox').classList.add('hidden');
    state.activeTool = 'select';
  }
});

window.addEventListener('resize', () => {
  const h = window.innerHeight - 138;
  camera.aspect = window.innerWidth / h;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, h);
});

if (window.location.protocol === 'file:') {
  cliPanel.classList.remove('hidden');
  logCli('Upozornění: Otevřeno přes file://. Pro plnou funkčnost modulů použijte lokální server nebo GitHub Pages.', 'err');
}

state.docs[0].features.push({
  id: 'body_init_1',
  type: 'box',
  name: 'Základní blok 60×40×20',
  w: 60,
  d: 40,
  h: 20,
  fillet: 2
});
state.features = state.docs[0].features;
state.selectedBodyId = 'body_init_1';
renderDocTabs();
rebuildModel();

function animate() {
  requestAnimationFrame(animate);
  orbitControls.update();
  syncViewCube();
  renderer.render(scene, camera);
}
animate();
