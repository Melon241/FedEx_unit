import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { OFF_TRAIL_M, trailStatus, type Pt, type Site, type SiteGuidePlan } from '../utils/siteRoute';

type Props = {
  site: Site;
  /** The GLB built by scripts/burbank/build_model.py */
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

const tube = (points: THREE.Vector3[], radius: number, color: number, opacity: number) => {
  const path = new THREE.CurvePath<THREE.Vector3>();
  for (let i = 1; i < points.length; i++) path.add(new THREE.LineCurve3(points[i - 1], points[i]));
  const geometry = new THREE.TubeGeometry(path, Math.max(8, points.length * 12), radius, 8, false);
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

  const toVec = (p: Pt, y = ROUTE_Y) =>
    new THREE.Vector3((p[0] - site.origin[0]) * site.scale, y, (p[1] - site.origin[1]) * site.scale);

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
    scene.fog = new THREE.Fog(0xcfe6f7, 260, 520);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6a8a5a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(-60, 120, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -100, right: 100, top: 90, bottom: -90, near: 10, far: 300 });
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1200);
    camera.position.set(0, 160, 120);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.minDistance = 8;
    controls.maxDistance = 400;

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
    world.current = {
      scene,
      camera,
      controls,
      byName,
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
        scene.add(gltf.scene);
        setReady(true);
      },
      () => setFailed('The 3D model could not be read.')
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
          a.position.copy(point).setY(ROUTE_Y + 0.25);
          a.rotation.set(0, Math.atan2(dir.x, dir.z), 0);
        });
      }
      if (w.marker.visible) w.marker.position.y = w.markerBaseY + Math.sin(now / 300) * 0.5;
      if (w.youDot.visible) {
        const k = 1 + ((now / 1200) % 1) * 0.8;
        w.youDot.children[1].scale.set(k, k, k);
      }
      if (compassRef.current) {
        compassRef.current.style.transform = `rotate(${(controls.getAzimuthalAngle() * 180) / Math.PI}deg)`;
      }
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(tick);

    return () => {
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

    const all = plan.path.map((p) => toVec(p));
    // One trail for the whole walk, thick enough to follow from above
    w.routeGroup.add(tube(all, 0.55, COLOR_ROUTE, 0.9));

    const step = stepIndex !== null ? plan.steps[stepIndex] : null;
    let arrowPts = all;
    if (step && step.kind === 'walk') {
      arrowPts = all.slice(step.from, step.to + 1);
      w.routeGroup.add(tube(arrowPts, 0.5, COLOR_LEG, 1));
    } else if (step) {
      arrowPts = [];
    }

    const startPin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.9, 0.9, 0.4, 20),
      new THREE.MeshStandardMaterial({ color: 0x2bb24c, emissive: 0x2bb24c, emissiveIntensity: 0.4 })
    );
    startPin.position.copy(all[0]).setY(0.3);
    w.routeGroup.add(startPin);

    if (arrowPts.length >= 2) {
      const line = new Polyline(arrowPts);
      const count = Math.max(2, Math.min(24, Math.round(line.length / 6)));
      const geometry = new THREE.ConeGeometry(0.55, 1.4, 3);
      geometry.rotateX(Math.PI / 2); // tip along +z, flat on the ground
      const material = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.6 });
      for (let i = 0; i < count; i++) {
        const arrow = new THREE.Mesh(geometry, material);
        w.routeGroup.add(arrow);
        w.arrows.push(arrow);
      }
      w.arrowLine = line;
    }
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

    if (plan && target) {
      const cutFloor = step?.floor ?? null;
      const highlight = new THREE.MeshStandardMaterial({ color: COLOR_UNIT, emissive: COLOR_UNIT, emissiveIntensity: 0.35 });
      const tint = new THREE.MeshStandardMaterial({ color: COLOR_STACK, emissive: COLOR_STACK, emissiveIntensity: 0.15 });
      const ghost = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, depthWrite: false });
      w.restore.push(() => [highlight, tint, ghost].forEach((m) => m.dispose()));
      target.units.forEach((unit, i) => {
        const mesh = w.byName.get(`unit_${unit}`) as THREE.Mesh | undefined;
        if (!mesh) return;
        const original = mesh.material;
        const floor = i + 1;
        mesh.material =
          cutFloor !== null && floor > cutFloor ? ghost : plan.unit === null || plan.unit === unit ? highlight : tint;
        w.restore.push(() => {
          mesh.material = original;
        });
      });
      // The stairwell of an upstairs unit glows like the unit, so the way up is easy to spot
      const stairs = w.byName.get(`stair_${target.id}`);
      const markerFloorForStairs = plan.unit !== null ? target.units.indexOf(plan.unit) + 1 : 0;
      if (stairs && markerFloorForStairs > 1) {
        stairs.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          const original = mesh.material;
          mesh.material = highlight;
          w.restore.push(() => {
            mesh.material = original;
          });
        });
      }
      if (cutFloor !== null && cutFloor < target.floors) {
        for (const name of [`roof_${target.id}`, `label_${target.id}`]) {
          const obj = w.byName.get(name);
          if (!obj) continue;
          obj.visible = false;
          w.restore.push(() => {
            obj.visible = true;
          });
        }
      }
      const markerFloor = plan.unit !== null ? target.units.indexOf(plan.unit) + 1 : target.floors;
      const [a, b, c, d] = target.rect;
      w.marker.position.copy(toVec([(a + c) / 2, (b + d) / 2], 0));
      w.markerBaseY = (cutFloor !== null ? markerFloor : target.floors) * H + 3;
      w.marker.visible = true;
    }

    // Camera framing for this step
    let frame: Frame | null = null;
    if (plan && target) {
      const pts = plan.path.map((p) => toVec(p, 0));
      const [a, b, c, d] = target.rect;
      const centre = toVec([(a + c) / 2, (b + d) / 2], 0);
      if (!step) {
        // Whole route from the south, so north is up like on the map; the driver's dot too
        const extra = youRef.current ? [toVec(youRef.current, 0)] : [];
        frame = fitFrame(w.camera, [...pts, centre, ...extra], new THREE.Vector3(0, -1.1, -0.8), 8);
      } else if (step.kind === 'walk') {
        // Behind the walker, looking the way they go
        const from = pts[step.from];
        const to = pts[step.to];
        const dir = to.clone().sub(from).setY(0).normalize();
        frame = fitFrame(w.camera, [from, to], dir.clone().setY(-1.0), 6);
      } else {
        const floor = step.floor ?? 1;
        // The stairs step looks at the stairwell when the building has one
        const st = step.kind === 'stairs' ? target.stair : undefined;
        const focus = (st ? toVec([(st[0] + st[2]) / 2, (st[1] + st[3]) / 2], 0) : centre.clone()).setY((floor - 0.5) * H);
        const end = pts[pts.length - 1];
        const away = end.clone().sub(centre).setY(0);
        if (away.lengthSq() < 0.01) away.set(0, 0, 1);
        away.normalize();
        frame = { target: focus, pos: focus.clone().addScaledVector(away, 34).setY(focus.y + 20) };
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
