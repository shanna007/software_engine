/** HMAC 会话令牌：签发 / 校验 / 撤销。 */
import {createHmac, timingSafeEqual} from 'node:crypto';
export function createSessionStore({secret, ttlMs = 3600_000, now = () => Date.now()}) {
  if (!secret) throw new Error('secret is required');
  const revoked = new Set();
  const sign = payload => createHmac('sha256', secret).update(payload).digest('base64url');
  const issue = userId => {
    const payload = Buffer.from(JSON.stringify({sub: userId, exp: now() + ttlMs})).toString('base64url');
    return payload + '.' + sign(payload);
  };
  const verify = token => {
    const [payload, sig] = String(token).split('.');
    if (!payload || !sig || revoked.has(token)) return null;
    const expected = Buffer.from(sign(payload));
    const actual = Buffer.from(sig);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp <= now()) return null;
    return {userId: data.sub};
  };
  const revoke = token => { revoked.add(token); };
  return {issue, verify, revoke};
}
