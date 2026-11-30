import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { authenticate } from '../../middlewares/authenticate.js';
import { loginLimiter, refreshLimiter, sensitiveLimiter } from '../../middlewares/rate-limit.js';
import {
  loginSchema,
  refreshSchema,
  logoutSchema,
  changePasswordSchema,
} from './auth.validation.js';
import * as controller from './auth.controller.js';

export const authRouter = Router();

// AU-01
authRouter.post('/login', loginLimiter, validate({ body: loginSchema }), controller.login);

// AU-02
authRouter.post('/refresh', refreshLimiter, validate({ body: refreshSchema }), controller.refresh);

// AU-03
authRouter.post('/logout', authenticate(), validate({ body: logoutSchema }), controller.logout);

// AU-04
authRouter.get('/me', authenticate(), controller.me);

// AU-05
authRouter.post(
  '/password/change',
  authenticate(),
  sensitiveLimiter,
  validate({ body: changePasswordSchema }),
  controller.changePassword,
);

// AU-06 / AU-07 (password reset) are intentionally NOT implemented — blocked on
// decision D-3 (no confirmed email/SMS provider). The contract returns 501 when
// the feature is unavailable.
authRouter.post('/password/forgot', (_req, res) =>
  res.status(501).json({
    success: false,
    message: 'Password reset is not available: no email/SMS provider is configured',
    code: 'feature_unavailable',
  }),
);
authRouter.post('/password/reset', (_req, res) =>
  res.status(501).json({
    success: false,
    message: 'Password reset is not available: no email/SMS provider is configured',
    code: 'feature_unavailable',
  }),
);
