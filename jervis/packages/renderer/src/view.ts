// The imperative Three.js viewport. React mounts it; it reads SceneDocument
// snapshots, never the store. Input (a click) is reported back as a callback
// so the UI can route selection through the store like any other command.
import { objectMesh, type IndexedMesh } from "@jervis/geometry";
import type { SceneDocument, SceneObject } from "@jervis/scene";

type SectionState = NonNullable<SceneDocument["section"]>;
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
  OrthographicCamera,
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
  buildSectionOverlay,
  disposeObjectView,
  setLineResolution,
  type ObjectView,
  type SectionOverlay,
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
import {
  AdaptiveQuality,
  loadStoredQuality,
  normalizeQualityTier,
  resolveQuality,
  saveStoredQuality,
  type QualityState,
  type QualityStorage,
  type QualityTier,
} from "./quality";
import { planSceneSync } from "./sync";

export type { ScreenPoint, VertexPick } from "./gesture";

export interface SceneViewOptions {
  canvas: HTMLCanvasElement;
  /** Initial manual quality tier; persisted by the desktop shell. */
  quality?: QualityTier;
  /** Optional persistent storage used when `quality` is omitted/updated. */
  qualityStorage?: QualityStorage | null;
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
  /** Current resolved quality (manual tier plus automatic degradation step). */
  getQuality(): QualityState;
  /** Override automatic quality with a fixed tier; persisted when storage is set. */
  setQuality(tier: QualityTier): void;
  /** Subscribe to resolved quality changes, including automatic steps. */
  subscribeQuality(listener: (state: QualityState) => void): () => void;
  /** Render one frame at a chosen resolution and return PNG bytes. */
  exportPNG(options?: ExportImageOptions): Promise<Uint8Array>;
  /** Export the scene objects (not helpers) as binary glTF. */
  exportGLB(): Promise<Uint8Array>;
  dispose(): void;
}

const DEFAULT_CAMERA = new Vector3(160, 130, 190);
const DEFAULT_TARGET = new Vector3(0, 0, 0);
const ORTHO_DEFAULT_HALF_HEIGHT = 500;
const ORTHO_CAMERA_Z = 5_000;

type ActiveCamera = PerspectiveCamera | OrthographicCamera;

export function createSceneView(options: SceneViewOptions): SceneView {
  return new ThreeSceneView(options);
}

class ThreeSceneView implements SceneView {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly perspectiveCamera = new PerspectiveCamera(45, 1, 1, 20_000);
  private readonly orthographicCamera = new OrthographicCamera(
    -ORTHO_DEFAULT_HALF_HEIGHT,
    ORTHO_DEFAULT_HALF_HEIGHT,
    ORTHO_DEFAULT_HALF_HEIGHT,
    -ORTHO_DEFAULT_HALF_HEIGHT,
    0.1,
    20_000,
  );
  private camera: ActiveCamera = this.perspectiveCamera;
  private cameraMode: "2d" | "3d" = "3d";
  private orthoHalfHeight = ORTHO_DEFAULT_HALF_HEIGHT;
  private controls: OrbitControls;
  private readonly root = new Group();
  private readonly sectionGroup = new Group();
  private readonly sectionOverlays: SectionOverlay[] = [];
  private readonly raycaster = new Raycaster();
  private readonly views = new Map<string, ObjectView>();
  private readonly selected = new Set<string>();
  private readonly quality: AdaptiveQuality;
  private readonly qualityStorage: QualityStorage | null;
  private readonly qualityListeners = new Set<(state: QualityState) => void>();
  private readonly highlight: Mesh<SphereGeometry, MeshBasicMaterial>;
  private highlightTarget: { objectId: string; vertexIndex: number } | null = null;
  private readonly observer: ResizeObserver;
  private readonly disposers: Array<() => void> = [];
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private sectionKey = "";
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
    this.qualityStorage = options.qualityStorage ?? null;
    const devicePixelRatio = globalThis.devicePixelRatio || 1;
    const initialTier = normalizeQualityTier(
      options.quality ?? loadStoredQuality(this.qualityStorage),
    );
    const initialQuality = resolveQuality(initialTier, devicePixelRatio);

    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      // MSAA is a WebGL context attribute fixed at creation; manual low starts
      // without it. Automatic degradation then lowers pixel ratio and overlays.
      antialias: initialQuality.antialias,
      // Transparent PNG export needs an alpha channel; the normal view still
      // paints an opaque clear colour.
      alpha: true,
      powerPreference: "high-performance",
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.pixelRatio = initialQuality.pixelRatio;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setClearColor(PALETTE.background, 1);
    this.quality = new AdaptiveQuality({
      devicePixelRatio,
      manual: initialTier,
      onChange: (state) => this.applyQuality(state),
    });

    this.scene.background = new Color(PALETTE.background);
    this.scene.fog = new Fog(PALETTE.background, 1600, 5200);
    this.scene.add(this.root);
    this.sectionGroup.name = "Jervis sections";
    this.scene.add(this.sectionGroup);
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

    this.perspectiveCamera.position.copy(DEFAULT_CAMERA);
    this.perspectiveCamera.lookAt(DEFAULT_TARGET);
    this.camera = this.perspectiveCamera;
    this.controls = this.createControls(this.perspectiveCamera, DEFAULT_TARGET, false);
    this.applyOrthoFrustum();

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
    this.applyQuality(this.quality.state);
    this.scheduleFrame();
  }

  setDocument(document: SceneDocument, selection: readonly string[]): void {
    this.setCameraMode(document.viewMode === "2d" ? "2d" : "3d");
    const nextSelected = new Set(selection);
    const previous = [...this.views.values()].map((view) => ({
      id: view.id,
      object: view.object,
      selected: this.selected.has(view.id),
    }));
    const plan = planSceneSync(previous, document.objects, nextSelected);

    for (const id of plan.removed) {
      const view = this.views.get(id);
      if (!view) continue;
      disposeObjectView(view);
      this.views.delete(id);
    }

    for (const update of plan.updates) {
      const object = document.objects.find((item) => item.id === update.id);
      if (!object) continue;
      const existing = this.views.get(update.id);
      if (!existing || update.action === "rebuild") {
        if (existing) disposeObjectView(existing);
        const view = buildObjectView(object, nextSelected.has(object.id));
        this.views.set(object.id, view);
        this.root.add(view.group);
        this.applyResolution(view);
      } else {
        existing.object = object;
        if (update.action === "transform") this.applyTransform(existing, object);
        existing.group.name = object.name;
      }
    }
    this.selected.clear();
    for (const id of selection) this.selected.add(id);

    this.applyOverlayVisibility(this.quality.state.overlays);
    this.applyRenderOrder();
    this.updateHighlight();

    const nextSectionKey = JSON.stringify(document.section ?? null);
    if (document.section?.enabled) {
      if (plan.hasGeometryChange || this.sectionKey !== nextSectionKey) {
        this.buildSection(document.section);
      }
    } else if (this.sectionOverlays.length > 0) {
      this.clearSections();
    }
    this.sectionKey = nextSectionKey;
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

    if (this.cameraMode === "2d") {
      const aspect = Math.max(this.width / Math.max(this.height, 1), 0.2);
      this.orthoHalfHeight =
        Math.max(size.y / 2, size.x / (2 * aspect), 10) * 1.6;
      this.orthographicCamera.zoom = 1;
      this.orthographicCamera.position.set(center.x, center.y, ORTHO_CAMERA_Z);
      this.orthographicCamera.lookAt(center.x, center.y, center.z);
      this.applyOrthoFrustum(aspect);
      this.controls.target.set(center.x, center.y, center.z);
      this.controls.update();
      this.invalidate();
      return;
    }

    const camera = this.perspectiveCamera;
    const fov = (camera.fov * Math.PI) / 180;
    const fitHeight = largest / (2 * Math.tan(fov / 2));
    const fitWidth = fitHeight / Math.max(camera.aspect, 0.2);
    const distance = Math.max(fitHeight, fitWidth) * 1.7 + largest * 0.3;

    camera.position
      .copy(center)
      .addScaledVector(new Vector3(1, 0.78, 1).normalize(), distance);
    this.controls.target.copy(center);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    this.controls.update();
    this.invalidate();
  }

  resetView(): void {
    if (this.cameraMode === "2d") {
      this.orthoHalfHeight = ORTHO_DEFAULT_HALF_HEIGHT;
      this.orthographicCamera.zoom = 1;
      this.orthographicCamera.position.set(0, 0, ORTHO_CAMERA_Z);
      this.orthographicCamera.lookAt(0, 0, 0);
      this.applyOrthoFrustum();
      this.controls.target.copy(DEFAULT_TARGET);
      this.controls.update();
      this.invalidate();
      return;
    }
    this.perspectiveCamera.position.copy(DEFAULT_CAMERA);
    this.controls.target.copy(DEFAULT_TARGET);
    this.perspectiveCamera.lookAt(DEFAULT_TARGET);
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
    if (this.cameraMode !== "3d") return;
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    this.camera.updateMatrixWorld(true);
    orbitCameraAround(this.camera, this.controls.target, deltaX, deltaY);
    this.controls.update();
    this.invalidate();
  }

  zoomBy(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    if (this.cameraMode === "2d") {
      // Orthographic dolly adjusts zoom instead of camera distance.
      this.orthographicCamera.zoom = Math.min(
        200,
        Math.max(0.02, this.orthographicCamera.zoom / factor),
      );
      this.orthographicCamera.updateProjectionMatrix();
      this.controls.update();
      this.invalidate();
      return;
    }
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

  getQuality(): QualityState {
    return this.quality.state;
  }

  setQuality(tier: QualityTier): void {
    const next = normalizeQualityTier(tier);
    this.quality.setManual(next);
    saveStoredQuality(this.qualityStorage, next);
  }

  subscribeQuality(listener: (state: QualityState) => void): () => void {
    this.qualityListeners.add(listener);
    return () => this.qualityListeners.delete(listener);
  }

  async exportPNG(options: ExportImageOptions = {}): Promise<Uint8Array> {
    const width = Math.max(1, Math.round(options.width ?? 1920));
    const height = Math.max(1, Math.round(options.height ?? 1080));
    const transparent = options.transparent ?? false;

    const previousPixelRatio = this.renderer.getPixelRatio();
    const activeCamera = this.camera;
    const perspective = activeCamera instanceof PerspectiveCamera;
    const previousAspect = perspective ? activeCamera.aspect : 0;
    const previousOrtho = perspective
      ? null
      : {
          left: activeCamera.left,
          right: activeCamera.right,
          top: activeCamera.top,
          bottom: activeCamera.bottom,
        };
    const previousClear = this.renderer.getClearColor(new Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    const previousBackground = this.scene.background;

    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      const aspect = width / height;
      if (perspective) {
        activeCamera.aspect = aspect;
        activeCamera.updateProjectionMatrix();
      } else {
        const halfWidth = this.orthoHalfHeight * aspect;
        activeCamera.left = -halfWidth;
        activeCamera.right = halfWidth;
        activeCamera.top = this.orthoHalfHeight;
        activeCamera.bottom = -this.orthoHalfHeight;
        activeCamera.updateProjectionMatrix();
      }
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
      if (perspective) {
        activeCamera.aspect = previousAspect;
        activeCamera.updateProjectionMatrix();
      } else if (previousOrtho) {
        activeCamera.left = previousOrtho.left;
        activeCamera.right = previousOrtho.right;
        activeCamera.top = previousOrtho.top;
        activeCamera.bottom = previousOrtho.bottom;
        activeCamera.updateProjectionMatrix();
      }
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
    this.qualityListeners.clear();
    if (this.frameHandle !== null) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = null;
    this.controls.removeEventListener("change", this.scheduleFrame);
    this.controls.dispose();
    this.observer.disconnect();
    for (const dispose of this.disposers) dispose();
    this.clearObjects();
    this.clearSections();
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
    const aspect = width / height;
    this.perspectiveCamera.aspect = aspect;
    this.perspectiveCamera.updateProjectionMatrix();
    this.applyOrthoFrustum(aspect);
    for (const view of this.views.values()) this.applyResolution(view);
    for (const overlay of this.sectionOverlays) {
      overlay.setResolution(this.width, this.height);
    }
    this.invalidate();
  }

  private createControls(
    camera: ActiveCamera,
    target: Vector3,
    lockedToPlane: boolean,
  ): OrbitControls {
    const controls = new OrbitControls(camera, this.canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.85;
    controls.zoomSpeed = 0.9;
    controls.panSpeed = 0.7;
    controls.minDistance = 10;
    controls.maxDistance = 8_000;
    controls.target.copy(target);
    if (lockedToPlane) {
      controls.enableRotate = false;
      controls.screenSpacePanning = true;
      controls.minZoom = 0.05;
      controls.maxZoom = 200;
    }
    controls.addEventListener("change", this.scheduleFrame);
    controls.update();
    return controls;
  }

  private setCameraMode(mode: "2d" | "3d"): void {
    if (this.cameraMode === mode) return;
    const target = this.controls.target.clone();
    this.controls.removeEventListener("change", this.scheduleFrame);
    this.controls.dispose();
    this.cameraMode = mode;
    if (mode === "2d") {
      this.camera = this.orthographicCamera;
      const planeTarget = new Vector3(target.x, target.y, 0);
      this.orthoHalfHeight = ORTHO_DEFAULT_HALF_HEIGHT;
      this.orthographicCamera.zoom = 1;
      this.orthographicCamera.position.set(
        planeTarget.x,
        planeTarget.y,
        ORTHO_CAMERA_Z,
      );
      this.orthographicCamera.lookAt(planeTarget);
      this.applyOrthoFrustum();
      this.controls = this.createControls(this.orthographicCamera, planeTarget, true);
    } else {
      this.camera = this.perspectiveCamera;
      this.controls = this.createControls(this.perspectiveCamera, target, false);
      this.perspectiveCamera.lookAt(target);
    }
  }

  private applyOrthoFrustum(aspect = this.width / Math.max(this.height, 1)): void {
    const camera = this.orthographicCamera;
    const halfHeight = this.orthoHalfHeight;
    const halfWidth = halfHeight * Math.max(aspect, 0.01);
    camera.left = -halfWidth;
    camera.right = halfWidth;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
  }

  private buildSection(section: SectionState): void {
    this.clearSections();
    this.root.updateMatrixWorld(true);
    const point = new Vector3();
    for (const view of this.views.values()) {
      const mesh = objectMesh(view.object);
      const positions = new Float32Array(mesh.positions.length);
      for (let index = 0; index < mesh.positions.length; index += 3) {
        point
          .set(
            mesh.positions[index],
            mesh.positions[index + 1],
            mesh.positions[index + 2],
          )
          .applyMatrix4(view.group.matrixWorld);
        positions[index] = point.x;
        positions[index + 1] = point.y;
        positions[index + 2] = point.z;
      }
      const worldMesh: IndexedMesh = {
        positions,
        indices: mesh.indices,
        edges: mesh.edges,
        featureEdges: mesh.featureEdges,
        polyFaces: mesh.polyFaces,
      };
      const overlay = buildSectionOverlay(worldMesh, section);
      if (!overlay) continue;
      overlay.setResolution(this.width, this.height);
      this.sectionOverlays.push(overlay);
      this.sectionGroup.add(overlay.object);
    }
  }

  private clearSections(): void {
    for (const overlay of this.sectionOverlays) {
      overlay.object.removeFromParent();
      overlay.dispose();
    }
    this.sectionOverlays.length = 0;
    this.sectionGroup.clear();
  }

  private applyResolution(view: ObjectView): void {
    setLineResolution(view, this.width, this.height);
  }

  private applyTransform(view: ObjectView, object: SceneObject): void {
    const transform = object.transform;
    view.group.position.set(
      transform.position[0],
      transform.position[1],
      transform.position[2],
    );
    view.group.rotation.set(
      degreesToRadians(transform.rotation[0]),
      degreesToRadians(transform.rotation[1]),
      degreesToRadians(transform.rotation[2]),
    );
    view.group.scale.set(transform.scale[0], transform.scale[1], transform.scale[2]);
  }

  private applyOverlayVisibility(overlays: boolean): void {
    for (const view of this.views.values()) {
      // Triangle-less curves have no surface, so their feature edges stay
      // visible even when quality turns edge/diagonal/vertex overlays off.
      const isCurve = (view.surface.geometry.getIndex()?.count ?? 0) === 0;
      if (view.edges) view.edges.visible = overlays || isCurve;
      if (view.diagonals) view.diagonals.visible = overlays;
      if (view.vertices) view.vertices.visible = overlays;
    }
  }

  private applyQuality(state: QualityState): void {
    if (this.renderer.getPixelRatio() !== state.pixelRatio) {
      this.pixelRatio = state.pixelRatio;
      this.renderer.setPixelRatio(state.pixelRatio);
    }
    this.applyOverlayVisibility(state.overlays);
    for (const listener of this.qualityListeners) listener(state);
    this.invalidate();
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

  /** Feed one frame delta to the adaptive policy; it ignores idle gaps. */
  private adaptQuality(time: number): void {
    if (this.lastFrame === 0) {
      this.lastFrame = time;
      return;
    }
    const delta = time - this.lastFrame;
    this.lastFrame = time;
    this.quality.sample(delta);
  }

  private clearObjects(): void {
    for (const view of this.views.values()) disposeObjectView(view);
    this.views.clear();
    this.selected.clear();
    this.root.clear();
  }
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}
