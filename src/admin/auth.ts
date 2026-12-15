import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import type { Env } from "../env";
import { ADMIN_PASSWORD_HASH, ADMIN_PASSWORD_SALT, readSettings, saveSettings } from "../settings";

const COOKIE = "csp_admin";
const SESSION_DAYS = 7;

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest);
}

async function safeEqual(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(left), sha256(right)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function pbkdf2(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 100_000, hash: "SHA-256" },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

async function sessionMaterial(env: Env): Promise<string | null> {
  const settings = await readSettings(env);
  if (settings[ADMIN_PASSWORD_HASH] && settings[ADMIN_PASSWORD_SALT]) {
    return `${settings[ADMIN_PASSWORD_SALT]}:${settings[ADMIN_PASSWORD_HASH]}`;
  }
  const password = env.ADMIN_PASSWORD?.trim();
  return password || null;
}

async function sign(material: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    await sha256(material),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(sig));
}

export async function passwordIsConfigured(env: Env): Promise<boolean> {
  return (await sessionMaterial(env)) !== null;
}

export async function verifyPassword(env: Env, password: string): Promise<boolean> {
  const settings = await readSettings(env);
  const hash = settings[ADMIN_PASSWORD_HASH];
  const salt = settings[ADMIN_PASSWORD_SALT];
  if (hash && salt) {
    const actual = await pbkdf2(password, salt);
    return safeEqual(actual, hash);
  }
  const expected = env.ADMIN_PASSWORD?.trim() ?? "";
  if (!expected) return false;
  return safeEqual(password, expected);
}

export async function setAdminPassword(env: Env, password: string): Promise<void> {
  const salt = crypto.randomUUID();
  const hash = await pbkdf2(password, salt);
  await saveSettings(env, {
    [ADMIN_PASSWORD_SALT]: salt,
    [ADMIN_PASSWORD_HASH]: hash,
  });
}

export async function establishSession(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const material = await sessionMaterial(c.env);
  if (!material) return false;
  const exp = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  const payload = String(exp);
  const token = `${payload}.${await sign(material, payload)}`;
  const https = new URL(c.req.url).protocol === "https:";
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: https,
    sameSite: "Strict",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
  return true;
}

export function clearSession(c: Context<{ Bindings: Env }>): void {
  deleteCookie(c, COOKIE, { path: "/" });
}

export async function hasSession(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const material = await sessionMaterial(c.env);
  const token = getCookie(c, COOKIE);
  if (!material || !token) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = await sign(material, payload);
  const left = hexToBytes(sig);
  const right = hexToBytes(expected);
  if (left.length !== right.length) return false;
  return crypto.subtle.timingSafeEqual(left, right);
}
