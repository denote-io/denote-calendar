import type {
  PluginActivationContext,
  PluginCalendarProvider,
  PluginCommand,
  PluginDisposable,
  PluginNetworkRequest,
  PluginNetworkResponse,
  PluginNoteEvent,
  PluginSidebarView,
  PluginUserActionContext,
} from "@denote/plugin-sdk";

type OptionalCapability = "commands" | "sidebar" | "noteEvents" | "network" | "workspaceWrite" | "clipboardWrite";

export interface FakeHostOptions {
  settings?: Record<string, unknown>;
  files?: Record<string, string>;
  stored?: Record<string, unknown>;
  respond?: (request: PluginNetworkRequest) => PluginNetworkResponse;
  without?: OptionalCapability[];
}

export interface FakeHost {
  context: PluginActivationContext;
  files: Map<string, string>;
  storage: Map<string, unknown>;
  commands: Map<string, PluginCommand>;
  sidebar: Map<string, PluginSidebarView>;
  providers: PluginCalendarProvider[];
  requests: PluginNetworkRequest[];
  clipboard: string[];
  writes: string[];
  logs: string[];
  view: (id: string) => string;
  emit: (event: PluginNoteEvent) => Promise<void>;
  run: (commandId: string) => Promise<void>;
  dispose: () => Promise<void>;
}

function version(content: string): string {
  let hash = 0;
  for (let index = 0; index < content.length; index += 1) {
    hash = (Math.imul(hash, 31) + content.charCodeAt(index)) | 0;
  }
  return `v${hash}`;
}

/** An in-memory stand-in for the Denote plugin host, with its storage limits. */
export function createFakeHost(options: FakeHostOptions = {}): FakeHost {
  const has = (capability: OptionalCapability) => !options.without?.includes(capability);
  const vault = new Map(Object.entries(options.files ?? {}));
  const storage = new Map(Object.entries(options.stored ?? {}));
  const commands = new Map<string, PluginCommand>();
  const sidebar = new Map<string, PluginSidebarView>();
  const listeners = new Set<(event: PluginNoteEvent) => void | Promise<void>>();
  const disposables: PluginDisposable[] = [];
  const providers: PluginCalendarProvider[] = [];
  const requests: PluginNetworkRequest[] = [];
  const clipboard: string[] = [];
  const writes: string[] = [];
  const logs: string[] = [];
  const log = (level: string) => (text: string, details?: Record<string, unknown>) => {
    logs.push(`${level}: ${text}${details ? ` ${JSON.stringify(details)}` : ""}`);
  };

  const readText = async (path: string) => {
    const content = vault.get(path);
    if (content === undefined) {
      throw new Error(`${path} does not exist`);
    }
    return { content, version: version(content) };
  };
  const action: PluginUserActionContext = {
    capabilities: {
      ...(has("workspaceWrite") && {
        workspaceWrite: {
          readText,
          writeText: async (path: string, content: string, expected: string) => {
            const current = await readText(path);
            if (current.version !== expected) {
              throw new Error(`${path} changed on disk. Reopen it before saving.`);
            }
            vault.set(path, content);
            writes.push(path);
          },
        },
      }),
      ...(has("network") && {
        network: {
          request: async (request: PluginNetworkRequest) => {
            requests.push(request);
            if (!options.respond) {
              throw new Error(`No response is scripted for ${request.url}`);
            }
            return options.respond(request);
          },
        },
      }),
      ...(has("clipboardWrite") && {
        clipboardWrite: { writeText: async (text: string) => void clipboard.push(text) },
      }),
    },
  };

  const context: PluginActivationContext = {
    pluginId: "denote.calendar",
    logger: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
    storage: {
      get: async <T>(key: string) => (storage.get(key) as T | undefined) ?? null,
      set: async (key, value) => {
        const text = JSON.stringify(value);
        if (!/^[A-Za-z0-9._-]{1,128}$/.test(key) || text.length > 256 * 1024) {
          throw new Error(`Storage refused ${key}`);
        }
        storage.set(key, JSON.parse(text));
      },
      delete: async (key) => {
        storage.delete(key);
      },
      clear: async () => {
        storage.clear();
      },
    },
    settings: { getAll: async () => options.settings ?? {} },
    capabilities: {
      calendar: {
        register: (provider) => {
          providers.push(provider);
          return { dispose: () => void providers.splice(providers.indexOf(provider), 1) };
        },
      },
      ...(has("commands") && {
        commands: {
          register: (command: PluginCommand) => {
            if (commands.has(command.id)) {
              throw new Error(`Duplicate command ${command.id}`);
            }
            commands.set(command.id, command);
            return { dispose: () => void commands.delete(command.id) };
          },
        },
      }),
      ...(has("sidebar") && {
        sidebar: {
          register: (view: PluginSidebarView) => {
            sidebar.set(view.id, view);
            return { dispose: () => void sidebar.delete(view.id) };
          },
        },
      }),
      ...(has("noteEvents") && {
        noteEvents: {
          subscribe: (listener: (event: PluginNoteEvent) => void | Promise<void>) => {
            listeners.add(listener);
            return { dispose: () => void listeners.delete(listener) };
          },
        },
      }),
    },
    subscriptions: { add: (disposable) => void disposables.push(disposable) },
  };

  return {
    context,
    files: vault,
    storage,
    commands,
    sidebar,
    providers,
    requests,
    clipboard,
    writes,
    logs,
    view: (id) => sidebar.get(id)?.content ?? "",
    emit: async (event) => {
      for (const listener of listeners) {
        await listener(event);
      }
    },
    run: async (commandId) => {
      const command = commands.get(commandId);
      if (!command) {
        throw new Error(`Unknown command ${commandId}`);
      }
      await command.run(action);
    },
    dispose: async () => {
      for (const disposable of disposables.reverse()) {
        await disposable.dispose();
      }
    },
  };
}
