import crypto from 'node:crypto';

const WRD_CONSTANT = Buffer.from('wrdvpnisthebest!', 'utf8');

/**
 * WebVPN reaches the campus app through a path segment it derives from the
 * app's host: hex(key ‖ AES-128-CTR(key, iv = key, host)). The segment is the
 * same for every user and carries no session, so the plugin computes it when
 * it builds a request instead of keeping the address anywhere.
 */
export function pathSegmentFor(host) {
  const cipher = crypto.createCipheriv('aes-128-ctr', WRD_CONSTANT, WRD_CONSTANT);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(host, 'utf8')), cipher.final()]);
  return Buffer.concat([WRD_CONSTANT, encrypted]).toString('hex');
}
