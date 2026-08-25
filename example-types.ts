import { createMachine, Coremachine, assign, and, not } from "./index";

type Todo = { id: string; text: string; completed: boolean };
type Filter = "all" | "active" | "completed";

type TodoContext = {
  todos: Todo[];
  filter: Filter;
  error: string;
  savedAt: number;
};

const initialContext: TodoContext = {
  todos: [],
  filter: "all",
  error: "",
  savedAt: 0,
};

const todoMachine = createMachine({
  initial: "idle",
  context: initialContext,
  types: {} as {
    events: {
      "todo.add": { text: string };
      "todo.toggle": { id: string };
      "todo.setFilter": { filter: Filter };
      "todo.submit": undefined;
      "todo.clear": undefined;
    };
  },
  guards: {
    isEmpty: ({ context }) => context.todos.length === 0,
    isBusy: () => false,
  },
  actions: {
    log: ({ params }) => console.log(params),
  },
  actors: {
    save: async ({ input }: { input: { todos: Todo[] } }) => {
      return { count: input.todos.length };
    },
  },
  on: {
    "todo.clear": {
      target: "idle",
      actions: assign({ todos: () => [], error: () => "" }),
    },
  },
  states: {
    idle: {
      tags: ["isIdle"],
      on: {
        "todo.add": {
          target: "idle",
          actions: assign({
            todos: ({ context, event }) => [
              ...context.todos,
              { id: Math.random().toString(), text: event.value.text, completed: false },
            ],
          }),
        },
        "todo.toggle": {
          target: "idle",
          actions: ({ context, event }) => {
            const todo = context.todos.find((t) => t.id === event.value.id);
            if (todo) todo.completed = !todo.completed;
          },
        },
        "todo.setFilter": {
          target: "idle",
          actions: assign({ filter: ({ event }) => event.value.filter }),
        },
        "todo.submit": [
          { guard: and(["isEmpty", not("isBusy")]), target: "error" },
          { target: "saving" },
        ],
      },
    },
    saving: {
      tags: ["isSaving"],
      invoke: {
        src: "save",
        input: ({ context }) => ({ todos: context.todos }),
        onDone: {
          target: "idle",
          actions: assign({ savedAt: () => Date.now() }),
        },
        onError: {
          target: "error",
          actions: [
            { type: "log", params: "save failed" },
            assign({ error: () => "save failed" }),
          ],
        },
      },
    },
    error: {
      tags: ["hasError"],
      entry: {
        type: "log",
        params: ({ context }: { context: TodoContext }) =>
          `error: ${context.error}`,
      },
      always: [{ guard: not("isEmpty"), target: "idle" }],
    },
  },
});

function createTodoHelper(coremachine: Coremachine<typeof todoMachine>) {
  return {
    addTodo: (text: string) => coremachine.action("todo.add", { text }),

    toggleTodo: (id: string) => coremachine.action("todo.toggle", { id }),

    setFilter: (filter: Filter) =>
      coremachine.action("todo.setFilter", { filter }),

    submit: () => coremachine.action("todo.submit"),

    clear: () => coremachine.action("todo.clear"),

    getFilteredTodos: () => {
      const { todos, filter } = coremachine.context;
      switch (filter) {
        case "active":
          return todos.filter((t) => !t.completed);
        case "completed":
          return todos.filter((t) => t.completed);
        default:
          return todos;
      }
    },

    getStats: () => ({
      total: coremachine.context.todos.length,
      completed: coremachine.context.todos.filter((t) => t.completed).length,
      active: coremachine.context.todos.filter((t) => !t.completed).length,
    }),
  };
}

export { todoMachine, createTodoHelper };
