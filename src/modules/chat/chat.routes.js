import { requireVirtualKey } from '../../middleware/auth.js';
import { body } from '../../middleware/body.js';
import { HttpError } from '../../middleware/errors.js';
import { chatRequest } from '../../providers/provider-contract.js';
import { completeChat } from './chat.service.js';

export function mountChat(app, { db, logger, env, protection }) {
  app.post('/v1/chat/completions', protection.beforeAuth, requireVirtualKey(db), body, async (req, res) => {
    const parsed = chatRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_REQUEST');
    const { apiKeyId, requestId, startedAt } = res.locals;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (res.destroyed) return;
    const release = protection.acquire(apiKeyId, res);
    res.once('close', cancel);
    try {
      const data = await completeChat({
        db, logger, env, signal: controller.signal,
        identity: { requestId, apiKeyId, startedAt }, input: parsed.data,
      });
      if (!res.destroyed) res.json({ requestId, data });
    } finally {
      release();
      res.off('close', cancel);
    }
  });
}
