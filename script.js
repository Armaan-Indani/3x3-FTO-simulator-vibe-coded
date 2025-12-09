import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

// --- Configuration ---
const CUT_DIST = 0.1924500897; // Distance of cut plane from center. Face center is ~0.577. 0.15 gives a nice FTO cut.
const FACE_COLORS = [
  0xffffff, // 1: White
  0x800080, // 2: Purple
  0x00ff00, // 3: Green
  0xff0000, // 4: Red
  0x0000ff, // 5: Blue
  0xffa500, // 6: Orange
  0xffff00, // 7: Yellow
  0x808080, // 8: Grey
];
const TESSELLATION = 5; // Higher = smoother cuts, slower generation. 6 is good balance.
const SNAP_ANGLE = (2 * Math.PI) / 3; // 120 degrees
const ANIMATION_SPEED = 0.15; // Radians per frame approx

// --- Keyboard face move mapping ---
// Keys '1'..'8' map to the 8 octahedron faces (possibleAxes[0..7])
// Hold Shift for opposite direction.
const KEY_FACE_MAP = {
  1: 0,
  2: 1,
  3: 2,
  4: 3,
  5: 4,
  6: 5,
  7: 6,
  8: 7,
};

// --- Globals ---
let scene, camera, renderer, controls;
let puzzleGroup;
let pieces = []; // Array of { mesh, originalCentroid, currentGroupMask }
let movingPieces = []; // Cache for pieces currently being rotated
let isAnimating = false;
let isDragging = false;
let startMouse = new THREE.Vector2();
let intersectPoint = new THREE.Vector3();
let activePiece = null;
let activeFaceNormal = null; // The normal of the face we clicked on
let possibleAxes = []; // The 8 face normals
let selectedAxisIndex = -1;
let currentRotationAngle = 0;
let raycaster = new THREE.Raycaster();
let mouse = new THREE.Vector2();
let labelElements = [];

// --- Initialization ---
function init() {
  const container = document.getElementById("container");

  // Scene
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x222222);

  // Camera
  camera = new THREE.PerspectiveCamera(
    45,
    window.innerWidth / window.innerHeight,
    0.1,
    100
  );
  camera.position.set(4, 3, 5);
  camera.lookAt(0, 0, 0);

  // Renderer
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.shadowMap.enabled = true;
  container.appendChild(renderer.domElement);

  // Lights
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
  scene.add(ambientLight);

  const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
  dirLight.position.set(5, 10, 7);
  dirLight.castShadow = true;
  scene.add(dirLight);

  const dirLight2 = new THREE.DirectionalLight(0xffffff, 0.5);
  dirLight2.position.set(-5, -5, -5);
  scene.add(dirLight2);

  // Controls
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;

  // Generate Puzzle
  try {
    generatePuzzle();
    createLabels();
    // Hide loading
    document.getElementById("loading").style.display = "none";
  } catch (error) {
    console.error("Error generating puzzle:", error);
    document.getElementById("loading").innerHTML =
      "<div>Error generating puzzle</div><div style='font-size:0.8em; color: #ff5555'>" +
      error.message +
      "</div>";
  }

  // Events
  window.addEventListener("resize", onWindowResize);
  renderer.domElement.addEventListener("pointerdown", onPointerDown);
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  renderer.domElement.addEventListener("pointerup", onPointerUp);

  document
    .getElementById("btn-scramble")
    .addEventListener("click", scramblePuzzle);
  document.getElementById("btn-reset").addEventListener("click", resetPuzzle);

  // Run typed sequence of moves
  document
    .getElementById("btn-run-sequence")
    .addEventListener("click", runMoveSequence);

  // Keyboard: face moves
  window.addEventListener("keydown", onKeyDown);

  // Hide loading
  document.getElementById("loading").style.display = "none";

  // Loop
  renderer.setAnimationLoop(animate);
}

// --- Geometry Generation ---
function generatePuzzle() {
  puzzleGroup = new THREE.Group();
  scene.add(puzzleGroup);

  // 1. Define Octahedron Geometry
  // Vertices
  const vertices = [
    new THREE.Vector3(1, 0, 0), // 0
    new THREE.Vector3(-1, 0, 0), // 1
    new THREE.Vector3(0, 1, 0), // 2
    new THREE.Vector3(0, -1, 0), // 3
    new THREE.Vector3(0, 0, 1), // 4
    new THREE.Vector3(0, 0, -1), // 5
  ];

  // Faces (indices)
  const indices = [
    [0, 2, 4],
    [0, 4, 3],
    [0, 3, 5],
    [0, 5, 2],
    [1, 4, 2],
    [1, 3, 4],
    [1, 5, 3],
    [1, 2, 5],
  ];

  // Calculate Face Normals (Axes)
  possibleAxes = [];
  indices.forEach((faceIndices) => {
    const vA = vertices[faceIndices[0]];
    const vB = vertices[faceIndices[1]];
    const vC = vertices[faceIndices[2]];
    const cb = new THREE.Vector3().subVectors(vC, vB);
    const ab = new THREE.Vector3().subVectors(vA, vB);
    const normal = new THREE.Vector3().crossVectors(cb, ab).normalize();
    possibleAxes.push({
      normal: normal,
      center: new THREE.Vector3().add(vA).add(vB).add(vC).divideScalar(3),
    });
  });

  // 2. Generate Pieces via Subdivision
  // We will collect geometry for each unique "signature".
  // Signature = 8-bit integer, bit i is 1 if point is "above" cut plane i.
  // Cut plane i: normal = possibleAxes[i].normal, distance = CUT_DIST.

  const pieceGeometries = new Map(); // Signature -> Array of triangles

  // Helper to check side
  const getSide = (point, planeIndex) => {
    const plane = possibleAxes[planeIndex];
    const dist = point.dot(plane.normal);
    return dist > CUT_DIST;
  };

  const getSignature = (point) => {
    let sig = 0;
    for (let i = 0; i < 8; i++) {
      if (getSide(point, i)) sig |= 1 << i;
    }
    return sig;
  };

  // Subdivide a triangle and classify
  const subdivideAndClassify = (v1, v2, v3, depth, faceIndex) => {
    if (depth === 0) {
      const center = new THREE.Vector3()
        .add(v1)
        .add(v2)
        .add(v3)
        .divideScalar(3);
      const sig = getSignature(center);

      if (!pieceGeometries.has(sig)) pieceGeometries.set(sig, []);

      // Push triangle with color info
      // We store: [p1x, p1y, p1z, p2x, p2y, p2z, p3x, p3y, p3z, faceIndex]
      pieceGeometries
        .get(sig)
        .push({ v1: v1.clone(), v2: v2.clone(), v3: v3.clone(), faceIndex });
      return;
    }

    const v12 = new THREE.Vector3().lerpVectors(v1, v2, 0.5);
    const v23 = new THREE.Vector3().lerpVectors(v2, v3, 0.5);
    const v31 = new THREE.Vector3().lerpVectors(v3, v1, 0.5);

    subdivideAndClassify(v1, v12, v31, depth - 1, faceIndex);
    subdivideAndClassify(v12, v2, v23, depth - 1, faceIndex);
    subdivideAndClassify(v31, v23, v3, depth - 1, faceIndex);
    subdivideAndClassify(v12, v23, v31, depth - 1, faceIndex);
  };

  // Iterate over all 8 faces of the octahedron
  indices.forEach((faceIndices, faceIdx) => {
    subdivideAndClassify(
      vertices[faceIndices[0]],
      vertices[faceIndices[1]],
      vertices[faceIndices[2]],
      TESSELLATION,
      faceIdx
    );
  });

  // 3. Create Meshes
  const blackMaterial = new THREE.MeshStandardMaterial({
    color: 0x111111,
    roughness: 0.6,
    metalness: 0.1,
  });

  pieceGeometries.forEach((tris, sig) => {
    if (tris.length === 0) return;

    // Create geometry
    const geometry = new THREE.BufferGeometry();
    const positions = [];
    const normals = [];
    const colors = [];

    // Calculate centroid for the piece
    const pieceCentroid = new THREE.Vector3();
    let count = 0;

    tris.forEach((t) => {
      pieceCentroid.add(t.v1).add(t.v2).add(t.v3);
      count += 3;
    });
    pieceCentroid.divideScalar(count);

    // Build mesh
    // To make it solid, we can extrude inwards to the piece centroid (scaled)
    const innerScale = 0.8; // Scale towards origin? Or towards piece centroid?
    // Simple approach: Just thick tiles. Extrude each vertex towards origin by some amount.
    // Better: Extrude towards origin.

    tris.forEach((t) => {
      // Outer face (Colored)
      const c = new THREE.Color(FACE_COLORS[t.faceIndex]);

      // Vertices
      const p1 = t.v1;
      const p2 = t.v2;
      const p3 = t.v3;

      // Normal
      const n = new THREE.Vector3()
        .crossVectors(
          new THREE.Vector3().subVectors(p2, p1),
          new THREE.Vector3().subVectors(p3, p1)
        )
        .normalize();

      // Push outer triangle
      positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z);
      normals.push(n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z);
      colors.push(c.r, c.g, c.b, c.r, c.g, c.b, c.r, c.g, c.b);

      // Inner face (Black) - offset towards origin
      const d = 0.1; // Thickness
      // We want to extrude "inwards". Since it's an octahedron, "inwards" is towards (0,0,0).
      const p1_in = p1.clone().multiplyScalar(1 - d);
      const p2_in = p2.clone().multiplyScalar(1 - d);
      const p3_in = p3.clone().multiplyScalar(1 - d);

      // Push inner triangle (winding reversed)
      positions.push(
        p1_in.x,
        p1_in.y,
        p1_in.z,
        p3_in.x,
        p3_in.y,
        p3_in.z,
        p2_in.x,
        p2_in.y,
        p2_in.z
      );
      // Normal points in
      const n_in = n.clone().negate();
      normals.push(
        n_in.x,
        n_in.y,
        n_in.z,
        n_in.x,
        n_in.y,
        n_in.z,
        n_in.x,
        n_in.y,
        n_in.z
      );
      // Black color
      colors.push(0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1);

      // Sides (Black)
      // Quad 1: p1-p2-p2_in-p1_in
      // Tri 1: p1, p2, p2_in
      // Tri 2: p1, p2_in, p1_in
      const pushSide = (a, b, b_in, a_in) => {
        const ns = new THREE.Vector3()
          .crossVectors(
            new THREE.Vector3().subVectors(b, a),
            new THREE.Vector3().subVectors(a_in, a)
          )
          .normalize();
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z, b_in.x, b_in.y, b_in.z);
        normals.push(ns.x, ns.y, ns.z, ns.x, ns.y, ns.z, ns.x, ns.y, ns.z);
        colors.push(0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1);

        positions.push(
          a.x,
          a.y,
          a.z,
          b_in.x,
          b_in.y,
          b_in.z,
          a_in.x,
          a_in.y,
          a_in.z
        );
        normals.push(ns.x, ns.y, ns.z, ns.x, ns.y, ns.z, ns.x, ns.y, ns.z);
        colors.push(0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1);
      };

      pushSide(p1, p2, p2_in, p1_in);
      pushSide(p2, p3, p3_in, p2_in);
      pushSide(p3, p1, p1_in, p3_in);
    });

    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3)
    );
    geometry.setAttribute(
      "normal",
      new THREE.Float32BufferAttribute(normals, 3)
    );
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));

    // Material
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.4,
      metalness: 0.1,
      polygonOffset: true,
      polygonOffsetFactor: 1, // Help with z-fighting if any
      polygonOffsetUnits: 1,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData = {
      originalCentroid: pieceCentroid.clone(),
      signature: sig,
    };

    // Add black edges for better visibility - only draw the outer boundary of each piece
    // Collect unique outer edges from triangles (edges that appear only once = boundary)
    const edgeMap = new Map();
    const addEdge = (a, b) => {
      // Create a canonical key for the edge (sorted by coordinates)
      const keyA = `${a.x.toFixed(5)},${a.y.toFixed(5)},${a.z.toFixed(5)}`;
      const keyB = `${b.x.toFixed(5)},${b.y.toFixed(5)},${b.z.toFixed(5)}`;
      const key = keyA < keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`;
      if (edgeMap.has(key)) {
        edgeMap.set(key, edgeMap.get(key) + 1);
      } else {
        edgeMap.set(key, 1);
      }
    };

    // Process only outer triangles (the colored faces)
    tris.forEach((t) => {
      addEdge(t.v1, t.v2);
      addEdge(t.v2, t.v3);
      addEdge(t.v3, t.v1);
    });

    // Build line segments from boundary edges (edges that appear exactly once)
    const linePositions = [];
    edgeMap.forEach((count, key) => {
      if (count === 1) {
        const [keyA, keyB] = key.split('|');
        const [ax, ay, az] = keyA.split(',').map(Number);
        const [bx, by, bz] = keyB.split(',').map(Number);
        // Offset slightly outward to avoid z-fighting
        const offset = 0.001;
        const midA = new THREE.Vector3(ax, ay, az);
        const midB = new THREE.Vector3(bx, by, bz);
        const outA = midA.clone().normalize().multiplyScalar(1 + offset);
        const outB = midB.clone().normalize().multiplyScalar(1 + offset);
        linePositions.push(ax * (1 + offset), ay * (1 + offset), az * (1 + offset));
        linePositions.push(bx * (1 + offset), by * (1 + offset), bz * (1 + offset));
      }
    });

    if (linePositions.length > 0) {
      const lineGeometry = new LineSegmentsGeometry();
      lineGeometry.setPositions(linePositions);
      const lineMaterial = new LineMaterial({
        color: 0x000000,
        linewidth: 2, // width in pixels
        resolution: new THREE.Vector2(window.innerWidth, window.innerHeight)
      });
      const lines = new LineSegments2(lineGeometry, lineMaterial);
      mesh.add(lines);
    }

    puzzleGroup.add(mesh);
    pieces.push(mesh);
  });
}

// --- Interaction ---
function onPointerDown(event) {
  if (isAnimating) return;

  // Calculate mouse position
  const rect = renderer.domElement.getBoundingClientRect();
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(mouse, camera);
  const intersects = raycaster.intersectObjects(pieces);

  if (intersects.length > 0) {
    // Disable controls while dragging puzzle
    controls.enabled = false;
    isDragging = true;
    activePiece = intersects[0].object;
    intersectPoint.copy(intersects[0].point);
    startMouse.set(event.clientX, event.clientY);

    // Find which face we clicked
    // We can use the normal of the intersection
    // But the mesh normal might be the side.
    // Let's find the closest face normal to the intersection normal
    let bestDot = -1;
    let bestAxis = -1;
    const n = intersects[0].face.normal
      .clone()
      .transformDirection(activePiece.matrixWorld)
      .normalize();

    // Check against all 8 axes
    possibleAxes.forEach((axis, i) => {
      const d = n.dot(axis.normal);
      if (d > bestDot) {
        bestDot = d;
        bestAxis = i;
      }
    });

    activeFaceNormal = possibleAxes[bestAxis].normal;
  }
}

function onPointerMove(event) {
  if (!isDragging || isAnimating || !activePiece) return;

  const dx = event.clientX - startMouse.x;
  const dy = event.clientY - startMouse.y;

  if (selectedAxisIndex === -1) {
    if (Math.sqrt(dx * dx + dy * dy) > 5) {
      determineRotationAxis(event.clientX, event.clientY);
    }
  } else {
    const dragVec = new THREE.Vector2(dx, -dy);
    const tangent = activePiece.userData.screenTangent;
    const proj = dragVec.dot(tangent);

    currentRotationAngle = proj * 0.01;

    const axis = possibleAxes[selectedAxisIndex];
    const qRot = new THREE.Quaternion().setFromAxisAngle(
      axis.normal,
      currentRotationAngle
    );

    movingPieces.forEach((mp) => {
      mp.mesh.quaternion.copy(mp.startQuat).premultiply(qRot);
      mp.mesh.rotateOnWorldAxis(axis.normal, currentRotationAngle);
    });
  }
}

function determineRotationAxis(currentX, currentY) {
  const piecePos = activePiece.userData.originalCentroid
    .clone()
    .applyMatrix4(activePiece.matrixWorld);

  let candidates = [];
  possibleAxes.forEach((axis, i) => {
    if (piecePos.dot(axis.normal) > CUT_DIST) {
      candidates.push(i);
    }
  });

  let bestAxis = -1;
  let maxDot = -1;
  let dragVector = new THREE.Vector2(
    currentX - startMouse.x,
    -(currentY - startMouse.y)
  ).normalize();

  candidates.forEach((axisIdx) => {
    const axis = possibleAxes[axisIdx];
    const tangent = new THREE.Vector3()
      .crossVectors(axis.normal, intersectPoint)
      .normalize();

    const p1 = intersectPoint.clone();
    const p2 = intersectPoint.clone().add(tangent);

    p1.project(camera);
    p2.project(camera);

    const screenTangent = new THREE.Vector2(
      p2.x - p1.x,
      p2.y - p1.y
    ).normalize();

    const dot = Math.abs(dragVector.dot(screenTangent));
    if (dot > maxDot) {
      maxDot = dot;
      bestAxis = axisIdx;
    }
  });

  if (bestAxis !== -1) {
    selectedAxisIndex = bestAxis;

    // Identify moving pieces
    movingPieces = [];
    const axis = possibleAxes[selectedAxisIndex];
    pieces.forEach((p) => {
      const pos = p.userData.originalCentroid
        .clone()
        .applyMatrix4(p.matrixWorld);
      if (pos.dot(axis.normal) > CUT_DIST) {
        movingPieces.push({
          mesh: p,
          startQuat: p.quaternion.clone(),
          startPos: p.position.clone(),
        });
      }
    });

    // Calculate screen tangent for direction
    const tangent = new THREE.Vector3()
      .crossVectors(axis.normal, intersectPoint)
      .normalize();
    const p1 = intersectPoint.clone();
    const p2 = intersectPoint.clone().add(tangent);
    p1.project(camera);
    p2.project(camera);
    activePiece.userData.screenTangent = new THREE.Vector2(
      p2.x - p1.x,
      p2.y - p1.y
    ).normalize();
  }
}

function onPointerUp() {
  if (!isDragging) return;
  isDragging = false;
  controls.enabled = true;

  if (selectedAxisIndex !== -1) {
    snapRotation();
  }

  activePiece = null;
  selectedAxisIndex = -1;
  currentRotationAngle = 0;
}

function updatePuzzleVisuals(angle) {
  // Rotate all pieces that belong to the selected axis
  const axis = possibleAxes[selectedAxisIndex];
  const q = new THREE.Quaternion().setFromAxisAngle(axis.normal, angle);

  pieces.forEach((p) => {
    // Check if piece is in the moving layer
    // We use the CURRENT position of the piece (before this temporary rotation)
    // Wait, if we are dragging, we are accumulating rotation.
    // We need to know if the piece WAS in the layer at the start of the drag.
    // Yes, we should cache the "moving pieces" list at start of drag.
  });

  // Actually, let's do it properly:
  // 1. Identify moving pieces once when axis is selected.
  // 2. Apply rotation to them.
}

function snapRotation() {
  // Find nearest multiple of 120 degrees (2PI/3)
  const sector = Math.round(currentRotationAngle / SNAP_ANGLE);
  const targetAngle = sector * SNAP_ANGLE;

  // Animate to target
  isAnimating = true;
  const startAngle = currentRotationAngle;
  const duration = 200; // ms
  const startTime = performance.now();

  const axis = possibleAxes[selectedAxisIndex];

  function animateSnap(time) {
    let t = (time - startTime) / duration;
    if (t > 1) t = 1;
    // Ease out
    t = 1 - Math.pow(1 - t, 3);

    const angle = startAngle + (targetAngle - startAngle) * t;

    movingPieces.forEach((mp) => {
      mp.mesh.quaternion.copy(mp.startQuat);
      mp.mesh.rotateOnWorldAxis(axis.normal, angle);
    });

    if (t < 1) {
      requestAnimationFrame(animateSnap);
    } else {
      isAnimating = false;
      currentRotationAngle = 0;
      // Ensure exact snap
      movingPieces.forEach((mp) => {
        mp.mesh.quaternion.copy(mp.startQuat);
        mp.mesh.rotateOnWorldAxis(axis.normal, targetAngle);
      });
    }
  }
  requestAnimationFrame(animateSnap);
}

// --- Scramble ---
function scramblePuzzle() {
  if (isAnimating) return;
  isAnimating = true;

  const moves = 20;
  const speed = 100; // ms per move
  let moveCount = 0;

  function doMove() {
    if (moveCount >= moves) {
      isAnimating = false;
      return;
    }

    // Pick random axis
    const axisIdx = Math.floor(Math.random() * 8);
    const axis = possibleAxes[axisIdx];

    // Pick random direction (1 or 2 sectors)
    const dir = Math.random() > 0.5 ? 1 : -1;
    const angle = dir * SNAP_ANGLE;

    // Identify pieces
    const moving = [];
    pieces.forEach((p) => {
      const pos = p.userData.originalCentroid
        .clone()
        .applyMatrix4(p.matrixWorld);
      if (pos.dot(axis.normal) > CUT_DIST) {
        moving.push(p);
      }
    });

    // Animate? No, just snap for scramble to be fast?
    // Let's do instant snap for scramble
    moving.forEach((p) => {
      p.rotateOnWorldAxis(axis.normal, angle);
    });

    moveCount++;
    setTimeout(doMove, speed);
  }

  doMove();
}

function runMoveSequence() {
  if (isAnimating) return;

  const inputEl = document.getElementById("move-sequence");
  if (!inputEl) return;

  const text = inputEl.value.trim();
  if (!text) return;

  const moves = parseMoveSequence(text);
  if (moves.length === 0) return;

  isAnimating = true;
  applyMoveSequence(moves, 150); // 150 ms per move; adjust as you like
}

// Notation: 1..8 = faces; " ' " or "-" = inverse
// Examples: "1 2 3' 4- 5 6' 7 8"
function parseMoveSequence(text) {
  const tokens = text.split(/[\s,]+/);
  const moves = [];

  tokens.forEach((tok) => {
    if (!tok) return;
    const m = tok.match(/^([1-8])(['-]?)$/);
    if (!m) return;

    const faceNumber = parseInt(m[1], 10); // 1..8
    const axisIdx = faceNumber - 1; // 0..7 (for possibleAxes)

    let dir = 1;
    if (m[2] === "'" || m[2] === "-") {
      dir = -1;
    }

    moves.push({ axisIdx, dir });
  });

  return moves;
}

function applyMoveSequence(moves, speedMs) {
  let i = 0;

  function step() {
    if (i >= moves.length) {
      isAnimating = false;
      return;
    }

    const { axisIdx, dir } = moves[i];
    performFaceTurn(axisIdx, dir);
    i++;

    setTimeout(step, speedMs);
  }

  step();
}

function resetPuzzle() {
  if (isAnimating) return;
  pieces.forEach((p) => {
    p.quaternion.identity();
    p.position.set(0, 0, 0);
  });
}

function onKeyDown(event) {
  // Ignore keyboard moves if a text input or textarea is focused
  const active = document.activeElement;
  if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
    return;
  }

  if (isAnimating || !possibleAxes || possibleAxes.length === 0) return;

  const axisIdx = KEY_FACE_MAP[event.key];
  if (axisIdx === undefined) return; // key not mapped

  // Shift = opposite direction
  const dir = event.shiftKey ? -1 : 1;
  performFaceTurn(axisIdx, dir);
}

function performFaceTurn(axisIdx, dir) {
  const axis = possibleAxes[axisIdx];
  if (!axis) return;

  const angle = dir * SNAP_ANGLE;

  // Identify pieces in this layer (same logic as scramblePuzzle)
  const moving = [];
  pieces.forEach((p) => {
    const pos = p.userData.originalCentroid.clone().applyMatrix4(p.matrixWorld);
    if (pos.dot(axis.normal) > CUT_DIST) {
      moving.push(p);
    }
  });

  // Instant snap (like scramble)
  moving.forEach((p) => {
    p.rotateOnWorldAxis(axis.normal, angle);
  });
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  
  // Update line material resolution for thick lines
  pieces.forEach((mesh) => {
    mesh.children.forEach((child) => {
      if (child.material && child.material.resolution) {
        child.material.resolution.set(window.innerWidth, window.innerHeight);
      }
    });
  });
}

function createLabels() {
  const labelsContainer = document.getElementById("labels");
  if (!labelsContainer) return;
  labelsContainer.innerHTML = "";
  labelElements = [];

  possibleAxes.forEach((axis, i) => {
    const el = document.createElement("div");
    el.className = "face-label";
    el.textContent = (i + 1).toString();
    labelsContainer.appendChild(el);
    labelElements.push(el);
  });
}

function updateLabels() {
  if (!possibleAxes || possibleAxes.length === 0) return;

  possibleAxes.forEach((axis, i) => {
    const el = labelElements[i];
    if (!el) return;

    // Position slightly outside the face center
    // The face center is at axis.center
    // We can push it out along the normal
    const pos = axis.center.clone().add(axis.normal.clone().multiplyScalar(0.5)); 
    
    // Check visibility
    const viewVector = new THREE.Vector3().subVectors(camera.position, axis.center);
    const dot = viewVector.dot(axis.normal);
    
    if (dot > 0) {
        el.style.display = "block";
        
        pos.project(camera);
        const x = (pos.x * 0.5 + 0.5) * window.innerWidth;
        const y = (-(pos.y * 0.5) + 0.5) * window.innerHeight;

        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
    } else {
        el.style.display = "none";
    }
  });
}

function animate() {
  controls.update();
  updateLabels();
  renderer.render(scene, camera);
}

init();
