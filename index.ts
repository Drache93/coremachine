import Hypercore from "hypercore";
import { Duplex, type DuplexEvents } from "streamx";

const MAX_HOPS = 100;
const INIT_EVENT = { type: "coremachine.init", value: undefined } as const;

export type AnyEvent = { type: string; value: any; output?: any; error?: any };

export type EventOf<EMap> = {
  [K in keyof EMap & string]: { type: K; value: EMap[K] };
}[keyof EMap & string];

export type ActionArgs<C, E> = { context: C; event: E; params: any };
export type GuardArgs<C, E> = { context: C; event: E; params: any };

export type ActionImpl<C, E> = (args: ActionArgs<C, E>) => void | Promise<void>;
export type GuardImpl<C, E> = (args: GuardArgs<C, E>) => boolean;
export type ActorImpl<C> = (args: { input: any; context: C }) => any;

export type ActionRef<C, E> =
  ActionImpl<C, E> | string | { type: string; params?: unknown };

export type GuardCombinator = {
  $: "and" | "or" | "not";
  guards: GuardRef<any, any>[];
};

export type GuardRef<C, E> =
  | GuardImpl<C, E>
  | string
  | { type: string; params?: unknown }
  | GuardCombinator;

export type Transition<C, E> = {
  target?: string;
  guard?: GuardRef<C, E>;
  actions?: ActionRef<C, E> | ActionRef<C, E>[];
  description?: string;
};

export type Transitions<C, E> = Transition<C, E> | Transition<C, E>[];

export type InvokeConfig<C, E> = {
  src: string | ActorImpl<C>;
  input?: (args: { context: C; event: E }) => any;
  onDone?: Transitions<C, AnyEvent>;
  onError?: Transitions<C, AnyEvent>;
};

export type EventHandlers<C, EMap> = {
  [K in keyof EMap & string]?: Transitions<C, { type: K; value: EMap[K] }>;
};

export type StateNode<C, EMap> = {
  entry?: ActionRef<C, EventOf<EMap>> | ActionRef<C, EventOf<EMap>>[];
  exit?: ActionRef<C, EventOf<EMap>> | ActionRef<C, EventOf<EMap>>[];
  tags?: string[];
  on?: EventHandlers<C, EMap>;
  always?: Transitions<C, EventOf<EMap>>;
  invoke?: InvokeConfig<C, EventOf<EMap>>;
};

export type MachineConfig<
  C extends Record<string, any> = Record<string, any>,
  EMap extends Record<string, any> = Record<string, any>,
  S extends Record<string, StateNode<C, EMap>> = Record<
    string,
    StateNode<C, EMap>
  >,
> = {
  initial: keyof S;
  context: C;
  types?: { events?: EMap };
  states: S;
  on?: EventHandlers<C, NoInfer<EMap>>;
  guards?: Record<string, GuardImpl<C, EventOf<EMap>>>;
  actions?: Record<string, ActionImpl<C, EventOf<EMap>>>;
  actors?: Record<string, ActorImpl<C>>;
};

export type AnyMachine = MachineConfig<any, any, any>;

export type ExtractContext<T> =
  T extends MachineConfig<infer C, any, any> ? C : never;

export type ExtractStates<T> =
  T extends MachineConfig<any, any, infer S> ? keyof S : never;

export type ExtractEvents<T> =
  T extends MachineConfig<any, infer EMap, any> ? EMap : never;

export type ExtractActions<T> = keyof ExtractEvents<T> & string;

export type ActionMessage<T extends AnyMachine> = {
  [K in ExtractActions<T>]: [ExtractEvents<T>[K]] extends [undefined]
    ? { action: K; value?: ExtractEvents<T>[K] }
    : { action: K; value: ExtractEvents<T>[K] };
}[ExtractActions<T>];

export type OptionalEventKeys<T> = {
  [K in ExtractActions<T>]: [ExtractEvents<T>[K]] extends [undefined]
    ? K
    : never;
}[ExtractActions<T>];

export type RequiredEventKeys<T> = Exclude<
  ExtractActions<T>,
  OptionalEventKeys<T>
>;

export type ActionResult<T> = {
  state: ExtractStates<T>;
  context: ExtractContext<T>;
};

export type StateMessage<T extends AnyMachine> = {
  previousState?: ExtractStates<T> | null;
  state: ExtractStates<T>;
  context: ExtractContext<T>;
  tags?: string[];
};

export function createMachine<
  C extends Record<string, any>,
  EMap extends Record<string, any> = Record<string, any>,
  S extends Record<string, StateNode<C, EMap>> = Record<
    string,
    StateNode<C, EMap>
  >,
>(config: MachineConfig<C, EMap, S>): MachineConfig<C, EMap, S> {
  return config;
}

type AssignSpec<C, E> =
  | ((args: { context: C; event: E }) => Partial<C>)
  | { [K in keyof C]?: C[K] | ((args: { context: C; event: E }) => C[K]) };

export function assign<C extends Record<string, any> = any, E = AnyEvent>(
  spec: AssignSpec<C, E>,
): ActionImpl<C, E> {
  return ({ context, event }) => {
    if (typeof spec === "function") {
      const patch = spec({ context, event });
      if (patch) Object.assign(context, patch);
      return;
    }
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(spec)) {
      patch[key] =
        typeof value === "function" ? value({ context, event }) : value;
    }
    Object.assign(context, patch);
  };
}

export function and(guards: GuardRef<any, any>[]): GuardCombinator {
  return { $: "and", guards };
}

export function or(guards: GuardRef<any, any>[]): GuardCombinator {
  return { $: "or", guards };
}

export function not(guard: GuardRef<any, any>): GuardCombinator {
  return { $: "not", guards: [guard] };
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function doneEvent(output: unknown): AnyEvent {
  return { type: "done", value: undefined, output };
}

function errorEvent(error: unknown): AnyEvent {
  return { type: "error", value: undefined, error };
}

type AnyGuardRef = GuardRef<any, AnyEvent>;
type AnyActionRef = ActionRef<any, AnyEvent>;
type AnyTransition = Transition<any, AnyEvent>;
type AnyTransitions = Transitions<any, AnyEvent>;

interface CoremachineOptions {
  eager?: boolean;
}

export interface CoremachineEvents<T extends AnyMachine> extends DuplexEvents {
  data: [data: StateMessage<T>];
}

export class Coremachine<T extends AnyMachine> extends Duplex<
  CoremachineEvents<T>
> {
  private _core: Hypercore;
  private _machine: T;
  private _state: string;
  private _context: ExtractContext<T>;
  private _currentIndex: number | null = null;
  private _eager = false;
  private _seq = 0;
  private _opening: Promise<void> | null = null;
  private _opened = false;
  private _queue: Promise<any> = Promise.resolve();

  constructor(core: Hypercore, machine: T, opts: CoremachineOptions = {}) {
    super();
    this._core = core;
    this._machine = machine;
    this._state = machine.initial as string;
    this._context = structuredClone(machine.context);
    this._eager = Boolean(opts.eager);
  }

  private _node(name: string = this._state): StateNode<any, any> | undefined {
    return this._machine.states[name];
  }

  private _emit(previousState: string | null): void {
    this.push({
      previousState,
      state: this._state,
      context: this._context,
      tags: this._node()?.tags,
    });
  }

  private _enqueue<R>(fn: () => Promise<R>): Promise<R> {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private _actorFor(invoke: InvokeConfig<any, any>): ActorImpl<any> {
    const src =
      typeof invoke.src === "function"
        ? invoke.src
        : this._machine.actors?.[invoke.src];
    if (!src) throw new Error(`Unknown actor: ${invoke.src}`);
    return src;
  }

  private _resolveParams(params: unknown, event: AnyEvent): unknown {
    return typeof params === "function"
      ? params({ context: this._context, event })
      : params;
  }

  private _evalGuard(guard: AnyGuardRef | undefined, event: AnyEvent): boolean {
    if (guard === undefined || guard === null) return true;

    if (typeof guard === "function") {
      return Boolean(
        guard({ context: this._context, event, params: undefined }),
      );
    }

    if (typeof guard === "string") {
      const impl = this._machine.guards?.[guard];
      if (!impl) throw new Error(`Unknown guard: ${guard}`);
      return Boolean(
        impl({ context: this._context, event, params: undefined }),
      );
    }

    if ("$" in guard) {
      if (guard.$ === "and")
        return guard.guards.every((g) => this._evalGuard(g, event));
      if (guard.$ === "or")
        return guard.guards.some((g) => this._evalGuard(g, event));
      return !this._evalGuard(guard.guards[0], event);
    }

    const impl = this._machine.guards?.[guard.type];
    if (!impl) throw new Error(`Unknown guard: ${guard.type}`);
    return Boolean(
      impl({
        context: this._context,
        event,
        params: this._resolveParams(guard.params, event),
      }),
    );
  }

  private async _runActions(
    actions: AnyActionRef | AnyActionRef[] | undefined,
    event: AnyEvent,
  ): Promise<void> {
    if (!actions) return;
    const list = Array.isArray(actions) ? actions : [actions];

    for (const ref of list) {
      if (typeof ref === "function") {
        await ref({ context: this._context, event, params: undefined });
        continue;
      }

      const name = typeof ref === "string" ? ref : ref.type;
      const impl = this._machine.actions?.[name];
      if (!impl) throw new Error(`Unknown action: ${name}`);

      const params =
        typeof ref === "string"
          ? undefined
          : this._resolveParams(ref.params, event);

      await impl({ context: this._context, event, params });
    }
  }

  private _pick(
    candidates: AnyTransitions | undefined,
    event: AnyEvent,
  ): AnyTransition | undefined {
    if (!candidates) return undefined;
    const list = Array.isArray(candidates) ? candidates : [candidates];
    for (const transition of list) {
      if (this._evalGuard(transition.guard, event)) return transition;
    }
    return undefined;
  }

  private async _microstep(
    transition: AnyTransition,
    event: AnyEvent,
  ): Promise<void> {
    const previousState = this._state;
    const previousSeq = this._seq;
    const snapshot = structuredClone(this._context);

    try {
      if (transition.target) {
        await this._runActions(this._node()?.exit, event);
      }

      await this._runActions(transition.actions, event);

      if (transition.target) {
        if (!this._node(transition.target)) {
          throw new Error(`Unknown target state: ${transition.target}`);
        }
        this._state = transition.target;
        this._seq++;
        await this._runActions(this._node()?.entry, event);

        const invoke = this._node()?.invoke;
        if (invoke) this._actorFor(invoke);
      }

      await this._core.append({
        state: this._state,
        context: this._context,
        tags: this._node()?.tags,
      });
      this._currentIndex = null;
    } catch (err) {
      this._state = previousState;
      this._seq = previousSeq;
      this._context = snapshot;
      throw err;
    }

    this._emit(previousState);

    if (transition.target && this._node()?.invoke) this._fireInvoke(event);
  }

  private async _alwaysLoop(event: AnyEvent): Promise<void> {
    for (let hops = 0; ; hops++) {
      if (hops > MAX_HOPS) {
        throw new Error(
          `always loop exceeded ${MAX_HOPS} hops in state ${this._state}`,
        );
      }
      const transition = this._pick(this._node()?.always, event);
      if (!transition) break;
      await this._microstep(transition, event);
    }
  }

  private _fireInvoke(event: AnyEvent): void {
    const invoke = this._node()?.invoke;
    if (!invoke) return;

    const seq = this._seq;
    const src = this._actorFor(invoke);

    let input: unknown;
    try {
      input = invoke.input?.({ context: this._context, event });
    } catch (error) {
      this._settleInvoke(invoke.onError, {
        seq,
        event: errorEvent(error),
        error,
      });
      return;
    }

    Promise.resolve(src({ input, context: this._context })).then(
      (output) =>
        this._settleInvoke(invoke.onDone, { seq, event: doneEvent(output) }),
      (error) =>
        this._settleInvoke(invoke.onError, {
          seq,
          event: errorEvent(error),
          error,
        }),
    );
  }

  private _settleInvoke(
    candidates: AnyTransitions | undefined,
    opts: { seq: number; event: AnyEvent; error?: unknown },
  ): Promise<void> {
    return this._enqueue(async () => {
      if (opts.seq !== this._seq) return;

      try {
        const transition = this._pick(candidates, opts.event);
        if (!transition) {
          if ("error" in opts) this.emit("error", toError(opts.error));
          return;
        }
        await this._microstep(transition, opts.event);
        await this._alwaysLoop(opts.event);
      } catch (err) {
        this.emit("error", toError(err));
      }
    });
  }

  private _ensureOpen(): Promise<void> {
    if (!this._opening) this._opening = this._boot();
    return this._opening;
  }

  private async _boot(): Promise<void> {
    await this._core.ready();

    let previousState: string | null = null;

    if (this._core.length > 0) {
      const last = await this._core.get(this._core.length - 1);
      previousState = last.state;
      this._state = last.state;
      this._context = last.context;
    } else {
      this._state = this._machine.initial as string;
      await this._runActions(this._node()?.entry, INIT_EVENT);
    }

    if (this._node()?.invoke) this._fireInvoke(INIT_EVENT);
    await this._enqueue(() => this._alwaysLoop(INIT_EVENT));

    if (this._eager) this._emit(previousState);

    this._opened = true;
  }

  _open(cb: (err?: Error | null) => void): void {
    this._ensureOpen().then(() => cb(), cb);
  }

  _write(chunk: ActionMessage<T>, cb: (err?: Error | null) => void): void {
    this.action(chunk.action, chunk.value)
      .then(() => cb())
      .catch(cb);
  }

  _read(cb: (err?: Error | null) => void): void {
    cb();
  }

  _destroy(cb: (err?: Error | null) => void): void {
    this._core.close().then(() => cb(), cb);
  }

  async action<K extends OptionalEventKeys<T>>(
    type: K,
    value?: ExtractEvents<T>[K],
  ): Promise<ActionResult<T>>;
  async action<K extends RequiredEventKeys<T>>(
    type: K,
    value: ExtractEvents<T>[K],
  ): Promise<ActionResult<T>>;
  async action(type: string, value?: any): Promise<ActionResult<T>> {
    if (!this._opened) await this._ensureOpen();

    const event: AnyEvent = { type, value };

    return this._enqueue(async () => {
      const candidates =
        this._node()?.on?.[type as string] ??
        this._machine.on?.[type as string];

      if (!candidates) {
        throw new Error(
          `Invalid action: ${String(type)} for state ${this._state}`,
        );
      }

      const transition = this._pick(candidates, event);
      if (transition) {
        await this._microstep(transition, event);
        await this._alwaysLoop(event);
      }

      return { state: this.state, context: this._context };
    });
  }

  async forward(): Promise<void> {
    if (this._currentIndex === null) return;

    const newIndex = this._currentIndex + 1;

    if (newIndex < this._core.length) {
      const nextState = await this._core.get(newIndex);
      this._state = nextState.state;
      this._context = nextState.context;
      this._currentIndex = newIndex;
    }
  }

  async backward(): Promise<void> {
    const newIndex =
      this._currentIndex === null
        ? this._core.length - 2
        : this._currentIndex - 1;

    if (this._core.length > newIndex && newIndex >= 0) {
      const lastState = await this._core.get(newIndex);
      this._state = lastState.state;
      this._context = lastState.context;
      this._currentIndex = newIndex;
    }
  }

  truncate(newLength: number): Promise<void> {
    this._currentIndex = null;
    return this._core.truncate(newLength);
  }

  get state(): ExtractStates<T> {
    return this._state as ExtractStates<T>;
  }

  get context(): ExtractContext<T> {
    return this._context;
  }

  get tags(): string[] {
    return this._node()?.tags ?? [];
  }

  get isEmpty(): boolean {
    return this._core.length === 0;
  }

  hasTag(tag: string): boolean {
    return this.tags.includes(tag);
  }

  getAvailableActions(): Array<ExtractActions<T>> {
    const keys = new Set([
      ...Object.keys(this._node()?.on ?? {}),
      ...Object.keys(this._machine.on ?? {}),
    ]);
    return [...keys] as Array<ExtractActions<T>>;
  }
}
