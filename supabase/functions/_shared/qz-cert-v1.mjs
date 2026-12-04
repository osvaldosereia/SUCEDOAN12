// Certificado próprio do Admin para o QZ Tray (impressão direta).
// O QZ Tray só deixa de perguntar "Allow/Block" a cada impressão quando o site assina os pedidos com um certificado conhecido.
// Aqui o servidor cria um par de chaves RSA e um certificado X.509 autoassinado (válido por 10 anos); a chave privada nunca sai do servidor.
// Só usa Web Crypto (Deno e Node), sem bibliotecas.

const enc = new TextEncoder();
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };
const lengthBytes = (n) => {
  if (n < 128) return Uint8Array.of(n);
  const bytes = []; for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
};
const tlv = (tag, ...content) => { const body = concat(...content); return concat(Uint8Array.of(tag), lengthBytes(body.length), body); };
const seq = (...c) => tlv(0x30, ...c);
const set = (...c) => tlv(0x31, ...c);
const integer = (bytes) => { let b = Uint8Array.from(bytes); while (b.length > 1 && b[0] === 0) b = b.slice(1); return tlv(0x02, b[0] & 0x80 ? concat(Uint8Array.of(0), b) : b); };
const oid = (dotted) => {
  const parts = dotted.split(".").map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (const part of parts.slice(2)) { const chunk = [part & 0x7f]; let v = part >> 7; while (v > 0) { chunk.unshift((v & 0x7f) | 0x80); v >>= 7; } out.push(...chunk); }
  return tlv(0x06, Uint8Array.from(out));
};
const utf8 = (text) => tlv(0x0c, enc.encode(text));
const utcTime = (date) => {
  const p = (n) => String(n).padStart(2, "0");
  return tlv(0x17, enc.encode(p(date.getUTCFullYear() % 100) + p(date.getUTCMonth() + 1) + p(date.getUTCDate()) + p(date.getUTCHours()) + p(date.getUTCMinutes()) + p(date.getUTCSeconds()) + "Z"));
};
const SHA512_RSA = () => seq(oid("1.2.840.113549.1.1.13"), Uint8Array.of(0x05, 0x00));
const name = (commonName, organization) => seq(
  set(seq(oid("2.5.4.10"), utf8(organization))),
  set(seq(oid("2.5.4.3"), utf8(commonName))),
);

export const toPem = (label, der) => {
  let binary = ""; for (const byte of der) binary += String.fromCharCode(byte);
  const body = btoa(binary).replace(/(.{64})/g, "$1\n").replace(/\n$/, "");
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
};
export const fromPem = (pem) => {
  const base64 = String(pem).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
};

const KEY_ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" };

// Cria a chave e o certificado. Devolve { certificate, privateKey } em PEM.
export async function createSigningMaterial({ commonName = "Admin Dona Antonia", organization = "Dona Antonia", days = 3650, now = new Date() } = {}) {
  const pair = await crypto.subtle.generateKey({ ...KEY_ALGORITHM, modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1) }, true, ["sign", "verify"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const serial = crypto.getRandomValues(new Uint8Array(16)); serial[0] &= 0x7f; if (serial[0] === 0) serial[0] = 1;
  const notBefore = new Date(now.getTime() - 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + days * 86400000);
  const subject = name(commonName, organization);
  const tbs = seq(
    tlv(0xa0, integer(Uint8Array.of(2))),
    integer(serial),
    SHA512_RSA(),
    subject,
    seq(utcTime(notBefore), utcTime(notAfter)),
    subject,
    spki,
  );
  const signature = new Uint8Array(await crypto.subtle.sign(KEY_ALGORITHM.name, pair.privateKey, tbs));
  const certificate = seq(tbs, SHA512_RSA(), tlv(0x03, Uint8Array.of(0), signature));
  return { certificate: toPem("CERTIFICATE", certificate), privateKey: toPem("PRIVATE KEY", pkcs8) };
}

// Assina o texto que o QZ Tray manda (RSA SHA-512) e devolve em base64, como o QZ espera.
export async function signMessage(privateKeyPem, message) {
  const key = await crypto.subtle.importKey("pkcs8", fromPem(privateKeyPem), KEY_ALGORITHM, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign(KEY_ALGORITHM.name, key, enc.encode(String(message))));
  let binary = ""; for (const byte of signature) binary += String.fromCharCode(byte);
  return btoa(binary);
}
