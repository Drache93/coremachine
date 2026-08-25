# Coremachine

A type-safe state machine built on top of Hypercore for distributed, append-only state management. Coremachine combines the power of state machines (xstate-style: guards, actions, invoked actors, tags) with the reliability and synchronization capabilities of Hypercore.

Coremachine extends a Duplex stream — write actions in, read state changes out.

## Features

- 🔒 **Type Safety**: Full TypeScript support with automatic type inference from `types.events`
- 🌐 **Distributed**: Built on Hypercore for peer-to-peer state synchronization
- 📝 **Append-Only**: Immutable state history with complete audit trail, forward/backward replay
- 🎯 **State Machine**: Guards, actions, invoked actors, tags, `always` transitions
- 🔀 **Streamable**: Duplex stream interface — pipe actions in, pipe state out
- 📦 **Lightweight**: Minimal dependencies, maximum functionality

## Installation

```bash
npm install coremachine
```

## Quick Start

```javascript
import Corestore from "corestore";
import { createMachine, Coremachine, assign } from "coremachine";

const definition = createMachine({
  initial: "idle",
  context: { running: false, counter: 0 },
  states: {
    idle: {
      on: {
        start: {
          target: "running",
          actions: assign({ running: () => true, counter: ({ event }) => event.value }),
        },
      },
    },
    running: {
      on: {
        increment: { actions: assign({ counter: ({ context }) => context.counter + 1 }) },
        stop: { target: "idle", actions: assign({ running: () => false }) },
      },
    },
  },
});

const store = new Corestore("./store");
const cube = new Coremachine(
  store.get({ name: "coremachine", valueEncoding: "json" }),
  definition,
);

await cube.action("start", 1);
console.log(cube.state, cube.context); // "running", { running: true, counter: 1 }

cube.write({ action: "increment" });

cube.on("data", ({ state, context }) => {
  console.log(state, context);
});
```

## Core Concepts

### State Machine Definition

```javascript
const definition = createMachine({
  initial: "stateName",
  context: { /* shared data */ },
  types: {} as { events: { EVENT_NAME: PayloadType } }, // TS only
  guards: { guardName: ({ context, event, params }) => boolean },
  actions: { actionName: ({ context, event, params }) => void },
  actors: { actorName: async ({ input, context }) => result },
  on: { /* root-level fallback transitions, tried when the state has no match */ },
  states: {
    stateName: {
      tags: ["someTag"],
      entry: [ /* action refs, run on enter */ ],
      exit: /* action ref, run on exit */,
      on: {
        EVENT_NAME: { target: "nextState", actions: [ /* action refs */ ] },
      },
      always: [ /* transitions tried after every settle, until none match */ ],
      invoke: { src: "actorName", input, onDone, onError },
    },
  },
});
```

### Actions

An action ref is one of:
- an inline function `({ context, event, params }) => {}`
- a string naming an entry in `actions`
- `{ type: "name", params: value | (({ context, event }) => value) }`

Single ref or an array of refs. `assign` is the built-in helper:

```javascript
assign({ count: ({ context }) => context.count + 1 })   // per-key
assign(({ context, event }) => ({ count: event.value })) // patch object
```

Both forms compute every value against the context as it was when the `assign` started, then apply the whole patch at once — one key's updater never sees another key's new value.

You can also mutate `context` directly in a plain function instead of `assign` — both are supported.

### Guards

Same three ref forms as actions, plus combinators, all nestable and mixable with inline functions:

```javascript
guard: and(["isEmpty", not("isBusy")])
guard: or([myInlineGuard, "hasItems"])
```

### Transitions

```javascript
on: {
  EVENT: { target: "next" },                 // no actions
  EVENT: { actions: assign({ ... }) },        // no target = internal transition (no exit/entry, still appends)
  EVENT: [
    { guard: "cond", target: "a" },
    { target: "b" },                          // fallback
  ],
}
```

An event whose candidates all fail their guards is a silent no-op.

### Tags

```javascript
idle: { tags: ["isIdle"] }
```

`cube.tags`, `cube.hasTag("isIdle")`.

### `always`

Transitions tried right after any settle, in the resulting state, looping until nothing matches. Throws past 100 hops.

```javascript
running: {
  always: [{ guard: "atLimit", target: "idle" }],
}
```

### `invoke`

```javascript
saving: {
  invoke: {
    src: "save", // string into `actors`, or an inline async fn
    input: ({ context }) => ({ todos: context.todos }),
    onDone: { target: "idle", actions: assign({ saved: ({ event }) => event.output }) },
    onError: { target: "error", actions: { type: "log", params: "save failed" } },
  },
}
```

The actor fires after the microstep that enters the invoking state settles (including on boot, if the restored state has an `invoke`). If the machine transitions away before the actor resolves, its result is dropped — only the invocation whose state is still current when it settles applies its `onDone`/`onError`.

### Microstep order

Per transition: **exit → transition actions → entry → append (history row) → invoke → always**. Every settled state — including internal transitions with no target — is appended, so replay history is complete.

`invoke` fires before the `always` loop runs, so a state that an `always` immediately leaves still starts its actor. The actor's result is dropped once the machine has moved on, but the side effect already happened — don't put an `invoke` on a state you expect `always` to pass straight through.

Transitions are serialized: an `action()` call and a resolving `invoke` never interleave, even when your actions are async. Each waits for the one before it to settle.

### Duplex Stream Interface

```javascript
cube.write({ action: "start", value: 1 });
cube.on("data", ({ previousState, state, context, tags }) => {
  console.log(state, context);
});
actionSource.pipe(cube).pipe(stateConsumer);
```

The stream opens lazily on first read/write, restoring the latest state from the underlying Hypercore. Restoring a non-empty core loads the last row verbatim and does **not** re-run `entry` for that state. A pending `invoke` at the restored state IS re-fired on boot.

## API Reference

### `createMachine(config)`

- `config.initial` (string)
- `config.context` (object)
- `config.types.events` (TS only): `{ EVENT: PayloadType }` map, drives `action()`'s type checking
- `config.guards` / `config.actions` / `config.actors`: named registries referenced by string from transitions
- `config.on`: root-level fallback transitions, tried when the current state has no handler for the event
- `config.states`: state definitions (`tags`, `entry`, `exit`, `on`, `always`, `invoke`)

### `assign(spec)`

Per-key object of values/functions, or a function returning a partial context patch.

### `and(guards)` / `or(guards)` / `not(guard)`

Guard combinators, nestable.

### `new Coremachine(hypercore, definition, opts?)`

- `hypercore`: a Hypercore instance with JSON encoding
- `opts.eager` (boolean): push the restored state immediately on open, even with no new action

### Instance Methods

- `await cube.action(eventType, value?)` — trigger a transition directly, returns `{ state, context }`
- `cube.write({ action, value? })` — same, via the stream's writable side
- `await cube.forward()` / `await cube.backward()` — step through history. `backward()` from the live head moves to the row before it; `forward()` from the live head does nothing, since there is nothing ahead. Any `action()` or `truncate()` returns the cursor to the live head
- `cube.truncate(newLength)` — truncate the underlying Hypercore
- `cube.hasTag(tag)` — check current state's tags
- `cube.getAvailableActions()` — event names handled by the current state (plus root `on`)
- `await cube.destroy()` — close the underlying core

### Properties

- `cube.state`, `cube.context`, `cube.tags`, `cube.isEmpty`

### Stream Events

- `data`: `{ previousState, state, context, tags }` on every settled transition
- `error`: emitted when an invoke's `onDone`/`onError` has no matching guarded transition and the invoke rejected

## Limitations

Actor (`invoke`) results are **not** replayed. `forward()`/`backward()` only replay the appended `{ state, context, tags }` rows — side effects from `actors` are not deterministic on replay and will not re-fire or re-resolve.

## Migrating from 1.x

**Transition shape.** `on: { EVENT: { target, action(ctx, value) } }` is gone. Actions now take a single `{ context, event, params }` object and read the payload off `event.value`:

```javascript
// 1.x
on: { EVENT: { target: "next", action: (ctx, value) => { ctx.x = value } } }

// 2.x
on: { EVENT: { target: "next", actions: assign({ x: ({ event }) => event.value }) } }
```

**Removed:**
- `inferActions` / `Infer` — type the machine via `types: {} as { events: {...} }` and consume it through `Coremachine<typeof machine>` instead.
- The `on.enter` / `on.exit` hack — use `entry` / `exit` on the state node.
- `states.all` pseudo-state — use root-level `on` for fallback transitions instead.

**Cores are forward-compatible.** A 1.x core replays fine under a 2.x machine as long as every state name it recorded still exists in the new `states` config — `forward()`/`backward()` only read back `{ state, context, tags }` rows, they don't re-run the old shape.

## Running examples / tests

`bun` crashes on corestore's NAPI module, so examples and tests run under Node's native TS stripping:

```bash
node --experimental-strip-types --no-warnings example.ts
node --no-warnings example.js   # after `npm run build`, since it imports dist/
```

## Use Cases

- **Distributed Applications**: Synchronize application state across multiple peers
- **Audit Logging**: Maintain immutable history of all state changes
- **Collaborative Tools**: Build real-time collaborative applications
- **IoT Networks**: Coordinate state across distributed IoT devices

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

MIT

---

Built with ❤️ using [Hypercore](https://github.com/holepunchto/hypercore)
