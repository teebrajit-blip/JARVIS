import {
  PingResultSchema,
  RequestEnvelopeSchema,
  ResponseEnvelopeSchema,
  ServerEventSchema,
  type PingResult,
  type ServerEvent,
} from "@jervis/schemas";

/** Where the core service listens, and the per-launch token Rust handed us. */
export interface CoreEndpoint {
  url: string;
  token: string;
}

export type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

/** An error returned by the core service, not a transport failure. */
export class CoreCallError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "CoreCallError";
  }
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  startedAt: number;
}

export interface CoreClientOptions {
  endpoint: CoreEndpoint;
  /**
   * Called before every (re)connect attempt. The shell gives the core a new
   * port and token whenever it restarts it, so reusing a cached endpoint after
   * a crash would retry forever against a dead socket.
   */
  endpointProvider?: () => Promise<CoreEndpoint>;
  /** Notified whenever `endpointProvider` returns a different endpoint. */
  onEndpoint?: (endpoint: CoreEndpoint) => void;
  /** Per-call timeout. Local commands should answer in single-digit ms. */
  timeoutMs?: number;
  /** How many consecutive failed connection attempts before giving up. */
  retryLimit?: number;
  /** Injectable for tests; defaults to the platform WebSocket. */
  socketFactory?: (url: string) => WebSocket;
  onState?: (state: ConnectionState) => void;
  onEvent?: (event: ServerEvent) => void;
  onLatency?: (ms: number) => void;
  onProtocolError?: (message: string) => void;
}

/**
 * Thin JSON-RPC style client for the loopback core socket.
 *
 * Every outgoing envelope and every incoming envelope/event is validated with
 * the generated Zod schemas (invariant 7: validate at every trust boundary).
 */
export class CoreClient {
  private readonly options: Required<Pick<CoreClientOptions, "timeoutMs" | "retryLimit">> & CoreClientOptions;
  private readonly pending = new Map<string, PendingCall>();
  private endpoint: CoreEndpoint;
  private socket: WebSocket | null = null;
  private closedByUser = false;
  private attempts = 0;
  private opening = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private state: ConnectionState = "closed";

  constructor(options: CoreClientOptions) {
    this.options = {
      timeoutMs: 5000,
      retryLimit: 10,
      ...options,
    };
    this.endpoint = options.endpoint;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  connect(): void {
    this.closedByUser = false;
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    void this.open();
  }

  reconnect(): void {
    this.closedByUser = false;
    this.attempts = 0;
    this.clearReconnectTimer();
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED) {
      this.socket = null;
      void this.open();
    }
  }

  /** Calls a method and resolves with its validated result payload. */
  async call(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error("Core is not connected");
    }

    const id = `req-${++this.seq}-${Date.now().toString(36)}`;
    const request = RequestEnvelopeSchema.parse({ id, method, params });
    const socket = this.socket;

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Core did not answer ${method} within ${this.options.timeoutMs} ms`));
      }, this.options.timeoutMs);

      this.pending.set(id, {
        resolve,
        reject,
        timer,
        startedAt: performance.now(),
      });

      try {
        socket.send(JSON.stringify(request));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Phase 1 acceptance call: round-trip a ping. */
  async ping(echo?: string): Promise<PingResult> {
    const result = await this.call("ping", echo ? { echo } : undefined);
    return PingResultSchema.parse(result);
  }

  close(code = 1000, reason = "client closing"): void {
    this.closedByUser = true;
    this.clearReconnectTimer();
    this.rejectPending(new Error("Core client closed"));
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      try {
        socket.close(code, reason);
      } catch {
        // already closing
      }
    }
    this.setState("closed");
  }

  /**
   * Resolve the current endpoint, then open a socket. The core is restarted
   * with a fresh port and token, so every attempt re-reads the endpoint from
   * the shell before dialling.
   */
  private async open(): Promise<void> {
    if (this.opening || this.closedByUser) return;
    this.opening = true;

    try {
      this.setState(this.attempts > 0 ? "reconnecting" : "connecting");

      const provider = this.options.endpointProvider;
      if (provider) {
        try {
          const endpoint = await provider();
          if (this.closedByUser) return;
          if (endpoint.url !== this.endpoint.url || endpoint.token !== this.endpoint.token) {
            this.endpoint = endpoint;
            this.options.onEndpoint?.(endpoint);
          }
        } catch (error) {
          if (this.closedByUser) return;
          this.options.onProtocolError?.(
            `Could not resolve the core endpoint: ${error instanceof Error ? error.message : String(error)}`,
          );
          this.opening = false;
          this.retryLater();
          return;
        }
      }

      this.openSocket();
    } finally {
      this.opening = false;
    }
  }

  private openSocket(): void {
    this.setState(this.attempts > 0 ? "reconnecting" : "connecting");

    const url = new URL(this.endpoint.url);
    url.searchParams.set("token", this.endpoint.token);

    let socket: WebSocket;
    try {
      socket =
        this.options.socketFactory?.(url.toString()) ??
        new WebSocket(url.toString());
    } catch (error) {
      this.retryLater();
      this.options.onProtocolError?.(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      this.attempts = 0;
      this.setState("open");
    };
    socket.onmessage = (event) => this.handleMessage(String(event.data));
    socket.onerror = () => {
      // Browsers do not expose transport error details; onclose follows.
    };
    socket.onclose = (event) => this.handleClose(event.code, event.reason);
  }

  private handleMessage(text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.options.onProtocolError?.("Received non-JSON data from core");
      return;
    }

    const record = raw as Record<string, unknown> | null;
    if (record && typeof record === "object" && typeof record.id === "string") {
      const parsed = ResponseEnvelopeSchema.safeParse(raw);
      if (!parsed.success) {
        this.options.onProtocolError?.(`Invalid response: ${parsed.error.message}`);
        return;
      }
      const { id, result, error } = parsed.data;
      const pending = this.pending.get(id);
      if (!pending) return;

      this.pending.delete(id);
      clearTimeout(pending.timer);

      if (error) {
        pending.reject(new CoreCallError(error.code, error.message));
        return;
      }
      this.options.onLatency?.(Math.round(performance.now() - pending.startedAt));
      pending.resolve(result);
      return;
    }

    const event = ServerEventSchema.safeParse(raw);
    if (!event.success) {
      this.options.onProtocolError?.("Invalid event from core");
      return;
    }
    this.options.onEvent?.(event.data);
  }

  private handleClose(code: number, reason: string): void {
    this.socket = null;
    this.rejectPending(
      new Error(`Core connection closed (${code}${reason ? `: ${reason}` : ""})`),
    );

    if (this.closedByUser) {
      this.setState("closed");
      return;
    }
    this.retryLater();
  }

  private retryLater(): void {
    if (this.attempts >= this.options.retryLimit) {
      this.setState("closed");
      this.options.onProtocolError?.(
        `Could not reach the core after ${this.options.retryLimit} attempts.`,
      );
      return;
    }

    const delay = Math.min(500 * 2 ** this.attempts, 10_000);
    this.attempts += 1;
    this.setState("reconnecting");

    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.open();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.options.onState?.(state);
  }
}
