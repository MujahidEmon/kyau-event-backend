import { Router } from 'express';
import { validate } from '../../middlewares/validate.js';
import { authenticate } from '../../middlewares/authenticate.js';
import { loginLimiter, refreshLimiter, sensitiveLimiter } from '../../middlewares/rate-limit.js';
import {
  loginSchema,
  refreshSchema,
  logoutSchema,
  changePasswordSchema,
  registerSchema,
  resetPasswordSchema,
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

// AU-08 — public self-registration (D-1 resolved; opt-in via
// ALLOW_SELF_REGISTRATION). Creates a PENDING account requiring activation.
authRouter.post('/register', sensitiveLimiter, validate({ body: registerSchema }), controller.register);

// AU-06 (forgot) is intentionally NOT implemented — it requires an email/SMS
// provider (D-3). Use the admin-issued flow instead:
//   POST /users/{id}/password-reset  → token, delivered out of band
authRouter.post('/password/forgot', (_req, res) =>
  res.status(501).json({
    success: false,
    message: 'Password reset by email is not available: no email/SMS provider is configured (D-3)',
    code: 'feature_unavailable',
  }),
);

// AU-07 — complete an admin-issued password reset (D-3 workaround, no email).
authRouter.post(
  '/password/reset',
  sensitiveLimiter,
  validate({ body: resetPasswordSchema }),
  controller.resetPassword,
);
