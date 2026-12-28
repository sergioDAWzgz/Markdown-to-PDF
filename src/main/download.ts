import { lookup as lookUp } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const MAX_BYTES = 20_000_000;
/** Time to get the first answer. Servers without https often ignore those requests, so it is short. */
const ANSWER_MS = 3_000;
const TOTAL_MS = 10_000;
/** Time before asking again for an image that could not be downloaded. */
const RETRY_MS = 60_000;
const MAX_REDIRECTS = 3;
const MAX_REMEMBERED = 50_000_000;

const reserved = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) {
  reserved.addSubnet(address, prefix, "ipv4");
}
// These carry an IPv4 address inside.
reserved.addSubnet("2001::", 32, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");
const global = new BlockList();
global.addSubnet("2000::", 3, "ipv6");

/** Tells addresses on the internet from those of this computer and its network. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !reserved.check(address, "ipv4");
  return version === 6 && global.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

interface Options {
  isAllowed?: (address: string) => boolean;
  maxBytes?: number;
  timeoutMs?: number;
}

/**
 * Returns a function that downloads an image that a document asks for over http, trying https first.
 * The app never does this for servers on the user's own network: a document could use it to send
 * them orders. The address is checked when connecting, so a name cannot change its meaning later.
 */
export function createDownloader({
  isAllowed = isPublicAddress,
  maxBytes = MAX_BYTES,
  timeoutMs = ANSWER_MS,
}: Options = {}): (address: string) => Promise<string | undefined> {
  const lookup: LookupFunction = (hostname, options, callback) => {
    lookUp(hostname, { ...options, all: true }, (error, found) => {
      const allowed = error ? [] : found.filter(({ address }) => isAllowed(address));
      const [first] = allowed;
      if (!first) callback(error ?? new Error("Address not allowed"), "", 0);
      else if (options.all) callback(null, allowed);
      else callback(null, first.address, first.family);
    });
  };

  const get = (url: URL, signal: AbortSignal, onAnswer: () => void, redirects = 0): Promise<string> =>
    new Promise((resolve, reject) => {
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Protocol not allowed");
      // Addresses written as numbers are never looked up.
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (isIP(host) && !isAllowed(host)) throw new Error("Address not allowed");
      const client = url.protocol === "https:" ? https : http;
      // Some servers refuse requests that do not say who makes them.
      const request = client.get(url, { lookup, signal, agent: false, headers: { "user-agent": "Mozilla/5.0" } }, (response) => {
        const { statusCode = 0, headers } = response;
        if (statusCode >= 300 && statusCode < 400 && headers.location && redirects < MAX_REDIRECTS) {
          response.destroy();
          const next = URL.parse(headers.location, url);
          if (next) resolve(get(next, signal, onAnswer, redirects + 1));
          else reject(new Error("Redirect not valid"));
          return;
        }
        const type = /^image\/[\w.+-]+/i.exec(headers["content-type"] ?? "")?.[0];
        if (statusCode !== 200 || !type) {
          response.destroy();
          reject(new Error("Not an image"));
          return;
        }
        onAnswer();
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size > maxBytes) response.destroy(new Error("Too large"));
        });
        response.on("error", reject);
        response.on("end", () => resolve(`data:${type};base64,${Buffer.concat(chunks).toString("base64")}`));
      });
      request.on("error", reject);
      // Node.js reports neither an error nor the end of the time limit after this answer.
      request.on("upgrade", (_response, socket) => {
        socket.destroy();
        reject(new Error("Not an image"));
      });
    });

  const attempt = async (address: string, protocol: string): Promise<string | undefined> => {
    const limit = new AbortController();
    const answer = setTimeout(() => limit.abort(), timeoutMs);
    const total = setTimeout(() => limit.abort(), Math.min(timeoutMs * 4, TOTAL_MS));
    try {
      const url = new URL(address);
      url.protocol = protocol;
      return await get(url, limit.signal, () => clearTimeout(answer));
    } catch {
      return undefined; // Not there, or not over this protocol.
    } finally {
      clearTimeout(answer);
      clearTimeout(total);
    }
  };

  // The preview and the PDF ask for the same images.
  const remembered = new Map<string, { image: Promise<string | undefined>; size: number; expires: number }>();
  return (address) => {
    const known = remembered.get(address);
    if (known && known.expires > Date.now()) return known.image;
    const image = attempt(address, "https:").then((data) => data ?? attempt(address, "http:"));
    const entry = { image, size: 0, expires: Infinity };
    remembered.set(address, entry);
    void image.then((data) => {
      entry.size = data?.length ?? 0;
      if (data === undefined) entry.expires = Date.now() + RETRY_MS;
      let total = [...remembered.values()].reduce((sum, { size }) => sum + size, 0);
      for (const [other, { size }] of remembered) {
        if (total <= MAX_REMEMBERED) break;
        remembered.delete(other);
        total -= size;
      }
    });
    return image;
  };
}
