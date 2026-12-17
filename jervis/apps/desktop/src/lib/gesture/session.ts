// Live gesture session: wires the pure vision state machine to the viewport,
// ownership leases and the command dispatcher. Every effect still goes through
// the same InputEvent shape and Action Engine as mouse/text input.
import type { LeaseManager, Resource } from "@jervis/interaction";
import type { Action } from "@jervis/schemas";
import {
  GestureEngine,
  GestureInputAdapter,
  type GestureEngineOptions,
  type GestureOutput,
  type GestureState,
  type Vec2,
} from "@jervis/vision";

export const VERTEX_BAKE_NOTICE =
  "Editing vertices converts this to a free mesh; parameters will no longer apply.";

export interface GestureRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The subset of SceneView a gesture needs; easy to fake in unit tests. */
export interface GestureViewport {
  pickAt(clientX: number, clientY: number): string | null;
  pickVertexAt(
    clientX: number,
    clientY: number,
    radiusPx?: number,
  ): {
    objectId: string;
    vertexIndex: number;
    world: [number, number, number];
  } | null;
  dragPointOnCameraPlane(
    clientX: number,
    clientY: number,
    origin: readonly [number, number, number],
  ): [number, number, number] | null;
  worldDeltaToLocal(
    objectId: string,
    delta: readonly [number, number, number],
  ): [number, number, number];
  rayAt?(
    clientX: number,
    clientY: number,
  ): { origin: [number, number, number]; direction: [number, number, number] } | null;
  getVertexWorld(objectId: string, vertexIndex: number): [number, number, number] | null;
  getObjectWorldPosition(objectId: string): [number, number, number] | null;
  orbitBy(deltaX: number, deltaY: number): void;
  setVertexHighlight(target: { objectId: string; vertexIndex: number } | null): void;
}

export interface GestureSessionObject {
  name: string;
  baked: boolean;
}

export interface GestureSessionDeps {
  view: () => GestureViewport | null;
  rect: () => GestureRect | null;
  leases: LeaseManager;
  dispatch: (
    actions: Action[],
    options: {
      source: "gesture";
      sessionId?: string;
      label: string;
      log?: boolean;
    },
  ) => unknown;
  getSelection: () => readonly string[];
  getLastObjectId: () => string | undefined;
  getObject: (id: string) => GestureSessionObject | undefined;
  select?: (id: string) => void;
  onNotice?: (message: string) => void;
  onState?: (snapshot: GestureSnapshot) => void;
  createSessionId?: (prefix: string) => string;
  vertexPickRadius?: number;
  smoothing?: GestureEngineOptions["smoothing"];
}

export interface GestureSnapshot {
  state: GestureState;
  handCount: number;
  pointer: Vec2 | null;
  pinching: boolean;
  pinchRatio: number | null;
  openPalm: boolean;
  fist: boolean;
  target: { objectId: string; vertexIndex?: number } | null;
}

interface PendingPick {
  target: { objectId: string; vertexIndex?: number };
  kind: "vertex" | "object";
  world?: [number, number, number];
  client: { x: number; y: number };
}

interface GrabState {
  kind: "vertex" | "object";
  target: { objectId: string; vertexIndex?: number };
  resource: Resource;
  sessionId: string;
  planeOrigin: [number, number, number];
  lastPoint: [number, number, number];
  suppressed: boolean;
  noticeShown: boolean;
}

interface TwoHandState {
  objectId: string;
  resource: Resource;
  sessionId: string;
  previousRatio: number;
  previousAngle: number;
  suppressed: boolean;
}

let sessionCounter = 0;
function nextSession(prefix: string): string {
  sessionCounter += 1;
  return `${prefix}-gesture-${sessionCounter}`;
}

function pointerToClient(pointer: Vec2, rect: GestureRect): { x: number; y: number } {
  return {
    x: rect.left + pointer.x * rect.width,
    y: rect.top + pointer.y * rect.height,
  };
}

function wrapAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  return ((((angle + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
}

export class GestureSession {
  private readonly deps: GestureSessionDeps;
  private readonly engine: GestureEngine;
  private readonly adapter = new GestureInputAdapter();
  private readonly radius: number;
  private pendingPick: PendingPick | null = null;
  private grab: GrabState | null = null;
  private twoHand: TwoHandState | null = null;
  private currentClient: { x: number; y: number } | null = null;

  constructor(deps: GestureSessionDeps) {
    this.deps = deps;
    this.radius = deps.vertexPickRadius ?? 28;
    this.engine = new GestureEngine({
      smoothing: deps.smoothing ?? true,
      pinchTarget: (pointer) => this.classifyPinch(pointer),
    });
  }

  get state(): GestureState {
    return this.engine.state;
  }

  /** Feed one frame of landmarks from the worker (or the simulator). */
  process(hands: Parameters<GestureEngine["process"]>[0], timestamp: number): GestureSnapshot {
    const output = this.engine.process(hands, timestamp);
    return this.consume(output);
  }

  consume(output: GestureOutput): GestureSnapshot {
    const view = this.deps.view();
    const rect = this.deps.rect();
    const now = output.timestamp;
    this.deps.leases.sweep(now);

    if (output.pointer && rect) {
      this.currentClient = pointerToClient(output.pointer, rect);
    } else if (!output.pointer) {
      this.currentClient = null;
    }

    // If the hand flickers out for less than the 300 ms grace period, the
    // engine stays in a grab state; re-pick the pinch point so a returning
    // hand resumes under the same target instead of stalling silently.
    if (
      !this.pendingPick &&
      !this.grab &&
      output.pinching &&
      (output.state === "grab-vertex" || output.state === "grab-object") &&
      output.pointer
    ) {
      this.classifyPinch(output.pointer);
    }

    const contextTarget =
      this.pendingPick?.target ??
      (this.grab && !this.grab.suppressed ? this.grab.target : null);
    const events = this.adapter.update(output, {
      target: contextTarget,
      rayFor: (pointer) => {
        if (!rect || !view?.rayAt) return undefined;
        const client = pointerToClient(pointer, rect);
        return view.rayAt(client.x, client.y) ?? undefined;
      },
    });
    if (output.state !== "grab-vertex" && output.state !== "grab-object") {
      this.pendingPick = null;
    }

    for (const event of events) {
      if (event.kind === "grab-start") {
        this.beginGrab(event.target ?? null, output, view, rect);
      } else if (event.kind === "grab-move") {
        this.moveGrab(output, view, rect);
      } else if (event.kind === "grab-end") {
        this.endGrab(view);
      } else if (event.kind === "orbit") {
        if (!event.delta) continue;
        if (!view) continue;
        if (!this.deps.leases.request("camera", "gesture", now)) continue;
        this.deps.leases.renew("camera", "gesture", now);
        view.orbitBy(event.delta[0], event.delta[1]);
      }
    }

    // A held pinch must keep its lease alive on every processed frame, even
    // when the hand is still and no dead-zone-gated move is emitted. Without
    // this, a slow steady drag would expire after the 300 ms silence timeout.
    if (this.grab && !this.grab.suppressed) {
      const stillGrabbing =
        (output.state === "grab-vertex" || output.state === "grab-object") &&
        output.pinching;
      if (!stillGrabbing) {
        this.endGrab(view);
      } else if (!this.deps.leases.renew(this.grab.resource, "gesture", now)) {
        this.grab.suppressed = true;
        if (this.grab.kind === "vertex") view?.setVertexHighlight(null);
      } else if (this.grab.kind === "vertex") {
        view?.setVertexHighlight({
          objectId: this.grab.target.objectId,
          vertexIndex: this.grab.target.vertexIndex ?? 0,
        });
      }
    }

    this.handleTwoHand(output, view);

    if (output.state !== "rotate") {
      this.deps.leases.release("camera", "gesture");
    }

    if (output.state === "idle") {
      this.deps.leases.releaseAll("gesture");
      this.grab = null;
      this.twoHand = null;
      this.pendingPick = null;
      view?.setVertexHighlight(null);
      this.adapter.reset();
    }

    const snapshot = this.snapshot(output);
    this.deps.onState?.(snapshot);
    return snapshot;
  }

  reset(): void {
    this.deps.leases.releaseAll("gesture");
    this.grab = null;
    this.twoHand = null;
    this.pendingPick = null;
    this.currentClient = null;
    this.adapter.reset();
    this.engine.reset();
    this.deps.view()?.setVertexHighlight(null);
  }

  private classifyPinch(pointer: Vec2): "vertex" | "object" {
    const view = this.deps.view();
    const rect = this.deps.rect();
    if (!view || !rect) {
      this.pendingPick = null;
      return "object";
    }
    const client = pointerToClient(pointer, rect);
    const vertex = view.pickVertexAt(client.x, client.y, this.radius);
    if (vertex) {
      this.pendingPick = {
        target: { objectId: vertex.objectId, vertexIndex: vertex.vertexIndex },
        kind: "vertex",
        world: vertex.world,
        client,
      };
      return "vertex";
    }

    const hit = view.pickAt(client.x, client.y) ?? null;
    const selected = this.deps.getSelection()[0];
    const objectId = hit ?? selected ?? this.deps.getLastObjectId();
    if (!objectId) {
      this.pendingPick = null;
      return "object";
    }
    this.pendingPick = {
      target: { objectId },
      kind: "object",
      client,
    };
    return "object";
  }

  private beginGrab(
    target: { objectId: string; vertexIndex?: number } | null,
    output: GestureOutput,
    view: GestureViewport | null,
    rect: GestureRect | null,
  ): void {
    if (!target) return;
    const now = output.timestamp;
    const kind = output.state === "grab-vertex" ? "vertex" : "object";
    const resource: Resource =
      kind === "vertex"
        ? (`vertex:${target.objectId}:${target.vertexIndex ?? 0}` as const)
        : (`object:${target.objectId}` as const);
    const pending = this.pendingPick;
    this.pendingPick = null;

    if (!view || !rect || !this.deps.leases.request(resource, "gesture", now)) {
      this.grab = {
        kind,
        target,
        resource,
        sessionId: nextSession(kind),
        planeOrigin: [0, 0, 0],
        lastPoint: [0, 0, 0],
        suppressed: true,
        noticeShown: true,
      };
      return;
    }

    this.deps.select?.(target.objectId);

    if (kind === "vertex") {
      const world =
        pending?.world ??
        view.getVertexWorld(target.objectId, target.vertexIndex ?? 0) ??
        [0, 0, 0];
      view.setVertexHighlight({
        objectId: target.objectId,
        vertexIndex: target.vertexIndex ?? 0,
      });
      const client = pending?.client ?? this.currentClient ?? { x: 0, y: 0 };
      const hit = view.dragPointOnCameraPlane(client.x, client.y, world) ?? world;
      this.grab = {
        kind,
        target,
        resource,
        sessionId: this.deps.createSessionId?.("vertex-drag") ?? nextSession("vertex-drag"),
        planeOrigin: world,
        lastPoint: hit,
        suppressed: false,
        noticeShown: false,
      };
      return;
    }

    view.setVertexHighlight(null);
    const origin = view.getObjectWorldPosition(target.objectId) ?? [0, 0, 0];
    const client = pending?.client ?? this.currentClient ?? { x: 0, y: 0 };
    const hit = view.dragPointOnCameraPlane(client.x, client.y, origin) ?? origin;
    this.grab = {
      kind,
      target,
      resource,
      sessionId: this.deps.createSessionId?.("object-drag") ?? nextSession("object-drag"),
      planeOrigin: origin,
      lastPoint: hit,
      suppressed: false,
      noticeShown: true,
    };
  }

  private moveGrab(
    output: GestureOutput,
    view: GestureViewport | null,
    rect: GestureRect | null,
  ): void {
    const grab = this.grab;
    if (!grab || grab.suppressed || !view || !rect) return;
    const now = output.timestamp;
    // Renew every processed frame, not just movement frames: a slow, steady
    // pinch must keep ownership for as long as the hand holds it.
    if (!this.deps.leases.renew(grab.resource, "gesture", now)) {
      grab.suppressed = true;
      view.setVertexHighlight(null);
      return;
    }
    if (!this.currentClient) return;
    const point = view.dragPointOnCameraPlane(
      this.currentClient.x,
      this.currentClient.y,
      grab.planeOrigin,
    );
    if (!point) return;
    const deltaWorld: [number, number, number] = [
      point[0] - grab.lastPoint[0],
      point[1] - grab.lastPoint[1],
      point[2] - grab.lastPoint[2],
    ];
    if (Math.hypot(...deltaWorld) < 1e-4) return;
    grab.lastPoint = point;

    if (grab.kind === "vertex") {
      const object = this.deps.getObject(grab.target.objectId);
      if (!object) return;
      if (!object.baked && !grab.noticeShown) {
        grab.noticeShown = true;
        this.deps.onNotice?.(VERTEX_BAKE_NOTICE);
      }
      const local = view.worldDeltaToLocal(grab.target.objectId, deltaWorld);
      if (Math.hypot(...local) < 1e-6) return;
      this.deps.dispatch(
        [
          {
            type: "MOVE_VERTICES",
            target: grab.target.objectId,
            moves: [{ index: grab.target.vertexIndex ?? 0, delta: local }],
          },
        ],
        {
          source: "gesture",
          sessionId: grab.sessionId,
          label: `Move vertex of ${object.name}`,
        },
      );
      return;
    }

    const object = this.deps.getObject(grab.target.objectId);
    if (!object) return;
    this.deps.dispatch(
      [
        {
          type: "TRANSFORM",
          target: grab.target.objectId,
          translate: deltaWorld,
        },
      ],
      {
        source: "gesture",
        sessionId: grab.sessionId,
        label: `Move ${object.name}`,
      },
    );
  }

  private endGrab(view: GestureViewport | null): void {
    const grab = this.grab;
    if (!grab) return;
    this.deps.leases.release(grab.resource, "gesture");
    if (grab.kind === "vertex") view?.setVertexHighlight(null);
    this.grab = null;
  }

  private handleTwoHand(output: GestureOutput, view: GestureViewport | null): void {
    if (output.state !== "two-hand" || !output.twoHand) {
      if (this.twoHand) {
        this.deps.leases.release(this.twoHand.resource, "gesture");
        this.twoHand = null;
      }
      return;
    }

    if (!this.twoHand) {
      const objectId = this.deps.getSelection()[0] ?? this.deps.getLastObjectId();
      if (!objectId) return;
      const resource = `object:${objectId}` as const;
      const suppressed = !this.deps.leases.request(resource, "gesture", output.timestamp);
      if (!suppressed) this.deps.select?.(objectId);
      this.twoHand = {
        objectId,
        resource,
        sessionId: this.deps.createSessionId?.("two-hand") ?? nextSession("two-hand"),
        previousRatio: 1,
        previousAngle: 0,
        suppressed,
      };
      return;
    }

    const twoHand = this.twoHand;
    if (twoHand.suppressed || !output.twoHand) return;
    if (!this.deps.leases.renew(twoHand.resource, "gesture", output.timestamp)) {
      twoHand.suppressed = true;
      return;
    }
    const object = this.deps.getObject(twoHand.objectId);
    if (!object) return;

    const ratio = output.twoHand.ratio;
    const angle = output.twoHand.angleDelta;
    const scaleDelta = ratio / Math.max(1e-6, twoHand.previousRatio);
    const angleDelta = wrapAngle(angle - twoHand.previousAngle);
    const significantScale = Math.abs(scaleDelta - 1) > 0.02;
    const significantAngle = Math.abs(angleDelta) > 0.02;
    if (!significantScale && !significantAngle) return;

    twoHand.previousRatio = ratio;
    twoHand.previousAngle = angle;
    const degrees = (angleDelta * 180) / Math.PI;
    this.deps.dispatch(
      [
        {
          type: "TRANSFORM",
          target: twoHand.objectId,
          ...(significantScale ? { scaleBy: [scaleDelta, scaleDelta, scaleDelta] as [number, number, number] } : {}),
          ...(significantAngle ? { rotate: [0, 0, degrees] as [number, number, number] } : {}),
        },
      ],
      {
        source: "gesture",
        sessionId: twoHand.sessionId,
        label: `Scale and rotate ${object.name}`,
      },
    );
    void view;
  }

  private snapshot(output: GestureOutput): GestureSnapshot {
    const target =
      this.grab && !this.grab.suppressed
        ? this.grab.target
        : this.twoHand && !this.twoHand.suppressed
          ? { objectId: this.twoHand.objectId }
          : null;
    return {
      state: output.state,
      handCount: output.handCount,
      pointer: output.pointer,
      pinching: output.pinching,
      pinchRatio: output.pinchRatio,
      openPalm: output.openPalm,
      fist: output.fist,
      target,
    };
  }
}
