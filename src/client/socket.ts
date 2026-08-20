// Minimal socket.io-shaped wrapper around a native WebSocket — Cloudflare
// Workers has no socket.io server, just Durable Object WebSockets, so this
// replaces the old global `io()` client with the same tiny `.on`/`.emit`
// surface session.ts and retake-session.ts already call. Wire format: every
// frame is {event, args}.

type Handler = (...args: any[]) => void;

export interface SocketLike {
  on(event: string, handler: Handler): void;
  emit(event: string, ...args: unknown[]): void;
}

// Reconnects automatically on close — a Durable Object WebSocket can drop on
// hibernation eviction or a brief network blip, and reconnecting is cheap
// since every caller re-subscribes (and gets a fresh state push) as soon as
// "connect" fires again.
export function connect(path: string): SocketLike {
  const handlers = new Map<string, Handler[]>();

  function fire(event: string, args: unknown[]): void {
    for (const handler of handlers.get(event) ?? []) handler(...args);
  }

  function open(): void {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}${path}`);

    ws.addEventListener("open", () => fire("connect", []));

    ws.addEventListener("message", (event) => {
      try {
        const { event: name, args } = JSON.parse(event.data as string) as { event: string; args: unknown[] };
        fire(name, args ?? []);
      } catch {
        // ignore malformed frames
      }
    });

    ws.addEventListener("close", () => setTimeout(open, 1000));

    current = ws;
  }

  let current: WebSocket | null = null;
  open();

  return {
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    emit(event, ...args) {
      if (current && current.readyState === WebSocket.OPEN) {
        current.send(JSON.stringify({ event, args }));
      }
    },
  };
}
