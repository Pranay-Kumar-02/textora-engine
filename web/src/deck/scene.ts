import gsap from "gsap";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import studioLight from "./assets/studio_small_09_512.hdr?url";
import walnutColor from "./assets/walnut_diff.webp";
import walnutRoughness from "./assets/walnut_rough.webp";

/**
 * A reel-to-reel tape machine that shows how far a job is.
 * Tape winds from the left reel to the right one as the video is transcribed, and the meter shows the same share.
 */
export interface DeckState {
  running: boolean;
  /** From 0 to 1, or null when it is not known */
  progress: number | null;
}

/** Where the camera looks, and how far the tape is, when a page directs the machine itself. */
export interface Shot {
  /** The point of the machine in the middle of the picture */
  x: number;
  y: number;
  /** 1 fits the whole machine */
  zoom: number;
  yaw: number;
  pitch: number;
  /** Moves the picture, as a share of the canvas: 0.2 is to the right, or down */
  shiftX: number;
  shiftY: number;
  share: number;
}

export interface PrintedLine {
  time: string;
  text: string;
}

export interface DeckOptions {
  still: boolean;
  onReady: () => void;
  /** Lines to print on a strip of paper that comes out of the case as the tape is played */
  paper?: PrintedLine[];
  /** Size of the printed words, where 1 suits a long transcript */
  printSize?: number;
  /** The fewest pixels to draw for each CSS pixel. More makes printed words sharper on an ordinary screen, but costs speed */
  minPixelRatio?: number;
  /** Starts with this shot instead of the default view. Change it with direct() */
  shot?: Shot;
}

export interface Deck {
  /** Show this shot in the next frame. */
  direct(shot: Shot): void;
  set(state: DeckState): void;
  setVisible(visible: boolean): void;
  point(x: number, y: number): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const LAMP = "#f2c879";
const REEL_X = 1.08;
const REEL_Y = 0.6;
const FULL = 0.86;
const EMPTY = 0.36;
const GUIDE = { x: 1.62, y: -0.72, r: 0.09 };
const TAPE_Z = 0.565;
const TAPE_WIDTH = 0.11;
const NEEDLE_SWING = 0.82;
/** How far the tape runs from start to end when a page moves it. */
const TAPE_LENGTH = 34;
const PAPER = { width: 2.5, length: 3.7, bottom: 1.9, z: 0.02 };

/** The radius of wound tape: its area, not its radius, grows evenly with the length of tape. */
const packRadius = (share: number) => Math.sqrt(EMPTY ** 2 + (FULL ** 2 - EMPTY ** 2) * share);

function canvasTexture(width: number, height: number, draw: (c: CanvasRenderingContext2D) => void, color = true) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d")!);
  const texture = new THREE.CanvasTexture(canvas);
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  return texture;
}

/** Fine horizontal grain, as left by brushing metal in one direction. */
const brushedMetal = () =>
  canvasTexture(512, 512, (c) => {
    c.fillStyle = "#8c8c8c";
    c.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 5200; i++) {
      const shade = 90 + Math.random() * 110;
      c.fillStyle = `rgba(${shade},${shade},${shade},0.22)`;
      c.fillRect(Math.random() * 512 - 120, Math.random() * 512, 80 + Math.random() * 360, 1);
    }
  }, false);

/**
 * The direction of the grain on turned metal, which runs in circles around the centre.
 * It gives the bright fan of light that a spun aluminium disc has.
 */
const turnedMetal = () =>
  canvasTexture(512, 512, (c) => {
    const image = c.createImageData(512, 512);
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
      const angle = Math.atan2(255.5 - y, x - 255.5) + Math.PI / 2;
      const ring = Math.sin(Math.hypot(x - 255.5, y - 255.5) * 1.9) * 14;
      const i = (y * 512 + x) * 4;
      image.data[i] = (Math.cos(angle) * 0.5 + 0.5) * 255;
      image.data[i + 1] = (Math.sin(angle) * 0.5 + 0.5) * 255;
      image.data[i + 2] = 232 + ring;
      image.data[i + 3] = 255;
    }
    c.putImageData(image, 0, 0);
  }, false);

/** The edge of wound tape: thin rings that differ slightly in shade. */
const woundTape = () =>
  canvasTexture(1024, 1024, (c) => {
    c.fillStyle = "#4a3024";
    c.fillRect(0, 0, 1024, 1024);
    for (let r = 510; r > 60; r -= 1.6) {
      const light = Math.random();
      c.strokeStyle = light > 0.93 ? "rgba(150,108,82,.5)" : `rgba(${20 + light * 50},${12 + light * 30},${8 + light * 22},.55)`;
      c.lineWidth = 1.1;
      c.beginPath();
      c.arc(512, 512, r, 0, Math.PI * 2);
      c.stroke();
    }
  });

const meterFace = () =>
  canvasTexture(1024, 448, (c) => {
    const glow = c.createRadialGradient(512, 470, 60, 512, 330, 640);
    glow.addColorStop(0, "#ffe6b0");
    glow.addColorStop(0.55, "#f3cb80");
    glow.addColorStop(1, "#b98338");
    c.fillStyle = glow;
    c.fillRect(0, 0, 1024, 448);
    c.strokeStyle = c.fillStyle = "#2a1d10";
    c.textAlign = "center";
    c.font = "640 56px 'Archivo Variable', sans-serif";
    c.lineWidth = 5;
    const [cx, cy, radius] = [512, 560, 430];
    c.beginPath();
    c.arc(cx, cy, radius, -Math.PI / 2 - NEEDLE_SWING, -Math.PI / 2 + NEEDLE_SWING);
    c.stroke();
    for (let i = 0; i <= 20; i++) {
      const angle = -Math.PI / 2 - NEEDLE_SWING + (i / 20) * NEEDLE_SWING * 2;
      const major = i % 5 === 0;
      const outer = radius + (major ? 34 : 18);
      c.lineWidth = major ? 6 : 3;
      c.beginPath();
      c.moveTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
      c.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
      c.stroke();
      if (major) c.fillText(String(i * 5), cx + Math.cos(angle) * (radius + 70), cy + Math.sin(angle) * (radius + 70) + 18);
    }
    c.font = "560 44px 'Archivo Variable', sans-serif";
    c.fillText("% done", 512, 300);
  });

/** The transcript as it is printed, with the first line at the top. */
const printedPaper = (lines: PrintedLine[], print: number) =>
  canvasTexture(2304, Math.round((2304 * PAPER.length) / PAPER.width), (c) => {
    // Drawn in units of a sheet 1536 wide, with more pixels so that the words stay sharp up close
    c.scale(1.5, 1.5);
    const [width, height] = [c.canvas.width / 1.5, c.canvas.height / 1.5];
    c.fillStyle = "#eef0ec";
    c.fillRect(0, 0, width, height);
    // Fibres, so that the paper is not a flat colour up close
    for (let i = 0; i < 9000; i++) {
      c.fillStyle = Math.random() > 0.5 ? "rgba(255,255,255,.35)" : "rgba(120,125,115,.07)";
      c.fillRect(Math.random() * width, Math.random() * height, 1 + Math.random() * 7, 1);
    }
    const [left, right, size, leading] = [110 + 180 * print, width - 100, 52 * print, 74 * print];
    let y = 110 + 60 * print;
    for (const { time, text } of lines) {
      c.fillStyle = "#2f3531";
      c.font = `600 ${38 * print}px 'Archivo Variable', sans-serif`;
      c.fillText(time, 110, y);
      // Black and a little heavy, because the light on the paper washes the ink out
      c.fillStyle = "#000000";
      c.font = `560 ${size}px 'Source Serif 4 Variable', serif`;
      let row = "";
      for (const word of text.split(" ")) {
        if (row && c.measureText(`${row} ${word}`).width > right - left) {
          c.fillText(row, left, y);
          y += leading;
          row = word;
        } else row = row ? `${row} ${word}` : word;
      }
      c.fillText(row, left, y);
      y += leading + 34 * print;
      if (y > height - 60) break;
    }
  });

function flangeGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape().absarc(0, 0, 1, 0, Math.PI * 2, false);
  for (let i = 0; i < 3; i++) {
    const middle = (i / 3) * Math.PI * 2 + Math.PI / 2;
    const [inner, outer, half, innerHalf] = [0.42, 0.84, 0.36, 0.26];
    const window = new THREE.Path();
    window.absarc(0, 0, outer, middle - half, middle + half, false);
    window.absarc(0, 0, inner, middle + innerHalf, middle - innerHalf, true);
    window.closePath();
    shape.holes.push(window);
  }
  shape.holes.push(new THREE.Path().absarc(0, 0, 0.1, 0, Math.PI * 2, true));
  return new THREE.ExtrudeGeometry(shape, {
    depth: 0.012, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.008, bevelSegments: 3, curveSegments: 72,
  });
}

export function createDeck(canvas: HTMLCanvasElement, { still, onReady, paper, printSize = 1, minPixelRatio = 1, shot: firstShot }: DeckOptions): Deck {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(Math.max(devicePixelRatio, minPixelRatio), 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  const machine = new THREE.Group();
  scene.add(machine);

  const key = new THREE.DirectionalLight("#fff3e0", 2.6);
  key.position.set(-3.2, 4.6, 5.5);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 9;
  key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -3.4, right: 3.4, top: 3.4, bottom: -3.4, near: 1, far: 14 });
  scene.add(key);

  // Materials
  const grain = brushedMetal();
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  const plateMetal = new THREE.MeshPhysicalMaterial({ color: "#4a5357", metalness: 0.92, roughness: 0.62, roughnessMap: grain, anisotropy: 0.5 });
  const aluminium = new THREE.MeshPhysicalMaterial({ color: "#d3d8da", metalness: 1, roughness: 0.27, anisotropy: 0.35 });
  const turned = turnedMetal();
  // The flange is one unit in radius, and its texture coordinates are its positions
  turned.repeat.set(0.5, 0.5);
  turned.offset.set(0.5, 0.5);
  const reelMetal = new THREE.MeshPhysicalMaterial({ color: "#cfd4d6", metalness: 1, roughness: 0.34, anisotropy: 0.92, anisotropyMap: turned });
  const chrome = new THREE.MeshStandardMaterial({ color: "#eef1f2", metalness: 1, roughness: 0.12 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: "#23282b", metalness: 0.75, roughness: 0.42 });
  const rubber = new THREE.MeshStandardMaterial({ color: "#15181a", roughness: 0.85 });
  const keycap = new THREE.MeshPhysicalMaterial({ color: "#c9cfd0", roughness: 0.45, metalness: 0.05, clearcoat: 0.4 });
  const tapeMaterial = new THREE.MeshPhysicalMaterial({ color: "#5a392a", roughness: 0.3, metalness: 0.15, clearcoat: 0.5, side: THREE.DoubleSide });
  const walnut = new THREE.MeshPhysicalMaterial({ color: "#8a7362", roughness: 1, clearcoat: 0.25, clearcoatRoughness: 0.4 });

  const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  /** A cylinder that stands on the face of the machine. */
  const post = (radius: number, height: number, segments = 48) => new THREE.CylinderGeometry(radius, radius, height, segments).rotateX(Math.PI / 2);

  // Case and face
  add(machine, new RoundedBoxGeometry(4.75, 3.65, 0.78, 5, 0.09), walnut);
  add(machine, new RoundedBoxGeometry(4.42, 3.32, 0.08, 4, 0.035), plateMetal, 0, 0, 0.39);
  for (const x of [-2.08, 2.08]) for (const y of [-1.53, 1.53]) {
    add(machine, post(0.042, 0.02, 24), chrome, x, y, 0.437);
    const slot = add(machine, new THREE.BoxGeometry(0.062, 0.01, 0.006), rubber, x, y, 0.447);
    slot.rotation.z = x * 1.7 + y;
  }

  // Reels
  const flange = flangeGeometry();
  const ringTexture = woundTape();
  const packSide = tapeMaterial;
  const packFace = new THREE.MeshPhysicalMaterial({ map: ringTexture, roughness: 0.42, metalness: 0.1, clearcoat: 0.25 });
  const packGeometry = new THREE.CylinderGeometry(1, 1, TAPE_WIDTH, 128).rotateX(Math.PI / 2);
  const reels = [-REEL_X, REEL_X].map((x) => {
    const reel = new THREE.Group();
    reel.position.set(x, REEL_Y, 0);
    machine.add(reel);
    add(reel, flange, reelMetal, 0, 0, 0.475);
    add(reel, flange, reelMetal, 0, 0, 0.635);
    add(reel, post(0.34, 0.14, 64), darkMetal, 0, 0, TAPE_Z);
    add(reel, post(0.2, 0.05, 64), darkMetal, 0, 0, 0.68);
    add(reel, post(0.075, 0.16, 32), chrome, 0, 0, 0.72);
    for (let i = 0; i < 3; i++) {
      const lobe = add(reel, new RoundedBoxGeometry(0.05, 0.17, 0.05, 3, 0.02), chrome, 0, 0, 0.73);
      lobe.rotation.z = (i / 3) * Math.PI * 2;
      lobe.translateY(0.09);
    }
    const pack = add(reel, packGeometry, [packSide, packFace, packFace], 0, 0, TAPE_Z);
    return { reel, pack };
  });

  // Tape path: guides, heads, capstan and pinch roller
  const guides = [-GUIDE.x, GUIDE.x].map((x) => {
    add(machine, post(GUIDE.r + 0.05, 0.02), chrome, x, GUIDE.y, 0.645);
    add(machine, post(GUIDE.r + 0.05, 0.02), chrome, x, GUIDE.y, 0.485);
    return add(machine, post(GUIDE.r, 0.2), chrome, x, GUIDE.y, 0.55);
  });
  const lineY = GUIDE.y - GUIDE.r;
  add(machine, new RoundedBoxGeometry(1.62, 0.42, 0.3, 5, 0.05), darkMetal, -0.12, lineY + 0.29, 0.56);
  add(machine, new RoundedBoxGeometry(1.5, 0.3, 0.02, 3, 0.008), aluminium, -0.12, lineY + 0.29, 0.715);
  for (const x of [-0.62, -0.12, 0.38]) add(machine, new RoundedBoxGeometry(0.24, 0.16, 0.17, 4, 0.04), chrome, x, lineY + 0.082, 0.56);
  const capstan = add(machine, post(0.035, 0.28, 32), chrome, 1.02, lineY + 0.036, 0.57);
  const pinch = add(machine, post(0.13, 0.15), rubber, 1.02, lineY - 0.133, 0.56);
  add(machine, post(0.05, 0.19, 32), chrome, 1.02, lineY - 0.133, 0.56);

  // The visible tape is one ribbon, reshaped as the reels fill and empty
  const ARC = 10;
  const RIBBON = 2 * (ARC + 2);
  const ribbonGeometry = new THREE.BufferGeometry();
  ribbonGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(RIBBON * 6), 3));
  ribbonGeometry.setIndex(Array.from({ length: RIBBON - 1 }, (_, i) => [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2]).flat());
  const ribbon = add(machine, ribbonGeometry, tapeMaterial);
  ribbon.frustumCulled = false;

  function threadTape(left: number, right: number): void {
    const points: [number, number][] = [];
    const side = (sign: -1 | 1, radius: number): [number, number][] => {
      // The line that touches the outer side of both the wound tape and the guide
      const [dx, dy] = [sign * (GUIDE.x - REEL_X), GUIDE.y - REEL_Y];
      const distance = Math.hypot(dx, dy);
      const [ux, uy] = [dx / distance, dy / distance];
      const along = (radius - GUIDE.r) / distance;
      const across = Math.sqrt(1 - along * along);
      const [nx, ny] = [ux * along - sign * uy * across, uy * along + sign * ux * across];
      const path: [number, number][] = [[sign * REEL_X + nx * radius, REEL_Y + ny * radius]];
      const from = Math.atan2(ny, nx);
      const down = -Math.PI / 2;
      const turn = Math.atan2(Math.sin(down - from), Math.cos(down - from));
      for (let i = 0; i <= ARC; i++) {
        const angle = from + (turn * i) / ARC;
        path.push([sign * GUIDE.x + Math.cos(angle) * GUIDE.r, GUIDE.y + Math.sin(angle) * GUIDE.r]);
      }
      return path;
    };
    points.push(...side(-1, left), ...side(1, right).reverse());
    const position = ribbonGeometry.getAttribute("position") as THREE.BufferAttribute;
    points.forEach(([x, y], i) => {
      position.setXYZ(i * 2, x, y, TAPE_Z - TAPE_WIDTH / 2);
      position.setXYZ(i * 2 + 1, x, y, TAPE_Z + TAPE_WIDTH / 2);
    });
    position.needsUpdate = true;
    ribbonGeometry.computeVertexNormals();
  }

  // Meter
  const meter = new THREE.Group();
  meter.position.set(-1.2, -1.23, 0.43);
  machine.add(meter);
  add(meter, new RoundedBoxGeometry(1.36, 0.62, 0.1, 4, 0.04), darkMetal, 0, 0, 0.03);
  const faceTexture = meterFace();
  const faceMaterial = new THREE.MeshStandardMaterial({ map: faceTexture, emissiveMap: faceTexture, emissive: "#ffffff", emissiveIntensity: 0.22, roughness: 0.8 });
  add(meter, new THREE.PlaneGeometry(1.2, 0.525), faceMaterial, 0, 0, 0.083);
  const needle = new THREE.Group();
  needle.position.set(0, -0.394, 0.094);
  meter.add(needle);
  // Only the part of the needle above the lower edge of the window
  add(needle, new THREE.BoxGeometry(0.009, 0.36, 0.004), rubber, 0, 0.345, 0);
  add(meter, new RoundedBoxGeometry(1.36, 0.075, 0.03, 3, 0.012), darkMetal, 0, -0.275, 0.1);
  const glass = new THREE.MeshPhysicalMaterial({ color: "#ffffff", transparent: true, opacity: 0.1, roughness: 0.04, metalness: 0, clearcoat: 1 });
  add(meter, new THREE.PlaneGeometry(1.2, 0.525), glass, 0, 0, 0.112).castShadow = false;

  // Keys, with a lamp that is lit while the machine runs
  const keys = [0.42, 0.8, 1.18, 1.56].map((x) => add(machine, new RoundedBoxGeometry(0.32, 0.3, 0.12, 4, 0.03), keycap, x, -1.26, 0.48));
  const lampMaterial = new THREE.MeshStandardMaterial({ color: "#6b5834", emissive: LAMP, emissiveIntensity: 0, roughness: 0.35 });
  add(machine, new RoundedBoxGeometry(0.16, 0.035, 0.02, 3, 0.008), lampMaterial, 0.42, -1.045, 0.44);

  // Paper: it rises out of a slot on top of the case, and bends back a little under its own weight
  const PAPER_ROWS = 48;
  const paperGeometry = paper ? new THREE.PlaneGeometry(PAPER.width, 1, 1, PAPER_ROWS) : null;
  if (paper && paperGeometry) {
    add(machine, new RoundedBoxGeometry(PAPER.width + 0.34, 0.12, 0.34, 4, 0.03), darkMetal, 0, 1.86, PAPER.z);
    add(machine, new RoundedBoxGeometry(PAPER.width + 0.12, 0.05, 0.03, 3, 0.008), aluminium, 0, 1.94, PAPER.z + 0.07);
    const sheet = new THREE.MeshStandardMaterial({ map: printedPaper(paper, printSize), roughness: 0.92, side: THREE.DoubleSide });
    add(machine, paperGeometry, sheet).frustumCulled = false;
    Object.assign(key.shadow.camera, { top: 6.2, bottom: -5, left: -5, right: 7, far: 20 });
  }

  function feedPaper(share: number): void {
    if (!paperGeometry) return;
    const position = paperGeometry.getAttribute("position") as THREE.BufferAttribute;
    const uv = paperGeometry.getAttribute("uv") as THREE.BufferAttribute;
    const out = 0.12 + (PAPER.length - 0.12) * share;
    let [y, z] = [PAPER.bottom, PAPER.z];
    // Rows of a plane start at the top, and the paper is built from the slot upwards
    for (let i = PAPER_ROWS; i >= 0; i--) {
      const from = 1 - i / PAPER_ROWS;
      const lean = -0.05 - 0.42 * (from * out / PAPER.length) ** 2;
      if (i < PAPER_ROWS) {
        y += (Math.cos(lean) * out) / PAPER_ROWS;
        z += (Math.sin(lean) * out) / PAPER_ROWS;
      }
      for (const side of [0, 1]) {
        const index = i * 2 + side;
        position.setXYZ(index, (side - 0.5) * PAPER.width, y, z);
        uv.setXY(index, side, 1 - ((1 - from) * out) / PAPER.length);
      }
    }
    position.needsUpdate = uv.needsUpdate = true;
    paperGeometry.computeVertexNormals();
  }

  // Contact with the surface it stands on
  const floorMaterial = new THREE.ShadowMaterial({ opacity: 0.3 });
  const floor = add(scene, new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2), floorMaterial, 0, -1.86, 0);
  floor.castShadow = false;

  // What is shown now. GSAP moves these towards the state
  const shown = { share: 0, needle: 0, speed: 0, lamp: 0, yaw: -0.62, pitch: 0.2, x: 0, y: 0, light: 0 };
  let dirty = true;
  let ready = false;
  let visible = true;
  let last: DeckState | null = null;
  let shot = firstShot ?? null;
  let wound = 0;
  let fit = 9;
  const size = { width: 1, height: 1 };
  const target = new THREE.Vector3();
  const touch = () => { dirty = true; };

  function set(state: DeckState): void {
    if (last && last.running === state.running && last.progress === state.progress) return;
    const first = last === null;
    last = state;
    const share = state.running ? (state.progress ?? 0) : 0;
    const duration = still || first ? 0 : 1.1;
    gsap.to(shown, { share, needle: share, duration, ease: "power2.out", overwrite: "auto", onUpdate: touch, onComplete: touch });
    gsap.to(shown, { speed: state.running && !still ? 1 : 0, lamp: state.running ? 1 : 0, duration: still ? 0 : 1.4, ease: "power2.inOut", overwrite: "auto", onUpdate: touch, onComplete: touch });
    gsap.to(keys[0]!.position, { z: state.running ? 0.45 : 0.48, duration: still ? 0 : 0.18, onUpdate: touch, onComplete: touch });
  }

  function aim({ x, y, zoom: wanted, shiftX, shiftY }: Shot): void {
    // Next to words there is less room for the machine, so it is smaller in a squarer window
    const zoom = shiftX ? wanted * Math.min(1, size.width / size.height / 1.6) : wanted;
    machine.updateMatrixWorld();
    target.set(x, y, 0.4).applyMatrix4(machine.matrixWorld);
    camera.position.set(target.x, target.y + 0.8 / zoom, target.z + fit / zoom);
    camera.lookAt(target);
    camera.setViewOffset(size.width, size.height, -shiftX * size.width, -shiftY * size.height, size.width, size.height);
  }

  function tick(_time: number, deltaMs: number): void {
    if (!ready || !visible || document.hidden) return;
    if (!dirty && shown.speed < 0.001) return;
    dirty = false;
    if (shot) shown.share = shown.needle = shot.share;
    const delta = Math.min(deltaMs, 50) / 1000;
    const [left, right] = [packRadius(1 - shown.share), packRadius(shown.share)];
    // Tape moves at one speed everywhere, so a fuller reel turns more slowly
    const travel = shown.speed * delta * 1.15 + (shown.share - wound) * (shot ? TAPE_LENGTH : 0);
    wound = shown.share;
    reels[0]!.reel.rotation.z += travel / left;
    reels[1]!.reel.rotation.z += travel / right;
    guides[0]!.rotation.z += travel / GUIDE.r;
    guides[1]!.rotation.z += travel / GUIDE.r;
    capstan.rotation.z -= travel / 0.035;
    pinch.rotation.z += travel / 0.13;
    reels[0]!.pack.scale.set(left, left, 1);
    reels[1]!.pack.scale.set(right, right, 1);
    threadTape(left, right);
    needle.rotation.z = NEEDLE_SWING * (1 - 2 * shown.needle);
    faceMaterial.emissiveIntensity = 0.16 + shown.lamp * 0.4;
    lampMaterial.emissiveIntensity = shown.lamp * 2.4;
    key.intensity = 2.6 * shown.light;
    scene.environmentIntensity = 0.85 * shown.light;
    if (shot) {
      const near = Math.max(0, 1.6 - shot.zoom);
      machine.rotation.set(shot.pitch + shown.y * 0.04 * near, shot.yaw + (shown.yaw + 0.36) + shown.x * 0.09 * near, 0);
      feedPaper(shot.share);
      aim(shot);
    } else machine.rotation.set(-0.1 + shown.y * 0.05, shown.yaw + shown.x * 0.09, 0);
    renderer.render(scene, camera);
  }

  const manager = new THREE.LoadingManager();
  let disposed = false;
  let environment: THREE.DataTexture | null = null;
  const wood = (file: string, color: boolean) => {
    const texture = new THREE.TextureLoader(manager).load(file);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 8;
    if (color) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  walnut.map = wood(walnutColor, true);
  walnut.roughnessMap = wood(walnutRoughness, false);
  new HDRLoader(manager).load(studioLight, (texture) => {
    texture.mapping = THREE.EquirectangularReflectionMapping;
    environment = texture;
    scene.environment = texture;
    scene.environmentRotation.y = 0.9;
  });
  const begin = () => {
    if (disposed) return;
    ready = true;
    onReady();
    // The one opening move: the lights come up as the machine turns to face you
    gsap.to(shown, { light: 1, yaw: -0.36, duration: still ? 0 : 1.8, ease: "power3.out", onUpdate: touch, onComplete: touch });
  };
  // Compiled beside the page where the browser can do that, so the first picture does not hold it up
  manager.onLoad = () => { if (!disposed) void renderer.compileAsync(scene, camera).then(begin, begin); };
  gsap.ticker.add(tick);

  return {
    set,
    direct(next) {
      shot = next;
      touch();
    },
    setVisible(next) {
      visible = next;
      touch();
    },
    point(x, y) {
      if (!still) gsap.to(shown, { x, y, duration: 1.2, ease: "power2.out", overwrite: "auto", onUpdate: touch });
    },
    resize(width, height) {
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      // Far enough away to fit the whole machine in the shape of the canvas
      const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const distance = Math.max(2.25 / half, 2.75 / (half * camera.aspect));
      fit = distance;
      Object.assign(size, { width, height });
      camera.position.set(0, 0.75, distance + 0.5);
      camera.lookAt(0, -0.05, 0);
      camera.updateProjectionMatrix();
      touch();
    },
    dispose() {
      disposed = true;
      gsap.ticker.remove(tick);
      gsap.killTweensOf([shown, keys[0]!.position]);
      const materials = new Set<THREE.Material>();
      scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        for (const material of [object.material].flat()) materials.add(material);
      });
      for (const material of materials) {
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
        material.dispose();
      }
      environment?.dispose();
      key.shadow.dispose();
      renderer.dispose();
    },
  };
}
