import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  entryFloor,
  floorAt,
  floorHeightAt,
  floorOfUnit,
  groundHeight,
  needsLift,
  OFF_TRAIL_M,
  trailStatus,
  unitMeshName,
  unitsOnFloor,
  type Pt,
  type Site,
  type SiteBuilding,
  type SiteGuidePlan,
} from '../utils/siteRoute';

type Props = {
  site: Site;
  /** The complex's GLB, built in Blender by scripts/<complex>/build_model.py */
  model: ArrayBuffer;
  plan: SiteGuidePlan | null;
  /** Step of plan.steps to frame; null shows the whole route */
  stepIndex: number | null;
  /** The driver's live GPS spot in layout pixels, shown as a blue dot; null hides it. Off the
   * trail, a red dashed line joins the dot to the nearest point of the trail. */
  you?: Pt | null;
};

type Frame = { pos: THREE.Vector3; target: THREE.Vector3 };

const ROUTE_Y = 0.35;
const COLOR_ROUTE = 0x2f7dff;
const COLOR_LEG = 0xff7a1a;
const COLOR_UNIT = 0xff7a1a;
const COLOR_STACK = 0xffe2a8;
const COLOR_YOU = 0x0b4ea2;
const COLOR_OFF = 0xd8232a;

/**
 * Camera spot that keeps every point on screen, looking along `viewDir` (from the camera towards
 * the points), for the camera's current field of view and screen shape.
 */
const fitFrame = (camera: THREE.PerspectiveCamera, points: THREE.Vector3[], viewDir: THREE.Vector3, margin: number): Frame => {
  const dir = viewDir.clone().normalize();
  const flat = new THREE.Vector3(dir.x, 0, dir.z);
  if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1);
  flat.normalize();
  const right = new THREE.Vector3().crossVectors(flat, new THREE.Vector3(0, 1, 0)).normalize();
  const box = new THREE.Box3().setFromPoints(points);
  const target = box.getCenter(new THREE.Vector3());
  // Half extents across the screen (right) and into it (flat), in metres
  let halfW = 0;
  let halfD = 0;
  for (const p of points) {
    const v = p.clone().sub(target);
    halfW = Math.max(halfW, Math.abs(v.dot(right)));
    halfD = Math.max(halfD, Math.abs(v.dot(flat)));
  }
  halfW += margin;
  halfD += margin;
  const elevation = Math.asin(Math.min(1, -dir.y));
  const vFov = (camera.fov * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
  const distance =
    Math.max(halfW / Math.tan(hFov / 2), (halfD * Math.sin(elevation)) / Math.tan(vFov / 2)) +
    halfD * Math.cos(elevation) * 0.5;
  return { target, pos: target.clone().addScaledVector(dir, -distance) };
};

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** A route polyline in 3D, with lookup by distance along it. */
class Polyline {
  points: THREE.Vector3[];
  cumulative: number[] = [0];
  constructor(points: THREE.Vector3[]) {
    this.points = points;
    for (let i = 1; i < points.length; i++) {
      this.cumulative.push(this.cumulative[i - 1] + points[i].distanceTo(points[i - 1]));
    }
  }
  get length() {
    return this.cumulative[this.cumulative.length - 1];
  }
  at(d: number): { point: THREE.Vector3; dir: THREE.Vector3 } {
    const p = this.points;
    let i = 1;
    while (i < p.length - 1 && this.cumulative[i] < d) i++;
    const a = p[i - 1];
    const b = p[i];
    const seg = this.cumulative[i] - this.cumulative[i - 1] || 1;
    const t = Math.min(1, Math.max(0, (d - this.cumulative[i - 1]) / seg));
    return { point: a.clone().lerp(b, t), dir: b.clone().sub(a).normalize() };
  }
}

/** Every mesh of an object: one with several materials loads as a group. */
const meshesOf = (o: THREE.Object3D | undefined) => {
  const out: THREE.Mesh[] = [];
  o?.traverse((m) => {
    if ((m as THREE.Mesh).isMesh) out.push(m as THREE.Mesh);
  });
  return out;
};

/** One mesh per material for a whole building, which a phone draws far faster than 70 parts. */
const joinParts = (part: THREE.Object3D) => {
  const byMaterial = new Map<THREE.Material, THREE.BufferGeometry[]>();
  part.updateMatrixWorld(true);
  for (const mesh of meshesOf(part)) {
    const material = mesh.material as THREE.Material;
    const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    if (!(material as THREE.MeshStandardMaterial).map) geometry.deleteAttribute('uv');
    byMaterial.set(material, [...(byMaterial.get(material) ?? []), geometry]);
  }
  const joined = new THREE.Group();
  for (const [material, geometries] of byMaterial) {
    const geometry = mergeGeometries(geometries);
    geometries.forEach((g) => g.dispose());
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    joined.add(mesh);
  }
  return joined;
};

/** A unit number lying flat, readable from above with the hill at the top. */
const numberPlate = (text: string, width: number, strong: boolean) => {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = strong ? '#111111' : '#ffffff';
  ctx.fillRect(0, 0, 192, 96);
  ctx.fillStyle = strong ? '#ffc800' : '#16181a';
  ctx.font = 'bold 88px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 96, 52, 180);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const plate = new THREE.Mesh(
    new THREE.PlaneGeometry(width, width / 2),
    new THREE.MeshBasicMaterial({ map: texture, depthTest: false, transparent: true })
  );
  plate.rotation.x = -Math.PI / 2;
  plate.renderOrder = strong ? 8 : 7;
  return plate;
};

/** Which way along the layout's x axis a tower's number faces: down the open courtyard. */
const towerFront = (b: SiteBuilding) => Math.sign(b.label[0] - (b.stair[0] + b.stair[2]) / 2);

const tube = (points: THREE.Vector3[], radius: number, color: number, opacity: number) => {
  const path = new THREE.CurvePath<THREE.Vector3>();
  for (let i = 1; i < points.length; i++) path.add(new THREE.LineCurve3(points[i - 1], points[i]));
  const geometry = new THREE.TubeGeometry(path, Math.min(1500, Math.max(8, points.length * 12)), radius, 8, false);
  const material = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.45,
    transparent: opacity < 1,
    opacity,
  });
  return new THREE.Mesh(geometry, material);
};

export default function Site3DView({ site, model, plan, stepIndex, you = null }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const compassRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const youRef = useRef<Pt | null>(you);
  youRef.current = you;

  // Everything the effects below share. Lives for the life of the component.
  const world = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    byName: Map<string, THREE.Object3D>;
    /** Buildings by id: the joined mesh normally shown, and the separate parts */
    buildings: Map<string, { joined: THREE.Group; parts: THREE.Object3D }>;
    routeGroup: THREE.Group;
    arrows: THREE.Mesh[];
    arrowLine: Polyline | null;
    marker: THREE.Mesh;
    markerBaseY: number;
    youDot: THREE.Group;
    offLine: THREE.Group;
    tween: { from: Frame; to: Frame; start: number; ms: number } | null;
    restore: Array<() => void>;
  } | null>(null);

  /** Layout point to 3D, `y` metres above the ground there. */
  const toVec = (p: Pt, y = ROUTE_Y) =>
    new THREE.Vector3(
      (p[0] - site.origin[0]) * site.scale,
      groundHeight(site, p) + y,
      (p[1] - site.origin[1]) * site.scale
    );
  /** The trail laid over slopes and stairs, with a point about every metre. */
  const drape = (path: Pt[]) => {
    if (!site.heights) return path.map((p) => toVec(p));
    const out = [toVec(path[0])];
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]];
      const n = Math.max(1, Math.ceil((Math.hypot(b[0] - a[0], b[1] - a[1]) * site.scale) / 1.2));
      for (let k = 1; k <= n; k++) out.push(toVec([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]));
    }
    return out;
  };
  /** Size of the site against Burbank, which the light and view distances were set for. */
  const size = Math.max(1, ((site.walkArea[2] - site.walkArea[0]) * site.scale) / 140);

  // ------------------------------------------------------------ scene, model, render loop
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setFailed('This phone cannot show the 3D view.');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xcfe6f7);
    scene.fog = new THREE.Fog(0xcfe6f7, 260 * size, 520 * size);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6a8a5a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(-60 * size, 120 * size, 40 * size);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, {
      left: -100 * size,
      right: 100 * size,
      top: 90 * size,
      bottom: -90 * size,
      near: 10,
      far: 300 * size,
    });
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1200);
    camera.position.set(0, 160, 120);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.minDistance = 8;
    controls.maxDistance = 400 * Math.min(size, 1.6);

    const routeGroup = new THREE.Group();
    scene.add(routeGroup);
    const marker = new THREE.Mesh(
      new THREE.ConeGeometry(1.1, 2.6, 16),
      new THREE.MeshStandardMaterial({ color: COLOR_UNIT, emissive: COLOR_UNIT, emissiveIntensity: 0.5 })
    );
    marker.rotation.x = Math.PI; // point down
    marker.visible = false;
    scene.add(marker);

    // "You are here": a blue dot with a pale ring, like a map app
    const youDot = new THREE.Group();
    const youMat = new THREE.MeshStandardMaterial({ color: COLOR_YOU, emissive: COLOR_YOU, emissiveIntensity: 0.5 });
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.9, 20, 12), youMat);
    dot.position.y = 0.9;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.4, 2.6, 32),
      new THREE.MeshBasicMaterial({ color: COLOR_YOU, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.12;
    ring.name = 'you-ring';
    // GPS can put the driver against a wall or under a roof: the dot draws over buildings anyway,
    // with a short stem so it reads as standing on the ground
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.12, 4, 8),
      new THREE.MeshBasicMaterial({ color: COLOR_YOU, depthTest: false, transparent: true, opacity: 0.8 })
    );
    stem.position.y = 2;
    dot.position.y = 4.4;
    youMat.depthTest = false;
    youMat.transparent = true;
    (ring.material as THREE.MeshBasicMaterial).depthTest = false;
    for (const m of [dot, ring, stem]) m.renderOrder = 10;
    youDot.add(dot, ring, stem);
    youDot.visible = false;
    scene.add(youDot);

    // Off the trail: a red dashed line from the dot back to the trail, drawn over buildings
    const offLine = new THREE.Group();
    scene.add(offLine);

    const byName = new Map<string, THREE.Object3D>();
    const buildings = new Map<string, { joined: THREE.Group; parts: THREE.Object3D }>();
    let disposed = false;
    setReady(false);
    world.current = {
      scene,
      camera,
      controls,
      byName,
      buildings,
      routeGroup,
      arrows: [],
      arrowLine: null,
      marker,
      markerBaseY: 0,
      youDot,
      offLine,
      tween: null,
      restore: [],
    };

    new GLTFLoader().parse(
      model.slice(0),
      '',
      (gltf) => {
        // The view closed while the model was loading
        if (disposed) return;
        gltf.scene.traverse((o) => {
          if (o.name) byName.set(o.name, o);
          if ((o as THREE.Mesh).isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
          }
        });
        // Walk-through roofs (the Rec Room) are see-through, so the route under them shows
        for (const so of site.solids) {
          if (!so.passThrough) continue;
          const roof = byName.get(`roof_${so.id}`) as THREE.Mesh | undefined;
          if (!roof?.isMesh) continue;
          const glass = (roof.material as THREE.MeshStandardMaterial).clone();
          glass.transparent = true;
          glass.opacity = 0.35;
          glass.depthWrite = false;
          roof.material = glass;
        }
        const groups = site.buildings?.map((b) => b.id) ?? [...new Set(site.stacks.flatMap((s) => s.cluster ?? []))];
        for (const id of groups) {
          const parts = byName.get(`detail_${id}`);
          if (!parts) continue;
          const joined = joinParts(parts);
          parts.visible = false;
          gltf.scene.add(joined);
          buildings.set(id, { joined, parts });
        }
        // Hundreds of trees and palms share a few shapes in the file; on screen they are one piece
        const plants = new THREE.Group();
        for (const o of [...gltf.scene.children]) if (/^(tree|palm|car)_/.test(o.name)) plants.add(o);
        if (plants.children.length) {
          const green = joinParts(plants);
          for (const mesh of meshesOf(green)) {
            // Round, soft tree crowns; everything else in the model stays flat shaded
            const material = mesh.material as THREE.MeshStandardMaterial;
            if (!/^Leaves/.test(material.name)) continue;
            mesh.geometry.computeVertexNormals();
            mesh.material = material.clone();
            (mesh.material as THREE.MeshStandardMaterial).flatShading = false;
          }
          gltf.scene.add(green);
        }
        scene.add(gltf.scene);
        setReady(true);
      },
      () => {
        if (!disposed) setFailed('The 3D model could not be read.');
      }
    );

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    let frame = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const w = world.current;
      if (!w) return;
      if (w.tween) {
        const t = Math.min(1, (now - w.tween.start) / w.tween.ms);
        const k = easeInOut(t);
        camera.position.lerpVectors(w.tween.from.pos, w.tween.to.pos, k);
        controls.target.lerpVectors(w.tween.from.target, w.tween.to.target, k);
        if (t >= 1) w.tween = null;
      }
      controls.update();
      // Arrows creep along the route so the way to go is obvious
      if (w.arrowLine && w.arrows.length) {
        const spacing = w.arrowLine.length / w.arrows.length;
        const offset = ((now / 1000) * 4) % spacing;
        w.arrows.forEach((a, i) => {
          const { point, dir } = w.arrowLine!.at(offset + i * spacing);
          a.position.copy(point).setY(point.y + 0.25);
          a.rotation.set(-Math.asin(dir.y), Math.atan2(dir.x, dir.z), 0, 'YXZ');
        });
      }
      if (w.marker.visible) w.marker.position.y = w.markerBaseY + Math.sin(now / 300) * 0.5;
      if (w.youDot.visible) {
        const k = 1 + ((now / 1200) % 1) * 0.8;
        w.youDot.children[1].scale.set(k, k, k);
      }
      if (compassRef.current) {
        compassRef.current.style.transform = `rotate(${(controls.getAzimuthalAngle() * 180) / Math.PI - (site.upBearing ?? 0)}deg)`;
      }
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m.dispose());
      });
      renderer.dispose();
      renderer.domElement.remove();
      world.current = null;
    };
  }, [model]);

  // ------------------------------------------------------------ route line and arrows
  useEffect(() => {
    const w = world.current;
    if (!w || !ready) return;
    w.routeGroup.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) mesh.geometry.dispose();
    });
    w.routeGroup.clear();
    w.arrows = [];
    w.arrowLine = null;
    if (!plan) return;
    const step = stepIndex !== null ? plan.steps[stepIndex] : null;

    const addArrows = (points: THREE.Vector3[], overlay = false) => {
      const line = new Polyline(points);
      const count = Math.max(2, Math.min(24, Math.round(line.length / 6)));
      const geometry = new THREE.ConeGeometry(0.55, 1.4, 3);
      geometry.rotateX(Math.PI / 2); // tip along +z, flat on the ground
      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xffffff,
        emissiveIntensity: 0.6,
        depthTest: !overlay,
        transparent: overlay,
      });
      for (let i = 0; i < count; i++) {
        const arrow = new THREE.Mesh(geometry, material);
        if (overlay) arrow.renderOrder = 7;
        w.routeGroup.add(arrow);
        w.arrows.push(arrow);
      }
      w.arrowLine = line;
    };

    if (step?.floorPath && step.floor !== null) {
      // Upstairs only the way along that floor shows, over the walkways and railings
      const y = floorHeightAt(site, plan.target.building, step.floor) + 0.8;
      const points = step.floorPath.map((p) => toVec(p).setY(y));
      const way = tube(points, 0.4, COLOR_ROUTE, 0.95);
      (way.material as THREE.MeshStandardMaterial).depthTest = false;
      way.renderOrder = 6;
      w.routeGroup.add(way);
      addArrows(points, true);
      return;
    }

    const all = drape(plan.path);
    // One trail for the whole walk, thick enough to follow from above
    w.routeGroup.add(tube(all, 0.55, COLOR_ROUTE, 0.9));
    if (site.buildings) {
      // Tall rows hide parts of the trail, so it also shows faintly through them
      const through = tube(all, 0.5, COLOR_ROUTE, 0.45);
      (through.material as THREE.MeshStandardMaterial).depthTest = false;
      through.renderOrder = 5;
      w.routeGroup.add(through);
    }

    let arrowPts = all;
    if (step && step.kind === 'walk') {
      arrowPts = drape(plan.path.slice(step.from, step.to + 1));
      w.routeGroup.add(tube(arrowPts, 0.5, COLOR_LEG, 1));
    } else if (step) {
      arrowPts = [];
    }

    const startPin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.9, 0.9, 0.4, 20),
      new THREE.MeshStandardMaterial({ color: 0x2bb24c, emissive: 0x2bb24c, emissiveIntensity: 0.4 })
    );
    startPin.position.copy(all[0]).setY(all[0].y - 0.05);
    w.routeGroup.add(startPin);

    if (arrowPts.length >= 2) addArrows(arrowPts);
  }, [plan, stepIndex, ready]);

  // ------------------------------------------------------------ highlight the unit, cut floors, move the camera
  useEffect(() => {
    const w = world.current;
    if (!w || !ready) return;
    w.restore.forEach((undo) => undo());
    w.restore = [];
    w.marker.visible = false;

    const step = plan && stepIndex !== null ? plan.steps[stepIndex] : null;
    const target = plan?.target ?? null;
    const H = site.floorHeight;
    const base = target?.building?.base ?? 0;
    // Upstairs units of Avalon are reached by the building's tower, so those steps look at it
    const viaTower = !!target?.building && !!plan && needsLift(target, floorOfUnit(target, plan.unit));

    if (plan && target) {
      const cutFloor = step?.floor ?? null;
      // The models have no normals (they are much smaller without them), so they are flat shaded
      const flatShading = true;
      const highlight = new THREE.MeshStandardMaterial({ color: COLOR_UNIT, emissive: COLOR_UNIT, emissiveIntensity: 0.35, flatShading });
      const tint = new THREE.MeshStandardMaterial({ color: COLOR_STACK, emissive: COLOR_STACK, emissiveIntensity: 0.15, flatShading });
      const ghost = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, depthWrite: false, flatShading });
      // Floor 1 of Buildings 9 and 12 lies below the courtyard: show it through the paving
      if (target.building && cutFloor !== null && cutFloor < entryFloor(target.building)) {
        for (const m of [highlight, tint]) {
          m.depthTest = false;
          m.transparent = true;
          m.opacity = 0.85;
        }
      }
      w.restore.push(() => [highlight, tint, ghost].forEach((m) => m.dispose()));
      const paint = (o: THREE.Object3D | undefined, material: THREE.Material) => {
        for (const mesh of meshesOf(o)) {
          const original = mesh.material;
          mesh.material = material;
          w.restore.push(() => {
            mesh.material = original;
          });
        }
      };
      const hide = (o: THREE.Object3D | undefined) => {
        if (!o) return;
        o.visible = false;
        w.restore.push(() => {
          o.visible = true;
        });
      };
      // The destination building shows in parts, the others in one piece
      const group = target.building?.id ?? target.cluster;
      const own = group ? w.buildings.get(group) : undefined;
      if (own) {
        own.joined.visible = false;
        own.parts.visible = true;
        w.restore.push(() => {
          own.joined.visible = true;
          own.parts.visible = false;
        });
      }
      target.units.forEach((unit, i) => {
        paint(
          w.byName.get(unitMeshName(target, unit)),
          cutFloor !== null && floorAt(target, i) > cutFloor
            ? ghost
            : plan.unit === null || plan.unit === unit
              ? highlight
              : tint
        );
      });
      if (target.building && step?.kind === 'floor') {
        // Cut the whole building open at this floor, with the number on each unit of it
        for (const s of site.stacks) {
          if (s.building !== target.building.id) continue;
          hide(w.byName.get(`label_${s.id}`));
          hide(w.byName.get(`roof_${s.id}`));
          s.units.forEach((u, i) => {
            if ((s.unitFloors?.[i] ?? i + 1) > step.floor!) hide(w.byName.get(unitMeshName(s, u)));
          });
        }
        const plates = new THREE.Group();
        for (const u of unitsOnFloor(site, target.building.id, step.floor!)) {
          const mesh = w.byName.get(unitMeshName(target, u.unit));
          if (!mesh) continue;
          const own = u.unit === plan.unit;
          if (!own) paint(mesh, tint);
          const top = new THREE.Box3().setFromObject(mesh).max.y;
          const [a, b, c, d] = u.rect;
          const plate = numberPlate(String(u.unit), Math.min(own ? 5 : 4.2, (c - a) * site.scale * 0.9), own);
          plate.position.copy(toVec([(a + c) / 2, (b + d) / 2])).setY(top + 0.1);
          plates.add(plate);
        }
        w.scene.add(plates);
        w.restore.push(() => {
          w.scene.remove(plates);
          for (const mesh of meshesOf(plates)) {
            const material = mesh.material as THREE.MeshBasicMaterial;
            material.map?.dispose();
            material.dispose();
            mesh.geometry.dispose();
          }
        });
      } else if (target.building && cutFloor !== null) {
        // Units of other stacks on top of this one (Buildings 9 and 12) open up as well
        const [a, b, c, d] = target.rect;
        for (const s of site.stacks) {
          const [p, q, r, t] = s.rect;
          if (s.building !== target.building.id || s.id === target.id) continue;
          if (Math.min(c, r) - Math.max(a, p) < 2 || Math.min(d, t) - Math.max(b, q) < 2) continue;
          if (!s.units.some((_, i) => (s.unitFloors?.[i] ?? i + 1) > cutFloor)) continue;
          s.units.forEach((u, i) => {
            if ((s.unitFloors?.[i] ?? i + 1) > cutFloor) paint(w.byName.get(unitMeshName(s, u)), ghost);
          });
          hide(w.byName.get(`roof_${s.id}`));
          hide(w.byName.get(`label_${s.id}`));
        }
      }
      // The stairwell of an upstairs unit glows like the unit, so the way up is easy to spot
      const stairs = w.byName.get(`stair_${target.stairOf ?? target.id}`);
      // (Avalon's towers keep their real teal, which is what the driver looks for)
      if (stairs && !target.building && needsLift(target, floorOfUnit(target, plan.unit))) paint(stairs, highlight);
      if (cutFloor !== null && cutFloor < target.floors) {
        hide(w.byName.get(`roof_${target.id}`));
        hide(w.byName.get(`label_${target.id}`));
      }
      const markerFloor = plan.unit !== null ? floorOfUnit(target, plan.unit) : target.floors;
      // Towards the tower while going to it, then over the unit
      const toTower = !!target.building && (!target.units.length || (viaTower && (step?.kind === 'arrive' || step?.kind === 'stairs')));
      const [a, b, c, d] = toTower ? target.building!.stair : target.rect;
      w.marker.position.copy(toVec([(a + c) / 2, (b + d) / 2], 0));
      // Avalon roofs have lofts, and the towers stand above them
      const extra = target.building ? (toTower ? 21 - target.floors * H : cutFloor !== null ? 0 : 3) : 0;
      const floorsUp = (cutFloor !== null && !toTower ? markerFloor : target.floors) - entryFloor(target.building) + 1;
      w.markerBaseY = base + floorsUp * H + 3 + extra;
      w.marker.visible = step?.kind !== 'floor';
      w.marker.scale.setScalar(toTower && step ? 0.35 : 1);
      if (toTower && step) {
        // Seen from the courtyard: just in front of the tower, above its number
        w.marker.position.x += towerFront(target.building!) * 2;
        w.markerBaseY = base + 7.2;
      }
    }

    // Camera framing for this step
    let frame: Frame | null = null;
    if (plan && target) {
      const pts = plan.path.map((p) => toVec(p, 0));
      const [a, b, c, d] = target.rect;
      const centre = toVec([(a + c) / 2, (b + d) / 2], 0);
      if (target.building) centre.y = base;
      if (!step) {
        // Whole route from the south, so north is up like on the map; the driver's dot too
        const extra = youRef.current ? [toVec(youRef.current, 0)] : [];
        frame = fitFrame(w.camera, [...pts, centre, ...extra], new THREE.Vector3(0, -1.1, site.buildings ? -0.5 : -0.8), site.buildings ? 14 : 8);
      } else if (step.floorPath && step.floor !== null) {
        // Nearly straight down on the tower, the unit and the way between them
        const y = floorHeightAt(site, target.building, step.floor) + H;
        const corners: Pt[] = [...step.floorPath, [a, b], [c, d]];
        frame = fitFrame(w.camera, corners.map((p) => toVec(p).setY(y)), new THREE.Vector3(0, -1.1, -0.3), 5);
      } else if (step.kind === 'walk') {
        // Behind the walker, looking the way they go
        const from = pts[step.from];
        const to = pts[step.to];
        const dir = to.clone().sub(from).setY(0).normalize();
        frame = fitFrame(w.camera, [from, to], dir.clone().setY(-1.0), 6);
      } else {
        const floor = step.floor ?? entryFloor(target.building);
        // The stairs step looks at the stairwell when the building has one
        const st =
          step.kind === 'stairs' || (step.kind === 'arrive' && (viaTower || (target.building && !target.units.length)))
            ? (target.building?.stair ?? target.stair)
            : undefined;
        const focus = (st ? toVec([(st[0] + st[2]) / 2, (st[1] + st[3]) / 2], 0) : centre.clone()).setY(floorHeightAt(site, target.building, floor) + H / 2);
        if (st && target.building) {
          // Standing in the courtyard facing the tower and its number, as the driver will see it
          const at = focus.clone().setY(base + 4.6);
          w.tween = {
            from: { pos: w.camera.position.clone(), target: w.controls.target.clone() },
            to: { target: at, pos: at.clone().add(new THREE.Vector3(towerFront(target.building) * 11, 2.6, 0)) },
            start: performance.now(),
            ms: 1100,
          };
          return;
        }
        const end = pts[pts.length - 1];
        const away = end.clone().sub(centre).setY(0);
        // Avalon is always seen from the Ventura side, so roof numbers read the right way up
        if (away.lengthSq() < 0.01 || target.building) away.set(0, 0, 1);
        away.normalize();
        // Avalon's courtyards are narrow, so look in from higher up, over the opposite row
        // Burbank's stairs are in narrow openings, so look steeply down into them
        const [back, above] = target.building ? [24, 38] : st ? [13, 25] : [34, 20];
        frame = { target: focus, pos: focus.clone().addScaledVector(away, back).setY(focus.y + above) };
      }
    } else {
      frame = { target: new THREE.Vector3(0, 0, 0), pos: new THREE.Vector3(0, 170, 125) };
    }
    w.tween = {
      from: { pos: w.camera.position.clone(), target: w.controls.target.clone() },
      to: frame,
      start: performance.now(),
      ms: 1100,
    };
  }, [plan, stepIndex, ready, site]);

  // ------------------------------------------------------------ where the driver is
  useEffect(() => {
    const w = world.current;
    if (!w || !ready) return;
    w.youDot.visible = you !== null;
    w.offLine.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    });
    w.offLine.clear();
    if (!you) return;
    w.youDot.position.copy(toVec(you, 0));
    if (plan && plan.path.length > 1) {
      const status = trailStatus(site, plan.path, you);
      if (status.offMeters > OFF_TRAIL_M) {
        const a = toVec(you, 0.6);
        const b = toVec(status.nearest, 0.6);
        const len = a.distanceTo(b);
        const dashes = Math.max(2, Math.floor(len / 2));
        const material = new THREE.MeshBasicMaterial({ color: COLOR_OFF, depthTest: false, transparent: true });
        for (let i = 0; i < dashes; i++) {
          const dash = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.2, (len / dashes) * 0.6), material);
          dash.position.lerpVectors(a, b, (i + 0.5) / dashes);
          dash.lookAt(b);
          dash.renderOrder = 9;
          w.offLine.add(dash);
        }
      }
    }
  }, [you?.[0], you?.[1], plan, ready]);

  // Dragging the 3D view must not count as a swipe to the next step
  const stop = (e: React.TouchEvent | React.PointerEvent) => e.stopPropagation();

  return (
    <div className="site3d" onTouchStart={stop} onTouchEnd={stop} onTouchMove={stop}>
      <div ref={hostRef} className="site3d-canvas" />
      {!ready && !failed ? <div className="site3d-note">Building the 3D view…</div> : null}
      {failed ? <div className="site3d-note">{failed}</div> : null}
      <div className="site3d-compass" aria-hidden="true">
        <div ref={compassRef} className="site3d-compass-needle">
          N
        </div>
      </div>
    </div>
  );
}
