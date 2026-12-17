// The imperative Three.js viewport. React mounts it; it reads SceneDocument
// snapshots, never the store. Input (a click) is reported back as a callback
// so the UI can route selection through the store like any other command.
import type { SceneDocument } from "@jervis/scene";
import {
  ACESFilmicToneMapping,
  AmbientLight,
  AxesHelper,
  Box3,
  Color,
  DirectionalLight,
  Fog,
  GridHelper,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  SRGBColorSpace,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

import {
  buildObjectView,
  disposeObjectView,
  setLineResolution,
  type ObjectView,
} from "./build";
import {
  intersectCameraFacingPlane,
  orbitCameraAround,
  screenToNdc,
  worldDeltaToLocalDelta,
  worldToClient,
  zoomCameraAround,
  type ScreenPoint,
  type VertexPick,
} from "./gesture";
import { PALETTE } from "./palette";

export type { ScreenPoint, VertexPick } from "./gesture";

export interface SceneViewOptions {
  canvas: HTMLCanvasElement;
}

/** A camera pose in millimetres. Structurally identical to the saved form. */
export interface CameraState {
  position: number[];
  target: number[];
}

export interface ExportImageOptions {
  /** Output pixels; the drawing buffer is temporary resized. */
  width?: number;
  height?: number;
  /** Omit the background colour for compositing. */
  transparent?: boolean;
}

/**
 * Snapshot the canvas synchronously. `toBlob` resolves on a later task, by
 * which point an unpreserved WebGL drawing buffer can already be cleared —
 * especially when the window is occluded — producing an empty PNG. `toDataURL`
 * reads the buffer in the same task as the render.
 */
function canvasToPNG(canvas: HTMLCanvasElement): Uint8Array {
  const url = canvas.toDataURL("image/png");
  const comma = url.indexOf(",");
  if (comma < 0) throw new Error("Canvas could not produce a PNG.");
  const binary = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export interface SceneView {
  /** Replace the drawn scene. Cheap: called on commits, not per frame. */
  setDocument(document: SceneDocument, selection: readonly string[]): void;
  /** Frame every object, or reset the camera when the scene is empty. */
  frameAll(): void;
  /** Return the camera to its default three-quarter view. */
  resetView(): void;
  /** The object under a client-space point, or null for empty space. */
  pickAt(clientX: number, clientY: number): string | null;
  /**
   * Nearest mesh vertex within a screen-space radius of a client-space point.
   * Used by gesture pinches; vertex indices stay stable through a bake.
   */
  pickVertexAt(clientX: number, clientY: number, radiusPx?: number): VertexPick | null;
  /** Nearest mesh vertex of one object to a client point, with no radius cap. */
  nearestVertexOfObject(
    objectId: string,
    clientX: number,
    clientY: number,
  ): VertexPick | null;
  /** Client-space screen position of a mesh vertex, or null when hidden. */
  projectVertex(objectId: string, vertexIndex: number): ScreenPoint | null;
  /** World-space position of a mesh vertex, or null if it does not exist. */
  getVertexWorld(objectId: string, vertexIndex: number): [number, number, number] | null;
  /** World-space origin of an object's transform, used to place a drag plane. */
  getObjectWorldPosition(objectId: string): [number, number, number] | null;
  /** Intersect a client-space pointer with a camera-facing plane at `origin`. */
  dragPointOnCameraPlane(
    clientX: number,
    clientY: number,
    origin: readonly [number, number, number],
  ): [number, number, number] | null;
  /** Convert a world-space delta into an object's local millimetres. */
  worldDeltaToLocal(
    objectId: string,
    delta: readonly [number, number, number],
  ): [number, number, number];
  /** Camera ray through a client-space pointer, in world millimetres. */
  rayAt(
    clientX: number,
    clientY: number,
  ): { origin: [number, number, number]; direction: [number, number, number] } | null;
  /** Orbit the camera by screen-normalised hand motion. */
  orbitBy(deltaX: number, deltaY: number): void;
  /** Dolly the camera by a scale factor around its orbit target. */
  zoomBy(factor: number): void;
  /** Highlight the vertex currently held by a gesture (visible HUD feedback). */
  setVertexHighlight(target: { objectId: string; vertexIndex: number } | null): void;
  /** Pause camera controls while a pointer drag rotates an object. */
  setControlsEnabled(enabled: boolean): void;
  /** Width and height of the drawing buffer in CSS pixels. */
  size(): { width: number; height: number };
  /** Current camera position and orbit target, in millimetres. */
  getCameraState(): CameraState;
  /** Restore a saved camera pose without changing the scene or history. */
  setCameraState(state: CameraState): void;
  /** Repaint even if nothing changed, e.g. when the window becomes visible. */
  requestRender(): void;
  /** Render one frame at a chosen resolution and return PNG bytes. */
  exportPNG(options?: ExportImageOptions): Promise<Uint8Array>;
  /** Export the scene objects (not helpers) as binary glTF. */
  exportGLB(): Promise<Uint8Array>;
  dispose(): void;
}

const DEFAULT_CAMERA = new Vector3(160, 130, 190);
const DEFAULT_TARGET = new Vector3(0, 0, 0);

export function createSceneView(options: SceneViewOptions): SceneView {
  return new ThreeSceneView(options);
}

class ThreeSceneView implements SceneView {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(45, 1, 1, 20_000);
  private readonly controls: OrbitControls;
  private readonly root = new Group();
  private readonly raycaster = new Raycaster();
  private readonly views = new Map<string, ObjectView>();
  private readonly highlight: Mesh<SphereGeometry, MeshBasicMaterial>;
  private highlightTarget: { objectId: string; vertexIndex: number } | null = null;
  private readonly observer: ResizeObserver;
  private readonly disposers: Array<() => void> = [];
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private frameCount = 0;
  private frameTime = 0;
  private lastFrame = 0;
  private dirty = true;
  private frameHandle: number | null = null;
  private disposed = false;
  private readonly animateFrame: (time: number) => void;
  private readonly scheduleFrame = (): void => {
    if (this.disposed || this.frameHandle !== null) return;
    this.frameHandle = requestAnimationFrame(this.animateFrame);
  };

  constructor(options: SceneViewOptions) {
    this.canvas = options.canvas;

    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      // Transparent PNG export needs an alpha channel; the normal view still
      // paints an opaque clear colour.
      alpha: true,
      powerPreference: "high-performance",
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.pixelRatio = Math.min(globalThis.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setClearColor(PALETTE.background, 1);

    this.scene.background = new Color(PALETTE.background);
    this.scene.fog = new Fog(PALETTE.background, 1600, 5200);
    this.scene.add(this.root);
    this.addHelpers();
    this.addLights();

    this.highlight = new Mesh(
      new SphereGeometry(3.2, 16, 12),
      new MeshBasicMaterial({
        color: PALETTE.vertexSelected,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        transparent: true,
        opacity: 0.95,
      }),
    );
    this.highlight.renderOrder = 200;
    this.highlight.visible = false;
    this.scene.add(this.highlight);

    this.camera.position.copy(DEFAULT_CAMERA);
    this.camera.lookAt(DEFAULT_TARGET);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.85;
    this.controls.zoomSpeed = 0.9;
    this.controls.panSpeed = 0.7;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 8_000;
    this.controls.target.copy(DEFAULT_TARGET);
    this.controls.update();

    this.animateFrame = (time: number) => {
      this.frameHandle = null;
      if (this.disposed) return;
      const moving = this.controls.update();
      this.updateHighlight();
      this.adaptQuality(time);
      if (moving || this.dirty) {
        this.applyRenderOrder();
        this.renderer.render(this.scene, this.camera);
        this.dirty = false;
      }
      if (moving) this.scheduleFrame();
    };

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.canvas);
    this.resize();

    // Frames are scheduled only by input or an invalidation. A hidden or idle
    // window therefore runs no animation callback and issues no draw calls.
    this.controls.addEventListener("change", this.scheduleFrame);
    this.scheduleFrame();
  }

  setDocument(document: SceneDocument, selection: readonly string[]): void {
    this.clearObjects();
    const selected = new Set(selection);
    for (const object of document.objects) {
      const view = buildObjectView(object, selected.has(object.id));
      this.views.set(object.id, view);
      this.root.add(view.group);
      this.applyResolution(view);
    }
    this.applyRenderOrder();
    this.updateHighlight();
    this.invalidate();
  }

  frameAll(): void {
    if (this.views.size === 0) {
      this.resetView();
      return;
    }
    this.root.updateMatrixWorld(true);
    const box = new Box3();
    for (const view of this.views.values()) box.expandByObject(view.surface);
    if (box.isEmpty()) {
      this.resetView();
      return;
    }

    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const largest = Math.max(size.x, size.y, size.z, 1);
    const fov = (this.camera.fov * Math.PI) / 180;
    const fitHeight = largest / (2 * Math.tan(fov / 2));
    const fitWidth = fitHeight / Math.max(this.camera.aspect, 0.2);
    const distance = Math.max(fitHeight, fitWidth) * 1.7 + largest * 0.3;

    this.camera.position
      .copy(center)
      .addScaledVector(new Vector3(1, 0.78, 1).normalize(), distance);
    this.controls.target.copy(center);
    this.camera.lookAt(center);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.invalidate();
  }

  resetView(): void {
    this.camera.position.copy(DEFAULT_CAMERA);
    this.controls.target.copy(DEFAULT_TARGET);
    this.camera.lookAt(DEFAULT_TARGET);
    this.controls.update();
    this.invalidate();
  }

  pickAt(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const pointer = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(pointer, this.camera);
    const surfaces = [...this.views.values()].map((view) => view.surface);
    const hit = this.raycaster.intersectObjects(surfaces, false)[0];
    return (hit?.object.userData.objectId as string | undefined) ?? null;
  }

  pickVertexAt(clientX: number, clientY: number, radiusPx = 28): VertexPick | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.root.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);

    let best: VertexPick | null = null;
    const world = new Vector3();
    for (const view of this.views.values()) {
      const positions = view.surface.geometry.getAttribute("position");
      if (!positions) continue;
      for (let index = 0; index < positions.count; index += 1) {
        world
          .set(positions.getX(index), positions.getY(index), positions.getZ(index))
          .applyMatrix4(view.group.matrixWorld);
        const screen = worldToClient(world, this.camera, rect);
        if (!screen) continue;
        const distance = Math.hypot(screen.x - clientX, screen.y - clientY);
        if (distance > radiusPx) continue;
        if (best && distance >= best.distance) continue;
        best = {
          objectId: view.id,
          vertexIndex: index,
          world: [world.x, world.y, world.z],
          screenX: screen.x,
          screenY: screen.y,
          distance,
        };
      }
    }
    return best;
  }

  nearestVertexOfObject(
    objectId: string,
    clientX: number,
    clientY: number,
  ): VertexPick | null {
    const view = this.views.get(objectId);
    if (!view) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.root.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    const positions = view.surface.geometry.getAttribute("position");
    if (!positions) return null;
    let best: VertexPick | null = null;
    const world = new Vector3();
    for (let index = 0; index < positions.count; index += 1) {
      world
        .set(positions.getX(index), positions.getY(index), positions.getZ(index))
        .applyMatrix4(view.group.matrixWorld);
      const screen = worldToClient(world, this.camera, rect);
      if (!screen) continue;
      const distance = Math.hypot(screen.x - clientX, screen.y - clientY);
      if (best && distance >= best.distance) continue;
      best = {
        objectId: view.id,
        vertexIndex: index,
        world: [world.x, world.y, world.z],
        screenX: screen.x,
        screenY: screen.y,
        distance,
      };
    }
    return best;
  }

  projectVertex(objectId: string, vertexIndex: number): ScreenPoint | null {
    const view = this.views.get(objectId);
    if (!view) return null;
    const positions = view.surface.geometry.getAttribute("position");
    if (!positions || vertexIndex < 0 || vertexIndex >= positions.count) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.root.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    const world = new Vector3(
      positions.getX(vertexIndex),
      positions.getY(vertexIndex),
      positions.getZ(vertexIndex),
    ).applyMatrix4(view.group.matrixWorld);
    return worldToClient(world, this.camera, rect);
  }

  getVertexWorld(objectId: string, vertexIndex: number): [number, number, number] | null {
    const view = this.views.get(objectId);
    if (!view) return null;
    const positions = view.surface.geometry.getAttribute("position");
    if (!positions || vertexIndex < 0 || vertexIndex >= positions.count) return null;
    this.root.updateMatrixWorld(true);
    const world = new Vector3(
      positions.getX(vertexIndex),
      positions.getY(vertexIndex),
      positions.getZ(vertexIndex),
    ).applyMatrix4(view.group.matrixWorld);
    return [world.x, world.y, world.z];
  }

  getObjectWorldPosition(objectId: string): [number, number, number] | null {
    const view = this.views.get(objectId);
    if (!view) return null;
    this.root.updateMatrixWorld(true);
    const world = view.group.getWorldPosition(new Vector3());
    return [world.x, world.y, world.z];
  }

  dragPointOnCameraPlane(
    clientX: number,
    clientY: number,
    origin: readonly [number, number, number],
  ): [number, number, number] | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.camera.updateMatrixWorld(true);
    return intersectCameraFacingPlane(clientX, clientY, rect, this.camera, origin);
  }

  worldDeltaToLocal(
    objectId: string,
    delta: readonly [number, number, number],
  ): [number, number, number] {
    const view = this.views.get(objectId);
    if (!view) return [delta[0], delta[1], delta[2]];
    this.root.updateMatrixWorld(true);
    const quaternion = view.group.getWorldQuaternion(new Quaternion());
    const scale = view.group.getWorldScale(new Vector3());
    return worldDeltaToLocalDelta(delta, quaternion, scale);
  }

  rayAt(
    clientX: number,
    clientY: number,
  ): { origin: [number, number, number]; direction: [number, number, number] } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.camera.updateMatrixWorld(true);
    this.raycaster.setFromCamera(screenToNdc(clientX, clientY, rect), this.camera);
    const { origin, direction } = this.raycaster.ray;
    return {
      origin: [origin.x, origin.y, origin.z],
      direction: [direction.x, direction.y, direction.z],
    };
  }

  orbitBy(deltaX: number, deltaY: number): void {
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    this.camera.updateMatrixWorld(true);
    orbitCameraAround(this.camera, this.controls.target, deltaX, deltaY);
    this.controls.update();
    this.invalidate();
  }

  zoomBy(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    zoomCameraAround(
      this.camera,
      this.controls.target,
      factor,
      this.controls.minDistance,
      this.controls.maxDistance,
    );
    this.controls.update();
    this.invalidate();
  }

  setVertexHighlight(target: { objectId: string; vertexIndex: number } | null): void {
    this.highlightTarget = target ? { ...target } : null;
    this.updateHighlight();
    this.invalidate();
  }

  setControlsEnabled(enabled: boolean): void {
    if (this.controls.enabled === enabled) return;
    this.controls.enabled = enabled;
  }

  size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  getCameraState(): CameraState {
    return {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
    };
  }

  setCameraState(state: CameraState): void {
    this.camera.position.set(state.position[0], state.position[1], state.position[2]);
    this.controls.target.set(state.target[0], state.target[1], state.target[2]);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.invalidate();
  }

  requestRender(): void {
    this.invalidate();
  }

  async exportPNG(options: ExportImageOptions = {}): Promise<Uint8Array> {
    const width = Math.max(1, Math.round(options.width ?? 1920));
    const height = Math.max(1, Math.round(options.height ?? 1080));
    const transparent = options.transparent ?? false;

    const previousPixelRatio = this.renderer.getPixelRatio();
    const previousAspect = this.camera.aspect;
    const previousClear = this.renderer.getClearColor(new Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    const previousBackground = this.scene.background;

    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      for (const view of this.views.values()) setLineResolution(view, width, height);

      if (transparent) {
        this.scene.background = null;
        this.renderer.setClearColor(0x000000, 0);
      } else {
        this.scene.background = new Color(PALETTE.background);
        this.renderer.setClearColor(PALETTE.background, 1);
      }

      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      return canvasToPNG(this.canvas);
    } finally {
      this.renderer.setPixelRatio(previousPixelRatio);
      this.renderer.setSize(this.width, this.height, false);
      this.camera.aspect = previousAspect;
      this.camera.updateProjectionMatrix();
      this.scene.background = previousBackground;
      this.renderer.setClearColor(previousClear, previousClearAlpha);
      for (const view of this.views.values()) {
        setLineResolution(view, this.width, this.height);
      }
      this.renderer.render(this.scene, this.camera);
    }
  }

  async exportGLB(): Promise<Uint8Array> {
    const exportRoot = new Group();
    exportRoot.name = "Jervis scene";
    for (const view of this.views.values()) {
      const mesh = new Mesh(
        view.surface.geometry.clone(),
        view.surface.material.clone(),
      );
      mesh.name = view.object.name;
      mesh.position.copy(view.group.position);
      mesh.quaternion.copy(view.group.quaternion);
      mesh.scale.copy(view.group.scale);
      exportRoot.add(mesh);
    }

    const exporter = new GLTFExporter();
    const result = await exporter.parseAsync(exportRoot, { binary: true, onlyVisible: true });
    for (const mesh of exportRoot.children) {
      const drawable = mesh as Mesh;
      drawable.geometry.dispose();
      const material = drawable.material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material.dispose();
    }
    if (!(result instanceof ArrayBuffer)) {
      throw new Error("GLB export did not produce binary output.");
    }
    return new Uint8Array(result);
  }

  dispose(): void {
    this.disposed = true;
    if (this.frameHandle !== null) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = null;
    this.controls.removeEventListener("change", this.scheduleFrame);
    this.observer.disconnect();
    for (const dispose of this.disposers) dispose();
    this.clearObjects();
    this.scene.traverse((object) => {
      const mesh = object as unknown as {
        geometry?: { dispose?: () => void };
        material?: { dispose?: () => void };
      };
      mesh.geometry?.dispose?.();
      mesh.material?.dispose?.();
    });
    this.controls.dispose();
    this.highlight.geometry.dispose();
    this.highlight.material.dispose();
    this.renderer.dispose();
  }

  private addHelpers(): void {
    const grid = new GridHelper(1_000, 40, PALETTE.gridMajor, PALETTE.gridMinor);
    grid.position.y = 0;
    this.scene.add(grid);

    const axes = new AxesHelper(70);
    // Slightly below the grid so axes never z-fight with objects whose
    // centreline lies on y = 0 (a Möbius band, for example).
    axes.position.y = -0.6;
    this.scene.add(axes);
  }

  private addLights(): void {
    this.scene.add(new AmbientLight(0xffffff, 0.55));
    this.scene.add(new HemisphereLight(0xa9c2ff, 0x0a0e17, 0.85));

    const key = new DirectionalLight(0xffffff, 2.1);
    key.position.set(220, 320, 180);
    this.scene.add(key);

    const fill = new DirectionalLight(0x8fa8ff, 0.8);
    fill.position.set(-200, -120, -180);
    this.scene.add(fill);

    const rim = new DirectionalLight(0xb48cff, 0.55);
    rim.position.set(-160, 200, -220);
    this.scene.add(rim);
  }

  private resize(): void {
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    for (const view of this.views.values()) this.applyResolution(view);
    this.invalidate();
  }

  private applyResolution(view: ObjectView): void {
    setLineResolution(view, this.width, this.height);
  }

  private applyRenderOrder(): void {
    const cameraPosition = this.camera.position;
    const translucent = [...this.views.values()]
      .filter((view) => view.surface.material.transparent)
      .map((view) => {
        const position = view.group.getWorldPosition(new Vector3());
        return { view, distance: position.distanceToSquared(cameraPosition) };
      })
      .sort((a, b) => b.distance - a.distance);

    // Opaque surfaces first, translucent back-to-front, then overlays.
    translucent.forEach(({ view }, index) => {
      view.surface.renderOrder = 10 + Math.min(index, 80);
    });
    for (const view of this.views.values()) {
      if (!view.surface.material.transparent) view.surface.renderOrder = 0;
    }
  }

  /** Mark the scene as needing a repaint and schedule one animation frame. */
  private invalidate(): void {
    this.dirty = true;
    this.scheduleFrame();
  }

  private updateHighlight(): void {
    if (!this.highlightTarget) {
      this.highlight.visible = false;
      return;
    }
    const world = this.getVertexWorld(
      this.highlightTarget.objectId,
      this.highlightTarget.vertexIndex,
    );
    if (!world) {
      this.highlight.visible = false;
      return;
    }
    this.highlight.position.set(world[0], world[1], world[2]);
    this.highlight.visible = true;
  }

  /** Lower pixel ratio when frames consistently exceed the budget. */
  private adaptQuality(time: number): void {
    if (this.lastFrame === 0) {
      this.lastFrame = time;
      return;
    }
    const delta = time - this.lastFrame;
    this.lastFrame = time;
    if (delta > 200) return; // tab was backgrounded; don't count it
    this.frameCount += 1;
    this.frameTime += delta;
    if (this.frameCount < 90) return;
    const average = this.frameTime / this.frameCount;
    this.frameCount = 0;
    this.frameTime = 0;
    if (average > 26 && this.pixelRatio > 1) {
      this.pixelRatio = Math.max(1, this.pixelRatio - 0.5);
      this.renderer.setPixelRatio(this.pixelRatio);
      this.resize();
    }
  }

  private clearObjects(): void {
    for (const view of this.views.values()) disposeObjectView(view);
    this.views.clear();
    this.root.clear();
  }
}
