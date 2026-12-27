// Tester sign-in for the proxy: passwords (PBKDF2, salted) and the token the
// app keeps after signing in (HMAC-signed with the SESSION_SECRET Cloudflare
// secret). Web Crypto only, so the same code runs in the Worker and in Node
// (scripts/testers.mjs makes accounts with it).

const ITERATIONS = 100_000; // the most Workers' Web Crypto allows
const enc = new TextEncoder();

const hex = (buf) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const fromB64url = (s) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

/** Usernames: lowercase letters, digits, dot, dash, underscore. */
export const USERNAME = /^[a-z0-9._-]{2,32}$/;

export function newSalt() {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

/** A readable random password for a new tester, e.g. "kite-4821-moss-0392". */
export function newPassword() {
  const words = [
    "kite",
    "moss",
    "reef",
    "dune",
    "fern",
    "glow",
    "hush",
    "jade",
    "loom",
    "mint",
    "nova",
    "opal",
    "pine",
    "quay",
    "rush",
    "sage",
    "tide",
    "vale",
    "wren",
    "zest",
  ];
  const r = crypto.getRandomValues(new Uint32Array(4));
  const num = (x) => String(x % 10_000).padStart(4, "0");
  return `${words[r[0] % words.length]}-${num(r[1])}-${words[r[2] % words.length]}-${num(r[3])}`;
}

export async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(salt),
      iterations: ITERATIONS,
    },
    key,
    256,
  );
  return hex(bits);
}

/** Compare two strings without returning early (no timing hints). */
export function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length)
    return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

/** A sign-in token: who, and which password generation (a reset ends older ones). */
export async function signToken(secret, username, gen) {
  const payload = b64url(enc.encode(JSON.stringify({ u: username, g: gen })));
  return `${payload}.${await hmac(secret, payload)}`;
}

/** The token's {u, g} if it's genuine, else null. */
export async function readToken(secret, token) {
  if (!secret || typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  if (!sameText(await hmac(secret, payload), sig)) return null;
  try {
    const t = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    return typeof t?.u === "string" && Number.isInteger(t?.g) ? t : null;
  } catch {
    return null;
  }
}
