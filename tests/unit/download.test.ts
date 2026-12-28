import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDownloader, isPublicAddress } from "../../src/main/download";

let server: Server;
let base: string;
const asked: string[] = [];
beforeAll(async () => {
  server = createServer((request, response) => {
    asked.push(request.url!);
    if (request.url === "/silent") return;
    if (request.url === "/switch") {
      return void request.socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n");
    }
    if (request.url === "/loop") return void response.writeHead(302, { location: "/loop" }).end();
    if (request.url === "/moved") return void response.writeHead(301, { location: "/a.png" }).end();
    if (request.url === "/file") return void response.writeHead(302, { location: "file:///C:/x.png" }).end();
    if (request.url === "/page") return void response.writeHead(200, { "content-type": "text/html" }).end("x");
    if (request.url === "/big") return void response.writeHead(200, { "content-type": "image/png" }).end(Buffer.alloc(3000));
    if (request.url === "/slow") return void response.writeHead(200, { "content-type": "image/png" }).write("x");
    response.writeHead(request.url === "/gone" ? 404 : 200, { "content-type": 'image/png; x="' }).end("png");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const PNG = "data:image/png;base64,cG5n";
const local = () => createDownloader({ isAllowed: () => true, maxBytes: 2000, timeoutMs: 400 });

describe("createDownloader", () => {
  it("falls back to http, and follows redirects", async () => {
    expect(await local()(`${base}/a.png`)).toBe(PNG);
    expect(await local()(`${base}/moved`)).toBe(PNG);
  });

  it("gives up on what is not a reasonable image", async () => {
    for (const path of ["/loop", "/file", "/page", "/big", "/slow", "/gone"]) {
      expect(await local()(base + path), path).toBeUndefined();
    }
  });

  it("always answers, whatever the server or the address", async () => {
    expect(await local()(`${base}/switch`)).toBeUndefined();
    expect(await local()("http://a:80:80/x.png")).toBeUndefined();
  });

  it("does not wait again for a server that did not answer", async () => {
    const download = local();
    await download(`${base}/silent`);
    const start = performance.now();
    expect(await download(`${base}/silent`)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(100);
  });

  it("asks only once for the same image", async () => {
    const download = local();
    asked.length = 0;
    await Promise.all([download(`${base}/once.png`), download(`${base}/once.png`)]);
    await download(`${base}/once.png`);
    expect(asked).toEqual(["/once.png"]);
  });

  it("never reaches this computer or its network", async () => {
    asked.length = 0;
    const { port } = new URL(base);
    for (const host of ["127.0.0.1", "localhost", "0x7f.1", "[::1]", "[::ffff:127.0.0.1]"]) {
      expect(await createDownloader()(`http://${host}:${port}/a.png`)).toBeUndefined();
    }
    expect(asked).toEqual([]);
  });

  it("tells public addresses", () => {
    for (const address of ["93.184.215.14", "8.8.8.8", "2606:4700::1111"]) expect(isPublicAddress(address), address).toBe(true);
    const others = [
      "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "224.0.0.1",
      "255.255.255.255", "::", "::1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "2001:0:1::", "fd00::1", "fe80::1", "ff02::1",
    ];
    for (const address of others) expect(isPublicAddress(address), address).toBe(false);
  });
});
