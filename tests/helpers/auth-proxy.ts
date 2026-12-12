import { createServer, request } from "node:http";
import type { IncomingMessage } from "node:http";
import { connect } from "node:net";
import type { AddressInfo, Socket } from "node:net";

export interface AuthProxy {
  /** Proxy URL with the credentials in it. */
  url: string;
  /** Hosts of the requests that carried the right credentials. */
  served: string[];
  close(): Promise<void>;
}

const CHALLENGE = { "proxy-authenticate": 'Basic realm="test"' };

/**
 * A proxy that needs credentials and sends every request to `targetPort` on
 * loopback, whatever host it names. A host that only the proxy knows then
 * proves that a request did not go around it.
 */
export async function startAuthProxy(targetPort: number, username: string, password: string): Promise<AuthProxy> {
  const expected = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const served: string[] = [];
  const sockets = new Set<Socket>();
  const isAllowed = (req: IncomingMessage): boolean => req.headers["proxy-authorization"] === expected;

  const server = createServer((req, res) => {
    if (!isAllowed(req)) {
      res.writeHead(407, CHALLENGE).end();
      return;
    }
    const target = new URL(req.url ?? "");
    served.push(target.host);
    const upstream = request(
      { host: "127.0.0.1", port: targetPort, method: req.method, path: target.pathname + target.search, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", (error) => res.destroy(error));
    req.pipe(upstream);
  });
  server.on("connect", (req, client: Socket) => {
    if (!isAllowed(req)) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    served.push(req.url ?? "");
    const upstream = connect(targetPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    // A browser that closes mid-transfer resets the connection; that is not a test failure.
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => upstream.destroy());
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  url.username = username;
  url.password = encodeURIComponent(password);
  return {
    url: url.href,
    served,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => { if (error) reject(error); else resolve(); });
        for (const socket of sockets) socket.destroy();
      }),
  };
}
